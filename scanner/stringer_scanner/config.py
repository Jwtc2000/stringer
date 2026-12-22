"""Settings for the scanner service, read from environment variables.

Every setting has a default that works for the docker-compose setup in
scanner/deploy, so a bare `python -m stringer_scanner run` only needs
SCANNER_API_KEY (or SCANNER_ALLOW_NO_KEY=1 for local testing).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

# PSERN talkgroups for Seattle Police dispatch. Tactical channels are
# deliberately left out: most are encrypted, and the ones that aren't are
# where officers talk about things that shouldn't land in a news feed.
DEFAULT_TALKGROUPS = {
    203: "West",
    205: "North",
    207: "South",
    209: "East",
}


def _env(name: str, default: str) -> str:
    value = os.environ.get(name)
    return default if value is None or value.strip() == "" else value.strip()


def _env_bool(name: str, default: bool) -> bool:
    return _env(name, "1" if default else "0").lower() in ("1", "true", "yes", "on")


def parse_talkgroups(spec: str) -> dict[int, str]:
    """Parse "203=West,205=North" (names optional) into {203: "West", ...}."""
    result: dict[int, str] = {}
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        tg, _, name = part.partition("=")
        tg_id = int(tg.strip())
        result[tg_id] = name.strip() or DEFAULT_TALKGROUPS.get(tg_id, f"TG {tg_id}")
    return result


@dataclass
class Settings:
    capture_dir: str = "/data/recordings"
    db_path: str = "/data/scanner.db"
    talkgroups: dict[int, str] = field(default_factory=lambda: dict(DEFAULT_TALKGROUPS))

    whisper_model: str = "small.en"
    whisper_device: str = "auto"
    whisper_compute_type: str = "int8"
    whisper_threads: int = 0  # 0 = let CTranslate2 decide

    min_seconds: float = 1.5
    retention_hours: float = 24.0
    poll_seconds: float = 2.0

    host: str = "127.0.0.1"
    port: int = 8788
    api_key: str = ""
    allow_no_key: bool = False
    allowed_origins: list[str] = field(default_factory=lambda: ["https://jwtc2000.github.io"])
    public_url: str = ""
    app_url: str = "https://jwtc2000.github.io/stringer/"

    geocode: str = "off"  # "off" or "nominatim"
    geocode_user_agent: str = ""

    @classmethod
    def from_env(cls) -> "Settings":
        tg_spec = os.environ.get("SCANNER_TALKGROUPS", "").strip()
        origins = _env("SCANNER_ALLOWED_ORIGINS", "https://jwtc2000.github.io")
        return cls(
            capture_dir=_env("SCANNER_CAPTURE_DIR", cls.capture_dir),
            db_path=_env("SCANNER_DB", cls.db_path),
            talkgroups=parse_talkgroups(tg_spec) if tg_spec else dict(DEFAULT_TALKGROUPS),
            whisper_model=_env("SCANNER_WHISPER_MODEL", cls.whisper_model),
            whisper_device=_env("SCANNER_WHISPER_DEVICE", cls.whisper_device),
            whisper_compute_type=_env("SCANNER_WHISPER_COMPUTE_TYPE", cls.whisper_compute_type),
            whisper_threads=int(_env("SCANNER_WHISPER_THREADS", "0")),
            min_seconds=float(_env("SCANNER_MIN_SECONDS", str(cls.min_seconds))),
            retention_hours=float(_env("SCANNER_RETENTION_HOURS", str(cls.retention_hours))),
            poll_seconds=float(_env("SCANNER_POLL_SECONDS", str(cls.poll_seconds))),
            host=_env("SCANNER_HOST", cls.host),
            port=int(_env("SCANNER_PORT", str(cls.port))),
            api_key=os.environ.get("SCANNER_API_KEY", "").strip(),
            allow_no_key=_env_bool("SCANNER_ALLOW_NO_KEY", False),
            allowed_origins=[o.strip().rstrip("/") for o in origins.split(",") if o.strip()],
            public_url=_env("SCANNER_PUBLIC_URL", "").rstrip("/"),
            app_url=_env("SCANNER_APP_URL", cls.app_url),
            geocode=_env("SCANNER_GEOCODE", cls.geocode).lower(),
            geocode_user_agent=_env("SCANNER_GEOCODE_USER_AGENT", ""),
        )

    def validate(self) -> list[str]:
        problems = []
        if not self.api_key and not self.allow_no_key:
            problems.append(
                "SCANNER_API_KEY is not set. Generate one with `python -m stringer_scanner keygen` "
                "(or set SCANNER_ALLOW_NO_KEY=1 for local testing only)."
            )
        if self.api_key and len(self.api_key) < 16:
            problems.append("SCANNER_API_KEY should be at least 16 characters.")
        if self.geocode not in ("off", "nominatim"):
            problems.append("SCANNER_GEOCODE must be 'off' or 'nominatim'.")
        if self.geocode == "nominatim" and not self.geocode_user_agent:
            problems.append(
                "SCANNER_GEOCODE=nominatim needs SCANNER_GEOCODE_USER_AGENT (Nominatim's usage "
                "policy requires an identifying User-Agent, e.g. 'stringer-scanner/1.0 you@example.com')."
            )
        return problems
