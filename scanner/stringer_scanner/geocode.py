"""Optional geocoding of extracted locations, so scanner items land on the map.

Off by default. When SCANNER_GEOCODE=nominatim, block and street-address
locations are looked up on OpenStreetMap's Nominatim, limited to Seattle,
at most one request per second (Nominatim's usage policy), and cached
forever in SQLite. Intersections are skipped because Nominatim can't
geocode them reliably; those items still show in the feed, just not on the map.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.parse
import urllib.request
from typing import Optional

from .store import Store

log = logging.getLogger(__name__)

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
# west, north, east, south — Seattle city limits with a little margin
SEATTLE_VIEWBOX = "-122.46,47.74,-122.22,47.48"


class Geocoder:
    def __init__(self, store: Store, mode: str = "off", user_agent: str = ""):
        self.store = store
        self.mode = mode
        self.user_agent = user_agent
        self._lock = threading.Lock()
        self._last = 0.0

    def lookup(self, location: Optional[str], kind: Optional[str]) -> tuple[Optional[float], Optional[float]]:
        if self.mode != "nominatim" or not location or kind not in ("block", "address"):
            return None, None
        query = re.sub(r"^(\d+) block of ", r"\1 ", location) + ", Seattle, WA"
        cached = self.store.geocache_get(query)
        if cached is not None:
            return cached
        lat = lng = None
        try:
            lat, lng = self._nominatim(query)
        except Exception as e:  # network trouble shouldn't stop transcription
            log.warning("Geocode failed for %r: %s", query, e)
            return None, None
        self.store.geocache_put(query, lat, lng)
        return lat, lng

    def _nominatim(self, query: str) -> tuple[Optional[float], Optional[float]]:
        with self._lock:
            wait = 1.1 - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            params = urllib.parse.urlencode({
                "q": query, "format": "jsonv2", "limit": 1,
                "viewbox": SEATTLE_VIEWBOX, "bounded": 1, "countrycodes": "us",
            })
            req = urllib.request.Request(f"{NOMINATIM_URL}?{params}",
                                         headers={"User-Agent": self.user_agent})
            try:
                with urllib.request.urlopen(req, timeout=10) as res:
                    data = json.load(res)
            finally:
                self._last = time.monotonic()
        if not data:
            return None, None
        return float(data[0]["lat"]), float(data[0]["lon"])
