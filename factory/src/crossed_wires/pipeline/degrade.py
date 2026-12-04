"""Stage 3: Deterministic phone-line audio degradation & VoIP Opus compression."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Protocol

from crossed_wires.determinism import make_rng
from crossed_wires.models import DegradationSettings


class Degrader(Protocol):
    """Protocol for audio degradation engines."""

    version: str

    def degrade(
        self,
        input_wav: Path,
        output_wav: Path,
        output_opus: Path,
        settings: DegradationSettings,
        seed: int,
        opus_bitrate_kbps: int = 14,
        opus_sample_rate: int = 16000,
    ) -> None:
        """Apply phone-line degradation and export both STT WAV and playable Opus."""

    def encode_clean(
        self,
        input_wav: Path,
        output_opus: Path,
        opus_bitrate_kbps: int = 20,
        opus_sample_rate: int = 16000,
    ) -> None:
        """Encode clean TTS WAV to compressed Opus without telephone degradation."""


def build_round_degradation(
    config: dict[str, Any],
    round_num: int,
    seed: int,
) -> DegradationSettings:
    """Build deterministic DegradationSettings for a given round (1..10) from config."""
    deg_cfg = config.get("degradation", {})
    rng = make_rng(seed, "degrade", round_num)

    speed_low, speed_high = deg_cfg.get("speed_range", [0.93, 1.07])
    pitch_low, pitch_high = deg_cfg.get("pitch_semitones_range", [-1.5, 1.5])
    noise_map = deg_cfg.get("noise_db_by_round", {})
    bitrate_map = deg_cfg.get("codec_bitrate_kbps_by_round", {})

    noise_db = float(noise_map.get(round_num, noise_map.get(str(round_num), -22.0)))
    codec_kbps = float(bitrate_map.get(round_num, bitrate_map.get(str(round_num), 11.0)))

    return DegradationSettings(
        noise_db=round(noise_db + rng.uniform(-0.8, 0.8), 2),
        highpass_hz=int(deg_cfg.get("highpass_hz", 300)),
        lowpass_hz=int(deg_cfg.get("lowpass_hz", 3400)),
        sample_rate=int(deg_cfg.get("sample_rate", 8000)),
        codec_bitrate_kbps=round(codec_kbps, 2),
        speed_factor=round(rng.uniform(float(speed_low), float(speed_high)), 4),
        pitch_semitones=round(rng.uniform(float(pitch_low), float(pitch_high)), 3),
    )


def _run_checked(cmd: list[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr.strip()}"
        )


def encode_clean_opus(
    input_wav: Path,
    output_opus: Path,
    bitrate_kbps: int = 20,
    sample_rate: int = 16000,
    ffmpeg_bin: str = "ffmpeg",
) -> None:
    """Encode a clean WAV file directly to VoIP Opus."""
    ffmpeg = shutil.which(ffmpeg_bin) or ffmpeg_bin
    output_opus.parent.mkdir(parents=True, exist_ok=True)
    _run_checked(
        [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(input_wav),
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-c:a",
            "libopus",
            "-b:a",
            f"{bitrate_kbps}k",
            "-vbr",
            "on",
            "-application",
            "voip",
            str(output_opus),
        ]
    )


def degrade_audio(
    input_wav: Path,
    output_wav: Path,
    output_opus: Path,
    settings: DegradationSettings,
    seed: int,
    opus_bitrate_kbps: int = 14,
    opus_sample_rate: int = 16000,
    use_sox: bool | None = None,
    ffmpeg_bin: str = "ffmpeg",
    sox_bin: str = "sox",
) -> None:
    """Apply deterministic phone-line degradation using sox+ffmpeg or pure ffmpeg."""
    ffmpeg = shutil.which(ffmpeg_bin) or ffmpeg_bin
    sox = shutil.which(sox_bin)
    enable_sox = (sox is not None) if use_sox is None else use_sox

    output_wav.parent.mkdir(parents=True, exist_ok=True)
    output_opus.parent.mkdir(parents=True, exist_ok=True)

    pitch_factor = 2.0 ** (settings.pitch_semitones / 12.0)
    # Compensate tempo when shifting pitch via asetrate so speed_factor stays independent
    tempo_comp = max(0.5, min(2.0, settings.speed_factor / pitch_factor))
    noise_amp = round(10.0 ** (settings.noise_db / 20.0), 5)
    noise_seed = int(seed % (2**31 - 1))

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_path = Path(tmpdir)
        prepped_wav = tmp_path / "prepped.wav"
        codec_sim_opus = tmp_path / "codec_sim.opus"

        if enable_sox and sox:
            cents = round(settings.pitch_semitones * 100.0, 2)
            _run_checked(
                [
                    sox,
                    str(input_wav),
                    str(prepped_wav),
                    "pitch",
                    str(cents),
                    "tempo",
                    "-s",
                    f"{settings.speed_factor:.4f}",
                    "compand",
                    "0.05,0.2",
                    "6:-54,-90,-36,-36,-24,-24,0,-12",
                    "0",
                    "-90",
                    "0.1",
                ]
            )
            filter_complex = (
                f"[0:a]highpass=f={settings.highpass_hz},lowpass=f={settings.lowpass_hz},"
                f"aresample={settings.sample_rate}[voice];"
                f"anoisesrc=color=pink:sample_rate={settings.sample_rate}:seed={noise_seed}:"
                f"amplitude={noise_amp}[noise];"
                f"[voice][noise]amix=inputs=2:duration=first:normalize=0[out]"
            )
        else:
            # Pure-ffmpeg equivalent when sox binary is unavailable
            shifted_rate = max(8000, min(48000, int(round(22050 * pitch_factor))))
            filter_complex = (
                f"[0:a]aresample=22050,asetrate={shifted_rate},aresample=22050,"
                f"atempo={tempo_comp:.4f},"
                f"highpass=f={settings.highpass_hz},lowpass=f={settings.lowpass_hz},"
                f"acompressor=threshold=-20dB:ratio=4:attack=5:release=50,"
                f"aresample={settings.sample_rate}[voice];"
                f"anoisesrc=color=pink:sample_rate={settings.sample_rate}:seed={noise_seed}:"
                f"amplitude={noise_amp}[noise];"
                f"[voice][noise]amix=inputs=2:duration=first:normalize=0[out]"
            )

        src_for_filter = prepped_wav if (enable_sox and sox) else input_wav

        # Pass 1: phone band-pass + noise + narrowband codec simulation -> intermediate Opus
        _run_checked(
            [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(src_for_filter),
                "-filter_complex",
                filter_complex,
                "-map",
                "[out]",
                "-ac",
                "1",
                "-ar",
                str(settings.sample_rate),
                "-c:a",
                "libopus",
                "-b:a",
                f"{max(6.0, settings.codec_bitrate_kbps):.1f}k",
                "-vbr",
                "off",
                "-application",
                "voip",
                str(codec_sim_opus),
            ]
        )

        # Pass 2a: decode narrowband phone-line audio to 16 kHz PCM WAV for STT
        _run_checked(
            [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(codec_sim_opus),
                "-ac",
                "1",
                "-ar",
                "16000",
                str(output_wav),
            ]
        )

        # Pass 2b: export compact playable Opus file (< 300 KB across all 6 playable rounds)
        _run_checked(
            [
                ffmpeg,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(codec_sim_opus),
                "-ac",
                "1",
                "-ar",
                str(opus_sample_rate),
                "-c:a",
                "libopus",
                "-b:a",
                f"{opus_bitrate_kbps}k",
                "-vbr",
                "on",
                "-application",
                "voip",
                str(output_opus),
            ]
        )


class FfmpegSoxDegrader:
    """Stateful wrapper implementing the Degrader protocol."""

    version = "ffmpeg-sox-degrader-1.0.0"

    def __init__(self, use_sox: bool | None = None) -> None:
        self.use_sox = use_sox

    def degrade(
        self,
        input_wav: Path,
        output_wav: Path,
        output_opus: Path,
        settings: DegradationSettings,
        seed: int,
        opus_bitrate_kbps: int = 14,
        opus_sample_rate: int = 16000,
    ) -> None:
        degrade_audio(
            input_wav=input_wav,
            output_wav=output_wav,
            output_opus=output_opus,
            settings=settings,
            seed=seed,
            opus_bitrate_kbps=opus_bitrate_kbps,
            opus_sample_rate=opus_sample_rate,
            use_sox=self.use_sox,
        )

    def encode_clean(
        self,
        input_wav: Path,
        output_opus: Path,
        opus_bitrate_kbps: int = 20,
        opus_sample_rate: int = 16000,
    ) -> None:
        encode_clean_opus(
            input_wav=input_wav,
            output_opus=output_opus,
            bitrate_kbps=opus_bitrate_kbps,
            sample_rate=opus_sample_rate,
        )
