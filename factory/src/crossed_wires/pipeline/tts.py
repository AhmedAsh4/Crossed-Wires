"""Stage 2: Deterministic TTS engines (Piper ONNX + pure-Python WAV synthesizer)."""

from __future__ import annotations

import math
import os
import shutil
import struct
import subprocess
import wave
from pathlib import Path
from typing import Protocol

from crossed_wires.determinism import derive_seed, make_rng


class TTSEngine(Protocol):
    """Protocol for text-to-speech synthesis engines."""

    version: str

    def synthesize(self, text: str, voice: str, output_wav: Path, seed: int) -> None:
        """Synthesize `text` using `voice` deterministically to `output_wav`."""


def select_round_voices(voice_pool: list[str], rounds: int, seed: int) -> list[str]:
    """Deterministically assign one voice per round so consecutive rounds never repeat."""
    if not voice_pool:
        raise ValueError("voice_pool must not be empty")
    rng = make_rng(seed, "voice_assignment")

    if len(voice_pool) >= rounds:
        shuffled = list(voice_pool)
        rng.shuffle(shuffled)
        return shuffled[:rounds]

    chosen: list[str] = []
    for _ in range(rounds):
        choices = [v for v in voice_pool if not chosen or v != chosen[-1]] or voice_pool
        chosen.append(rng.choice(choices))
    return chosen


class DeterministicWavTTS:
    """Pure-Python deterministic speech-like WAV generator for offline & FFmpeg testing.

    Generates a 22050 Hz mono 16-bit PCM WAV containing multi-harmonic formant
    syllable envelopes derived strictly from `(text, voice, seed)`.
    """

    version = "deterministic-wav-tts-1.0.0"

    def __init__(self, sample_rate: int = 22050) -> None:
        self.sample_rate = sample_rate

    def synthesize(self, text: str, voice: str, output_wav: Path, seed: int) -> None:
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        voice_seed = derive_seed(seed, "wav_tts", voice, text)
        rng = make_rng(voice_seed)

        words = [w for w in text.strip().split() if w]
        if not words:
            words = ["silence"]

        base_f0 = 110.0 + (voice_seed % 120)
        samples: list[int] = []
        sr = self.sample_rate

        for word in words:
            syllable_count = max(1, min(4, (len(word) + 2) // 3))
            for syl in range(syllable_count):
                dur_s = 0.11 + rng.uniform(0.0, 0.05)
                n_frames = int(sr * dur_s)
                f1 = base_f0 * (1.0 + 0.08 * math.sin(syl + rng.uniform(-0.3, 0.3)))
                f2 = f1 * rng.uniform(2.8, 4.2)
                f3 = f1 * rng.uniform(5.2, 7.1)
                for i in range(n_frames):
                    t = i / sr
                    env = math.sin(math.pi * (i / max(1, n_frames - 1))) ** 0.8
                    sig = (
                        0.55 * math.sin(2.0 * math.pi * f1 * t)
                        + 0.30 * math.sin(2.0 * math.pi * f2 * t)
                        + 0.15 * math.sin(2.0 * math.pi * f3 * t)
                    )
                    val = max(-32767, min(32767, int(env * sig * 24000)))
                    samples.append(val)
            # Short inter-word gap
            gap_frames = int(sr * 0.06)
            samples.extend([0] * gap_frames)

        with wave.open(str(output_wav), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(struct.pack(f"<{len(samples)}h", *samples))


class PiperTTSEngine:
    """Production Piper TTS runner invoking local `piper` binary and ONNX voices."""

    def __init__(
        self,
        piper_bin: str = "piper",
        models_dir: Path | str | None = None,
        version: str = "piper-1.2.0",
    ) -> None:
        self.piper_bin = piper_bin
        resolved = models_dir or os.environ.get("PIPER_MODELS_DIR", "/models/piper")
        self.models_dir = Path(resolved)
        self.version = version

    def synthesize(self, text: str, voice: str, output_wav: Path, seed: int) -> None:
        binary = shutil.which(self.piper_bin) or self.piper_bin
        model_path = self.models_dir / f"{voice}.onnx"
        if not model_path.exists():
            raise FileNotFoundError(f"Piper voice model not found: {model_path}")

        output_wav.parent.mkdir(parents=True, exist_ok=True)
        rng = make_rng(seed, "piper_prosody", voice)
        length_scale = f"{rng.uniform(0.95, 1.05):.3f}"
        cmd = [
            binary,
            "--model",
            str(model_path),
            "--output_file",
            str(output_wav),
            "--noise_scale",
            "0.667",
            "--length_scale",
            length_scale,
        ]
        subprocess.run(
            cmd,
            input=text.encode("utf-8"),
            check=True,
            capture_output=True,
        )
        if not output_wav.exists() or output_wav.stat().st_size == 0:
            raise RuntimeError(f"Piper produced empty output at {output_wav}")
