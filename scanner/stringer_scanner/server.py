"""Small HTTP API that STRINGER reads scanner calls from.

    GET /scanner/health             status, no key needed (no call content)
    GET /scanner/feed.json          recent transcribed calls       (key required)
        ?since=<unix seconds>       only calls that started after this
        ?limit=<n>                  default 100, max 500
    GET /scanner/audio/<call id>    the call's audio, Range-capable (key required)

The key goes in `Authorization: Bearer <key>` or `?key=<key>`. Audio
uses `?key=` because an <audio> element can't send headers.

Standard library only, so it runs anywhere Python 3.9+ does.
"""

from __future__ import annotations

import hmac
import json
import logging
import mimetypes
import os
import re
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional

from .config import Settings
from .store import Call, Store

log = logging.getLogger(__name__)

API_VERSION = 1
_AUDIO_RE = re.compile(r"^/scanner/audio/([A-Za-z0-9._\-]+)$")


def call_to_json(call: Call, audio_base: str, key_param: str) -> dict:
    return {
        "id": call.id,
        "talkgroup": call.talkgroup,
        "channel": call.channel,
        "start": call.start_time,
        "duration": round(call.duration or 0, 1),
        "emergency": bool(call.emergency),
        "transcript": call.transcript or "",
        "confidence": call.confidence,
        "call_type": call.call_type,
        "category": call.category or "police",
        "location": call.location,
        "lat": call.lat,
        "lng": call.lng,
        "audio_url": f"{audio_base}/scanner/audio/{urllib.parse.quote(call.id)}{key_param}"
        if call.audio_path else None,
        "verified": False,
    }


def make_handler(settings: Settings, store: Store,
                 status: Optional[Callable[[], dict]] = None):
    origins = set(settings.allowed_origins)

    class Handler(BaseHTTPRequestHandler):
        server_version = "stringer-scanner"
        protocol_version = "HTTP/1.1"

        # ── helpers ──
        def log_message(self, fmt, *args):  # route through logging, and never log keys
            log.debug("%s %s", self.address_string(), re.sub(r"key=[^&\s]+", "key=***", fmt % args))

        def _cors(self):
            origin = (self.headers.get("Origin") or "").rstrip("/")
            if origin and (origin in origins or "*" in origins):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Range")
                self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
                self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
                self.send_header("Access-Control-Max-Age", "600")

        def _send_json(self, code: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def _key_from_request(self, query: dict) -> str:
            auth = self.headers.get("Authorization", "")
            if auth.lower().startswith("bearer "):
                return auth[7:].strip()
            return (query.get("key") or [""])[0]

        def _authorized(self, query: dict) -> bool:
            if not settings.api_key:
                return settings.allow_no_key
            return hmac.compare_digest(self._key_from_request(query).encode(), settings.api_key.encode())

        def _audio_base(self) -> str:
            if settings.public_url:
                return settings.public_url
            proto = self.headers.get("X-Forwarded-Proto") or "http"
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or f"{settings.host}:{settings.port}"
            return f"{proto}://{host}"

        # ── routes ──
        def do_OPTIONS(self):
            self.send_response(HTTPStatus.NO_CONTENT)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            query = urllib.parse.parse_qs(url.query)
            path = url.path.rstrip("/") or "/"

            if path in ("/scanner/health", "/scanner", "/"):
                body = {"ok": True, "service": "stringer-scanner", "api": API_VERSION,
                        "now": int(time.time()), "auth_required": bool(settings.api_key) or not settings.allow_no_key}
                body.update(store.stats())
                if status:
                    body.update(status())
                return self._send_json(200, body)

            if path == "/scanner/feed.json":
                if not self._authorized(query):
                    return self._send_json(401, {"error": "missing or wrong key"})
                try:
                    since = int((query.get("since") or ["0"])[0])
                    limit = max(1, min(500, int((query.get("limit") or ["100"])[0])))
                except ValueError:
                    return self._send_json(400, {"error": "since and limit must be integers"})
                key = self._key_from_request(query)
                key_param = f"?key={urllib.parse.quote(key)}" if key else ""
                base = self._audio_base()
                calls = [call_to_json(c, base, key_param) for c in store.recent(since, limit)]
                return self._send_json(200, {
                    "api": API_VERSION,
                    "source": "stringer-scanner",
                    "generated_at": int(time.time()),
                    "retention_hours": settings.retention_hours,
                    "calls": calls,
                })

            m = _AUDIO_RE.match(url.path)
            if m:
                if not self._authorized(query):
                    return self._send_json(401, {"error": "missing or wrong key"})
                call = store.get(urllib.parse.unquote(m.group(1)))
                if not call or call.status != "done" or not call.audio_path or not os.path.exists(call.audio_path):
                    return self._send_json(404, {"error": "no audio for that call"})
                return self._send_file(call.audio_path)

            return self._send_json(404, {"error": "not found"})

        def _send_file(self, path: str):
            size = os.path.getsize(path)
            ctype = "audio/mp4" if path.endswith(".m4a") else (mimetypes.guess_type(path)[0] or "audio/wav")
            start, end = 0, size - 1
            rng = self.headers.get("Range")
            partial = False
            if rng:
                m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
                if m and (m.group(1) or m.group(2)):
                    if m.group(1):
                        start = int(m.group(1))
                        end = int(m.group(2)) if m.group(2) else size - 1
                    else:  # suffix range: last N bytes
                        start = max(0, size - int(m.group(2)))
                    end = min(end, size - 1)
                    if start > end or start >= size:
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self._cors()
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    partial = True
            length = end - start + 1
            self.send_response(HTTPStatus.PARTIAL_CONTENT if partial else HTTPStatus.OK)
            self._cors()
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "private, max-age=3600")
            self.send_header("Content-Length", str(length))
            if partial:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if self.command == "HEAD":
                return
            with open(path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    return Handler


def make_server(settings: Settings, store: Store,
                status: Optional[Callable[[], dict]] = None) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((settings.host, settings.port), make_handler(settings, store, status))
    server.daemon_threads = True
    return server
