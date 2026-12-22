"""Speech-to-text via faster-whisper (CTranslate2).

It runs the model about 4x faster than the reference code and
works well on CPU with int8 weights, which is what a Pi or a small home
server has. The model is loaded once and reused for every call.
"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass
from typing import Optional, Protocol

log = logging.getLogger(__name__)

# Seeding the model with the vocabulary it is about to hear noticeably improves
# street names, unit call signs and radio jargon.
INITIAL_PROMPT = (
    "Seattle Police dispatch radio. Units like 2 Adam 12, 3 Boy 21, 1 Charlie 4, "
    "2 David 23, 3 Edward 14, 1 Frank 2, 2 George 31, 1 King 11, 3 Lincoln 7, "
    "2 Mary 32, 1 Nora 22, 2 Ocean 5, 1 Queen 3, 3 Sam 13, 1 Union 3, 2 William 15. "
    "Calls: shots fired, assault, robbery, burglary, DV, collision, hit and run, "
    "welfare check, suspicious person, trespass. Locations: 3rd Ave and Pine St, "
    "the 1500 block of Aurora Ave N, Rainier Ave S, Martin Luther King Jr Way S, "
    "Lake City Way NE, Capitol Hill, Belltown, Ballard, SODO, Delridge."
)

# The model's well-known hallucinations on silence/static. If a whole clip
# transcribes to one of these, there was no usable speech.
_HALLUCINATIONS = {
    "thank you", "thank you.", "thanks for watching", "thanks for watching!",
    "you", "bye", "bye.", "so", "okay", "okay.", ".", "...", "",
    "please subscribe", "subtitles by the amara.org community",
}


@dataclass
class Transcript:
    text: str
    confidence: float      # 0..1, mean of per-segment token probability
    no_speech: bool        # True when the model thinks there was no speech


class Transcriber(Protocol):
    def transcribe(self, audio_path: str) -> Transcript: ...


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def looks_like_no_speech(text: str) -> bool:
    return _clean(text).lower().strip(" !") in _HALLUCINATIONS


class WhisperTranscriber:
    def __init__(self, model: str = "small.en", device: str = "auto",
                 compute_type: str = "int8", cpu_threads: int = 0):
        try:
            from faster_whisper import WhisperModel  # type: ignore
        except ImportError as e:  # pragma: no cover - depends on install
            raise SystemExit(
                "faster-whisper is not installed. Run `pip install -r scanner/requirements.txt`."
            ) from e
        log.info("Loading speech model %s (device=%s, compute=%s)…", model, device, compute_type)
        self._model = WhisperModel(model, device=device, compute_type=compute_type,
                                   cpu_threads=cpu_threads)
        log.info("Speech model ready")

    def transcribe(self, audio_path: str) -> Transcript:
        segments, _info = self._model.transcribe(
            audio_path,
            language="en",
            beam_size=5,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500},
            initial_prompt=INITIAL_PROMPT,
            condition_on_previous_text=False,
        )
        texts: list[str] = []
        probs: list[float] = []
        no_speech: list[float] = []
        for seg in segments:
            texts.append(seg.text)
            probs.append(math.exp(seg.avg_logprob))
            no_speech.append(seg.no_speech_prob)
        text = _clean(" ".join(texts))
        confidence = sum(probs) / len(probs) if probs else 0.0
        silent = (not texts) or looks_like_no_speech(text) or (
            no_speech and min(no_speech) > 0.8
        )
        return Transcript(text=text, confidence=round(confidence, 3), no_speech=bool(silent))


class FakeTranscriber:
    """For tests and `demo`: returns canned text keyed by file name."""

    def __init__(self, responses: Optional[dict[str, str]] = None, default: str = ""):
        self.responses = responses or {}
        self.default = default
        self.calls: list[str] = []

    def transcribe(self, audio_path: str) -> Transcript:
        self.calls.append(audio_path)
        for key, text in self.responses.items():
            if key in audio_path:
                return Transcript(text, 0.9, looks_like_no_speech(text))
        return Transcript(self.default, 0.9, looks_like_no_speech(self.default))
