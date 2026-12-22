"""Command line entry point.

    python -m stringer_scanner run                 watch recordings, transcribe, serve the feed
    python -m stringer_scanner transcribe FILE...  transcribe audio files and print the result
    python -m stringer_scanner demo                load sample calls so you can test the app without a radio
    python -m stringer_scanner keygen              print a new random API key
    python -m stringer_scanner link                print the one-tap STRINGER setup link
"""

from __future__ import annotations

import argparse
import logging
import os
import secrets
import signal
import sys
import threading
import time
import urllib.parse

from .config import Settings
from .extract import extract
from .geocode import Geocoder
from .store import Call, Store
from .watcher import Processor

log = logging.getLogger("stringer_scanner")


def setup_link(s: Settings) -> str:
    if not s.public_url:
        return ""
    params = {"scanner": s.public_url}
    if s.api_key:
        params["key"] = s.api_key
    return s.app_url.split("#")[0] + "#" + urllib.parse.urlencode(params)


def _ensure_dirs(s: Settings) -> None:
    os.makedirs(s.capture_dir, exist_ok=True)
    db_dir = os.path.dirname(os.path.abspath(s.db_path))
    os.makedirs(db_dir, exist_ok=True)


def cmd_run(s: Settings, args) -> int:
    problems = s.validate()
    if problems:
        for p in problems:
            log.error(p)
        return 2
    from .server import make_server
    from .transcribe import WhisperTranscriber

    _ensure_dirs(s)
    store = Store(s.db_path)
    transcriber = WhisperTranscriber(s.whisper_model, s.whisper_device,
                                     s.whisper_compute_type, s.whisper_threads)
    proc = Processor(s, store, transcriber, Geocoder(store, s.geocode, s.geocode_user_agent))
    started = int(time.time())

    def status() -> dict:
        return {"queue": proc.queue_depth, "started_at": started,
                "talkgroups": {str(k): v for k, v in s.talkgroups.items()},
                "model": s.whisper_model}

    server = make_server(s, store, status)
    threading.Thread(target=server.serve_forever, name="http", daemon=True).start()
    log.info("Serving on http://%s:%d/scanner/feed.json", s.host, s.port)
    log.info("Watching %s for talkgroups %s", s.capture_dir,
             ", ".join(f"{k} ({v})" for k, v in s.talkgroups.items()))
    link = setup_link(s)
    if link:
        log.info("Open this on your phone to connect STRINGER: %s", link)

    def shutdown(*_):
        log.info("Shutting down")
        proc.stop()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    proc.run_forever()
    server.shutdown()
    store.close()
    return 0


def cmd_transcribe(s: Settings, args) -> int:
    from .transcribe import WhisperTranscriber

    t = WhisperTranscriber(args.model or s.whisper_model, s.whisper_device,
                           s.whisper_compute_type, s.whisper_threads)
    for path in args.files:
        start = time.time()
        r = t.transcribe(path)
        x = extract(r.text)
        print(f"{path}  ({time.time() - start:.1f}s, confidence {r.confidence:.2f}"
              f"{', NO SPEECH' if r.no_speech else ''})")
        print(f"  text:     {r.text}")
        print(f"  type:     {x.call_type or '-'} [{x.category}]")
        print(f"  location: {x.location or '-'}")
    return 0


DEMO_CALLS = [
    (207, "South", "2 Sam 21, respond to the 4500 block of Rainier Ave S for a report of shots fired, "
                   "caller heard four to five rounds, no suspect description.", 47.5626, -122.2867),
    (203, "West", "Any unit for 3rd and Pine, male with a knife threatening people at the bus stop.", None, None),
    (205, "North", "2 Nora 12, collision with injuries, Aurora Ave N and N 85th St, medics are en route.", None, None),
    (209, "East", "Copy, 3 Edward 4 clear, no report needed.", None, None),
    (205, "North", "Suspicious person trying car doors in the 6400 block of 15th Ave NW.", 47.6757, -122.3763),
]


def cmd_demo(s: Settings, args) -> int:
    _ensure_dirs(s)
    store = Store(s.db_path)
    now = int(time.time())
    for i, (tg, channel, text, lat, lng) in enumerate(DEMO_CALLS):
        x = extract(text)
        start = now - (len(DEMO_CALLS) - i) * 240
        store.save(Call(
            id=f"demo-{tg}-{start}", json_path=f"demo://{tg}-{start}.json", audio_path=None,
            talkgroup=tg, channel=channel, start_time=start, duration=6.0, status="done",
            transcript=text, confidence=0.8, call_type=x.call_type, category=x.category,
            location=x.location, lat=lat, lng=lng,
        ))
    print(f"Added {len(DEMO_CALLS)} demo calls to {s.db_path}. They expire with the normal retention.")
    return 0


def cmd_keygen(s: Settings, args) -> int:
    print(secrets.token_urlsafe(24))
    return 0


def cmd_link(s: Settings, args) -> int:
    link = setup_link(s)
    if not link:
        print("Set SCANNER_PUBLIC_URL (the https address STRINGER should use) first.", file=sys.stderr)
        return 2
    print(link)
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="stringer_scanner", description="SPD scanner → speech-to-text → STRINGER")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run")
    t = sub.add_parser("transcribe")
    t.add_argument("files", nargs="+")
    t.add_argument("--model")
    sub.add_parser("demo")
    sub.add_parser("keygen")
    sub.add_parser("link")
    args = p.parse_args(argv)

    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s")
    s = Settings.from_env()
    return {"run": cmd_run, "transcribe": cmd_transcribe, "demo": cmd_demo,
            "keygen": cmd_keygen, "link": cmd_link}[args.cmd](s, args)


if __name__ == "__main__":
    sys.exit(main())
