"""SQLite storage for transcribed calls.

One row per trunk-recorder call JSON we've looked at, including ones we
skipped, so a restart never re-transcribes or re-reads old files.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from dataclasses import dataclass, asdict
from typing import Iterable, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS calls (
    id           TEXT PRIMARY KEY,
    json_path    TEXT UNIQUE NOT NULL,
    audio_path   TEXT,
    talkgroup    INTEGER,
    channel      TEXT,
    start_time   INTEGER,
    duration     REAL,
    emergency    INTEGER DEFAULT 0,
    status       TEXT NOT NULL,          -- done | skipped | no_speech | error
    transcript   TEXT,
    confidence   REAL,
    call_type    TEXT,
    category     TEXT,
    location     TEXT,
    lat          REAL,
    lng          REAL,
    error        TEXT,
    created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_start ON calls(start_time);
CREATE INDEX IF NOT EXISTS calls_status ON calls(status);

CREATE TABLE IF NOT EXISTS geocache (
    query      TEXT PRIMARY KEY,
    lat        REAL,
    lng        REAL,
    created_at INTEGER NOT NULL
);
"""


@dataclass
class Call:
    id: str
    json_path: str
    audio_path: Optional[str]
    talkgroup: int
    channel: str
    start_time: int
    duration: float
    emergency: int = 0
    status: str = "done"
    transcript: Optional[str] = None
    confidence: Optional[float] = None
    call_type: Optional[str] = None
    category: Optional[str] = None
    location: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    error: Optional[str] = None
    created_at: int = 0


class Store:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        if path != ":memory:":
            self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(SCHEMA)
        self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ── calls ──
    def known_json_paths(self) -> set[str]:
        with self._lock:
            return {r[0] for r in self._conn.execute("SELECT json_path FROM calls")}

    def save(self, call: Call) -> None:
        if not call.created_at:
            call.created_at = int(time.time())
        row = asdict(call)
        cols = ", ".join(row)
        marks = ", ".join(f":{k}" for k in row)
        with self._lock:
            self._conn.execute(f"INSERT OR REPLACE INTO calls ({cols}) VALUES ({marks})", row)
            self._conn.commit()

    def get(self, call_id: str) -> Optional[Call]:
        with self._lock:
            r = self._conn.execute("SELECT * FROM calls WHERE id = ?", (call_id,)).fetchone()
        return Call(**dict(r)) if r else None

    def recent(self, since: int = 0, limit: int = 100) -> list[Call]:
        """Published calls (status done), newest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM calls WHERE status = 'done' AND start_time > ? "
                "ORDER BY start_time DESC LIMIT ?",
                (since, limit),
            ).fetchall()
        return [Call(**dict(r)) for r in rows]

    def stats(self) -> dict:
        with self._lock:
            counts = dict(self._conn.execute(
                "SELECT status, COUNT(*) FROM calls GROUP BY status").fetchall())
            last = self._conn.execute(
                "SELECT MAX(start_time) FROM calls WHERE status = 'done'").fetchone()[0]
        return {"counts": counts, "last_call_at": last}

    def expired(self, older_than: int) -> list[Call]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM calls WHERE created_at < ?", (older_than,)).fetchall()
        return [Call(**dict(r)) for r in rows]

    def delete(self, ids: Iterable[str]) -> None:
        ids = list(ids)
        if not ids:
            return
        with self._lock:
            self._conn.executemany("DELETE FROM calls WHERE id = ?", [(i,) for i in ids])
            self._conn.commit()

    # ── geocode cache ──
    def geocache_get(self, query: str) -> Optional[tuple[Optional[float], Optional[float]]]:
        with self._lock:
            r = self._conn.execute(
                "SELECT lat, lng FROM geocache WHERE query = ?", (query,)).fetchone()
        return (r[0], r[1]) if r else None

    def geocache_put(self, query: str, lat: Optional[float], lng: Optional[float]) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT OR REPLACE INTO geocache (query, lat, lng, created_at) VALUES (?, ?, ?, ?)",
                (query, lat, lng, int(time.time())),
            )
            self._conn.commit()
