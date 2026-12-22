"""Tests for the scanner pipeline. Standard library only (no speech model needed):

    cd scanner && python -m unittest discover -s tests -v
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from stringer_scanner.config import Settings, parse_talkgroups  # noqa: E402
from stringer_scanner.extract import extract  # noqa: E402
from stringer_scanner.server import make_server  # noqa: E402
from stringer_scanner.store import Store  # noqa: E402
from stringer_scanner.transcribe import FakeTranscriber, looks_like_no_speech  # noqa: E402
from stringer_scanner.watcher import Processor  # noqa: E402

KEY = "test-key-0123456789abcdef"


def write_call(capture: str, tg: int, start: int, num: int, *, seconds: float = 5.0,
               encrypted: int = 0, audio: bytes = b"RIFF....WAVEfake", age: float = 5.0) -> str:
    """Write a trunk-recorder style call (wav + json) and backdate it."""
    day = os.path.join(capture, "psern", "2026", "12", "21")
    os.makedirs(day, exist_ok=True)
    base = os.path.join(day, f"{tg}-{start}_852162500.0-call_{num}")
    with open(base + ".wav", "wb") as f:
        f.write(audio)
    meta = {"call_num": num, "talkgroup": tg, "start_time": start, "stop_time": start + int(seconds),
            "call_length": round(seconds), "call_length_ms": int(seconds * 1000), "encrypted": encrypted,
            "emergency": 0, "short_name": "psern", "talkgroup_tag": "SPD Disp"}
    with open(base + ".json", "w") as f:
        json.dump(meta, f)
    old = time.time() - age
    for ext in (".wav", ".json"):
        os.utime(base + ext, (old, old))
    return base


class ExtractTests(unittest.TestCase):
    def test_block_and_type(self):
        x = extract("2 Sam 21, respond to the 4500 block of Rainier Ave S for a report of shots fired")
        self.assertEqual(x.call_type, "Shots fired / shooting")
        self.assertEqual(x.location, "4500 block of Rainier Ave S")
        self.assertTrue(x.serious)

    def test_short_block_number(self):
        self.assertEqual(extract("15 block of Pike St, fight").location, "1500 block of Pike St")

    def test_intersection_without_suffix(self):
        x = extract("Any unit for 3rd and Pine, male with a knife")
        self.assertEqual(x.location, "3rd & Pine")
        self.assertEqual(x.call_type, "Weapon")

    def test_directional_suffix(self):
        self.assertEqual(extract("at 1234 Lake City Way NE").location, "1234 Lake City Way NE")

    def test_chatter_has_nothing(self):
        x = extract("Copy and clear, no report needed")
        self.assertIsNone(x.call_type)
        self.assertIsNone(x.location)

    def test_shots_fired_is_not_fire(self):
        self.assertEqual(extract("shots fired near the park").category, "police")
        self.assertEqual(extract("smoke showing from a house").category, "fire")


class ConfigTests(unittest.TestCase):
    def test_parse_talkgroups(self):
        self.assertEqual(parse_talkgroups("203=West, 205"), {203: "West", 205: "North"})

    def test_requires_key(self):
        self.assertTrue(Settings(api_key="").validate())
        self.assertFalse(Settings(api_key=KEY).validate())
        self.assertFalse(Settings(api_key="", allow_no_key=True).validate())

    def test_hallucination_filter(self):
        self.assertTrue(looks_like_no_speech(" Thank you. "))
        self.assertFalse(looks_like_no_speech("Thank you, 2 Adam 12, copy"))


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.capture = os.path.join(self.dir, "rec")
        self.settings = Settings(capture_dir=self.capture, db_path=os.path.join(self.dir, "s.db"),
                                 api_key=KEY, retention_hours=1)
        self.store = Store(self.settings.db_path)
        self.fake = FakeTranscriber({
            "call_1": "Respond to 3rd and Pine for shots fired",
            "call_2": "Thank you.",
        }, default="Copy")
        self.proc = Processor(self.settings, self.store, self.fake)

    def tearDown(self):
        self.store.close()
        shutil.rmtree(self.dir)

    def test_processes_each_call_once(self):
        now = int(time.time())
        write_call(self.capture, 203, now, 1)
        self.assertEqual(self.proc.run_once(), 1)
        self.assertEqual(self.proc.run_once(), 0)
        calls = self.store.recent()
        self.assertEqual(len(calls), 1)
        c = calls[0]
        self.assertEqual(c.channel, "West")
        self.assertEqual(c.call_type, "Shots fired / shooting")
        self.assertEqual(c.location, "3rd & Pine")
        # a restart (new Processor) must not redo it
        self.assertEqual(Processor(self.settings, self.store, self.fake).run_once(), 0)

    def test_skips(self):
        now = int(time.time())
        write_call(self.capture, 215, now, 3)                 # tac channel, not allowlisted
        write_call(self.capture, 205, now, 4, encrypted=1)    # encrypted
        write_call(self.capture, 207, now, 5, seconds=0.5)    # too short
        write_call(self.capture, 209, now, 2)                 # transcribes to a hallucination
        write_call(self.capture, 209, now, 6, age=0)          # still being written
        self.proc.run_once()
        self.assertEqual(self.store.recent(), [])
        self.assertEqual(len(self.fake.calls), 1)  # only the hallucination clip hit the transcriber
        stats = self.store.stats()["counts"]
        self.assertEqual(stats, {"skipped": 3, "no_speech": 1})

    def test_prune_removes_files(self):
        base = write_call(self.capture, 203, int(time.time()), 1)
        self.proc.run_once()
        c = self.store.recent()[0]
        c.created_at = int(time.time()) - 7200
        self.store.save(c)
        self.assertEqual(self.proc.prune(), 1)
        self.assertFalse(os.path.exists(base + ".wav"))
        self.assertFalse(os.path.exists(base + ".json"))
        self.assertEqual(self.store.recent(), [])


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        capture = os.path.join(cls.dir, "rec")
        cls.settings = Settings(capture_dir=capture, db_path=os.path.join(cls.dir, "s.db"),
                                api_key=KEY, host="127.0.0.1", port=0,
                                allowed_origins=["https://jwtc2000.github.io"])
        cls.store = Store(cls.settings.db_path)
        cls.audio = bytes(range(256)) * 4
        write_call(capture, 203, int(time.time()), 1, audio=cls.audio)
        Processor(cls.settings, cls.store, FakeTranscriber(default="Shots fired at 3rd and Pine")).run_once()
        cls.server = make_server(cls.settings, cls.store)
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.store.close()
        shutil.rmtree(cls.dir)

    def get(self, path, headers=None):
        req = urllib.request.Request(self.base + path, headers=headers or {})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read()

    def test_health_is_open(self):
        code, _, body = self.get("/scanner/health")
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_feed_requires_key(self):
        self.assertEqual(self.get("/scanner/feed.json")[0], 401)
        self.assertEqual(self.get("/scanner/feed.json?key=wrong")[0], 401)

    def test_feed_with_key_and_cors(self):
        code, headers, body = self.get("/scanner/feed.json",
                                       {"Authorization": "Bearer " + KEY, "Origin": "https://jwtc2000.github.io"})
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "https://jwtc2000.github.io")
        data = json.loads(body)
        self.assertEqual(len(data["calls"]), 1)
        call = data["calls"][0]
        self.assertFalse(call["verified"])
        self.assertEqual(call["call_type"], "Shots fired / shooting")
        self.assertIn("key=", call["audio_url"])

    def test_other_origins_get_no_cors(self):
        _, headers, _ = self.get("/scanner/feed.json?key=" + KEY, {"Origin": "https://evil.example"})
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_since_filter(self):
        _, _, body = self.get(f"/scanner/feed.json?key={KEY}&since={int(time.time()) + 60}")
        self.assertEqual(json.loads(body)["calls"], [])

    def test_audio_and_range(self):
        _, _, body = self.get("/scanner/feed.json?key=" + KEY)
        url = json.loads(body)["calls"][0]["audio_url"]
        path = url[len(self.base):] if url.startswith(self.base) else url.split("://", 1)[1].split("/", 1)[1]
        if not path.startswith("/"):
            path = "/" + path
        code, _, data = self.get(path)
        self.assertEqual(code, 200)
        self.assertEqual(data, self.audio)
        code, headers, data = self.get(path, {"Range": "bytes=10-19"})
        self.assertEqual(code, 206)
        self.assertEqual(data, self.audio[10:20])
        self.assertEqual(headers["Content-Range"], f"bytes 10-19/{len(self.audio)}")
        self.assertEqual(self.get(path.split("?")[0])[0], 401)


if __name__ == "__main__":
    unittest.main()
