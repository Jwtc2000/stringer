"""Watch trunk-recorder's capture directory and turn each new call into a feed item.

trunk-recorder writes, per call, `<talkgroup>-<epoch>_<freq>-call_<n>.wav`,
a matching `.json` with the call metadata, and (with compressWav) an `.m4a`.
The JSON is written last, so a JSON that parses means the call is complete.

Polling instead of inotify keeps this dependency-free and works the same on
bind mounts, NFS and Docker volumes, where inotify events are unreliable.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Optional

from .config import Settings
from .extract import extract
from .geocode import Geocoder
from .store import Call, Store
from .transcribe import Transcriber

log = logging.getLogger(__name__)

AUDIO_EXTS = (".m4a", ".wav")
SETTLE_SECONDS = 1.0  # don't touch a JSON until it's been quiet this long


def call_id(meta: dict, json_path: str) -> str:
    short = meta.get("short_name") or "sys"
    return f"{short}-{meta.get('talkgroup', 0)}-{meta.get('start_time', 0)}-{meta.get('call_num', os.path.basename(json_path))}"


def find_audio(json_path: str, prefer: tuple[str, ...] = AUDIO_EXTS) -> Optional[str]:
    base = json_path[: -len(".json")]
    for ext in prefer:
        if os.path.exists(base + ext):
            return base + ext
    return None


class Processor:
    def __init__(self, settings: Settings, store: Store, transcriber: Transcriber,
                 geocoder: Optional[Geocoder] = None):
        self.s = settings
        self.store = store
        self.transcriber = transcriber
        self.geocoder = geocoder or Geocoder(store, "off")
        self._known = store.known_json_paths()
        self._stop = threading.Event()
        self.queue_depth = 0

    # ── discovery ──
    def pending(self) -> list[str]:
        found = []
        now = time.time()
        for root, _dirs, files in os.walk(self.s.capture_dir):
            for name in files:
                if not name.endswith(".json"):
                    continue
                path = os.path.join(root, name)
                if path in self._known:
                    continue
                try:
                    if now - os.path.getmtime(path) < SETTLE_SECONDS:
                        continue
                except FileNotFoundError:
                    continue
                found.append(path)
        found.sort(key=lambda p: os.path.getmtime(p) if os.path.exists(p) else 0)
        return found

    # ── one call ──
    def process(self, json_path: str) -> Optional[Call]:
        try:
            with open(json_path) as f:
                meta = json.load(f)
        except (OSError, ValueError) as e:
            # Half-written or junk JSON: leave it for the next pass unless it's old.
            if time.time() - os.path.getmtime(json_path) < 30:
                return None
            log.warning("Unreadable call JSON %s: %s", json_path, e)
            meta = {}

        tg = int(meta.get("talkgroup") or 0)
        call = Call(
            id=call_id(meta, json_path),
            json_path=json_path,
            audio_path=find_audio(json_path),
            talkgroup=tg,
            channel=self.s.talkgroups.get(tg, meta.get("talkgroup_tag") or f"TG {tg}"),
            start_time=int(meta.get("start_time") or os.path.getmtime(json_path)),
            duration=float(meta.get("call_length_ms", 0)) / 1000.0 or float(meta.get("call_length") or 0),
            emergency=int(meta.get("emergency") or 0),
        )

        reason = None
        if not meta:
            reason = "unreadable metadata"
        elif tg not in self.s.talkgroups:
            reason = f"talkgroup {tg} not in allowlist"
        elif meta.get("encrypted"):
            reason = "encrypted"
        elif call.duration and call.duration < self.s.min_seconds:
            reason = f"shorter than {self.s.min_seconds}s"
        elif not call.audio_path:
            reason = "no audio file"

        if reason:
            call.status = "skipped"
            call.error = reason
        else:
            # The transcriber reads WAV fastest; fall back to m4a if the WAV was removed.
            audio = find_audio(json_path, (".wav", ".m4a"))
            try:
                t = self.transcriber.transcribe(audio)
            except Exception as e:
                log.exception("Transcription failed for %s", audio)
                call.status, call.error = "error", str(e)[:500]
            else:
                call.transcript = t.text
                call.confidence = t.confidence
                if t.no_speech:
                    call.status = "no_speech"
                else:
                    x = extract(t.text)
                    call.call_type, call.category = x.call_type, x.category
                    call.location = x.location
                    call.lat, call.lng = self.geocoder.lookup(x.location, x.location_kind)
                    call.status = "done"

        self.store.save(call)
        self._known.add(json_path)
        if call.status == "done":
            log.info("[%s] %s: %s", call.channel, call.call_type or "call", call.transcript)
        else:
            log.debug("Skipped %s (%s)", os.path.basename(json_path), call.error or call.status)
        return call

    def run_once(self) -> int:
        todo = self.pending()
        self.queue_depth = len(todo)
        for i, path in enumerate(todo):
            if self._stop.is_set():
                break
            self.process(path)
            self.queue_depth = len(todo) - i - 1
        return len(todo)

    # ── retention ──
    def prune(self) -> int:
        cutoff = int(time.time() - self.s.retention_hours * 3600)
        old = self.store.expired(cutoff)
        for call in old:
            base = call.json_path[: -len(".json")]
            for ext in (".json", ".wav", ".m4a"):
                try:
                    os.remove(base + ext)
                except FileNotFoundError:
                    pass
                except OSError as e:
                    log.warning("Could not delete %s%s: %s", base, ext, e)
            self._known.discard(call.json_path)
        self.store.delete(c.id for c in old)
        if old:
            log.info("Pruned %d calls older than %sh", len(old), self.s.retention_hours)
        return len(old)

    # ── loop ──
    def run_forever(self) -> None:
        last_prune = 0.0
        while not self._stop.is_set():
            try:
                self.run_once()
                if time.time() - last_prune > 600:
                    self.prune()
                    last_prune = time.time()
            except Exception:
                log.exception("Watcher pass failed; retrying")
            self._stop.wait(self.s.poll_seconds)

    def stop(self) -> None:
        self._stop.set()
