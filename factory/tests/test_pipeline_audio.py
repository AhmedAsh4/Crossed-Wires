"""Tests for deterministic 10-round garbling chain and real FFmpeg Opus audio."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

from crossed_wires.config import load_blocklist, load_garble_config
from crossed_wires.pipeline import (
    DeterministicMockSTT,
    DeterministicWavTTS,
    FfmpegSoxDegrader,
    run_garbling_chain,
)


def test_fixed_seed_determinism_and_real_ffmpeg_opus(tmp_path: Path) -> None:
    assert shutil.which("ffmpeg") is not None, "ffmpeg must be installed for audio verification"

    config = load_garble_config()
    blocklist = load_blocklist()
    sentence = "My cat stole the neighbour's sandwich."
    seed = 20261204

    run_a = run_garbling_chain(
        candidate_id="cand-00",
        sentence=sentence,
        category="Animals",
        config=config,
        seed=seed,
        work_dir=tmp_path / "run_a",
        tts=DeterministicWavTTS(),
        degrader=FfmpegSoxDegrader(),
        stt=DeterministicMockSTT(),
        blocklist=blocklist,
    )
    run_b = run_garbling_chain(
        candidate_id="cand-00",
        sentence=sentence,
        category="Animals",
        config=config,
        seed=seed,
        work_dir=tmp_path / "run_b",
        tts=DeterministicWavTTS(),
        degrader=FfmpegSoxDegrader(),
        stt=DeterministicMockSTT(),
        blocklist=blocklist,
    )

    assert len(run_a.rounds) == 10
    assert run_a.config_hash == run_b.config_hash
    assert [r.transcript for r in run_a.rounds] == [r.transcript for r in run_b.rounds]
    assert [r.tts_voice for r in run_a.rounds] == [r.tts_voice for r in run_b.rounds]
    assert [r.stt_model for r in run_a.rounds] == [r.stt_model for r in run_b.rounds]
    assert [r.degradation for r in run_a.rounds] == [r.degradation for r in run_b.rounds]

    # All 10 voices distinct
    assert len({r.tts_voice for r in run_a.rounds}) == 10

    # Audio budget: playable rounds (5-10) strictly under 300 KB (307200 bytes)
    assert 0 < run_a.playable_audio_total_bytes < 307200

    # Verify real Opus container/stream via ffprobe on round 10 and clean audio
    cand_dir = tmp_path / "run_a" / "cand-00"
    for filename in ("clean.opus", "round-10.opus", "round-05.opus"):
        opus_path = cand_dir / filename
        assert opus_path.exists() and opus_path.stat().st_size > 0
        if shutil.which("ffprobe"):
            proc = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_streams",
                    "-of",
                    "json",
                    str(opus_path),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            info = json.loads(proc.stdout)
            streams = info.get("streams", [])
            assert streams and streams[0]["codec_name"] == "opus"
