"""Dual-family STT transcribers (Whisper small + Vosk) for solver bots."""

from __future__ import annotations

import json
import re
import subprocess
import tempfile
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from crossed_wires.determinism import make_rng
from crossed_wires.models import RoundResult
from crossed_wires.pipeline.stt import _mutate_word_deterministically, load_whisper_audio


@dataclass(frozen=True)
class DualTranscript:
    """Transcripts from two distinct STT model families for a single round."""

    round_num: int
    whisper_small: str
    vosk: str


class DualTranscriber(Protocol):
    """Protocol for producing Whisper small + Vosk transcripts over playable rounds."""

    def transcribe_rounds(
        self,
        rounds: list[RoundResult],
        audio_dir: Path,
        seed: int,
    ) -> dict[int, DualTranscript]:
        """Return DualTranscript keyed by round number."""


class WhisperSmallTranscriber:
    """Production CPU Whisper small transcriber."""

    def __init__(self) -> None:
        self._model = None

    def _ensure_model(self):
        if self._model is None:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]

            self._model = WhisperModel("small", device="cpu", compute_type="int8")
        return self._model

    def transcribe(self, audio_path: Path) -> str:
        model = self._ensure_model()
        audio_input = load_whisper_audio(audio_path)
        segments, _ = model.transcribe(
            audio_input,
            language="en",
            beam_size=1,
            temperature=0.0,
            condition_on_previous_text=False,
        )
        return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()


class VoskTranscriber:
    """Production Vosk Kaldi offline recognizer."""

    def __init__(self, model_path: Path | str = "/models/vosk-model-small-en-us-0.15") -> None:
        self.model_path = Path(model_path)
        self._model = None

    def _ensure_model(self):
        if self._model is None:
            from vosk import Model  # type: ignore[import-not-found]

            if not self.model_path.exists():
                raise FileNotFoundError(f"Vosk model not found: {self.model_path}")
            self._model = Model(str(self.model_path))
        return self._model

    def transcribe(self, audio_path: Path) -> str:
        from vosk import KaldiRecognizer  # type: ignore[import-not-found]

        model = self._ensure_model()
        with tempfile.TemporaryDirectory() as tmpdir:
            wav_path = Path(tmpdir) / "vosk_16k.wav"
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    str(audio_path),
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-sample_fmt",
                    "s16",
                    str(wav_path),
                ],
                check=True,
                capture_output=True,
            )
            with wave.open(str(wav_path), "rb") as wf:
                rec = KaldiRecognizer(model, wf.getframerate())
                rec.SetWords(False)
                parts: list[str] = []
                while True:
                    data = wf.readframes(4000)
                    if not data:
                        break
                    if rec.AcceptWaveform(data):
                        res = json.loads(rec.Result())
                        if res.get("text"):
                            parts.append(str(res["text"]))
                final_res = json.loads(rec.FinalResult())
                if final_res.get("text"):
                    parts.append(str(final_res["text"]))
                return " ".join(parts).strip()


class ProductionDualTranscriber:
    """Combines real WhisperSmallTranscriber + VoskTranscriber."""

    def __init__(
        self,
        whisper: WhisperSmallTranscriber | None = None,
        vosk: VoskTranscriber | None = None,
    ) -> None:
        self.whisper = whisper or WhisperSmallTranscriber()
        self.vosk = vosk or VoskTranscriber()

    def transcribe_rounds(
        self,
        rounds: list[RoundResult],
        audio_dir: Path,
        seed: int,
    ) -> dict[int, DualTranscript]:
        del seed
        out: dict[int, DualTranscript] = {}
        for item in rounds:
            audio_path = audio_dir / item.audio_file
            out[item.round_num] = DualTranscript(
                round_num=item.round_num,
                whisper_small=self.whisper.transcribe(audio_path),
                vosk=self.vosk.transcribe(audio_path),
            )
        return out


class DeterministicMockDualTranscriber:
    """Deterministic dual-family transcript simulator for local/offline runs."""

    def transcribe_rounds(
        self,
        rounds: list[RoundResult],
        audio_dir: Path,
        seed: int,
    ) -> dict[int, DualTranscript]:
        del audio_dir
        out: dict[int, DualTranscript] = {}
        for item in rounds:
            tokens = [t for t in item.transcript.strip().split() if t]
            rng = make_rng(seed, "solver_dual_stt", item.round_num, item.transcript)
            whisper_tokens = list(tokens)
            vosk_tokens = list(tokens)

            if item.round_num >= 8 and len(vosk_tokens) >= 3:
                # Simulate slightly different acoustic errors between Whisper small and Vosk
                w_idx = rng.randrange(len(whisper_tokens))
                v_idx = (w_idx + 1) % len(vosk_tokens)
                w_clean = re.sub(r"[^a-zA-Z]", "", whisper_tokens[w_idx])
                if len(w_clean) >= 3 and rng.random() < 0.35:
                    whisper_tokens[w_idx] = _mutate_word_deterministically(
                        whisper_tokens[w_idx], rng
                    )
                if len(re.sub(r"[^a-zA-Z]", "", vosk_tokens[v_idx])) >= 3:
                    vosk_tokens[v_idx] = _mutate_word_deterministically(vosk_tokens[v_idx], rng)

            out[item.round_num] = DualTranscript(
                round_num=item.round_num,
                whisper_small=" ".join(whisper_tokens),
                vosk=" ".join(vosk_tokens),
            )
        return out
