"""Tests for 7-day buffer queue, manual veto shifting, CLI stages, and k8s/compose manifests."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import yaml

from crossed_wires.acceptance import evaluate_acceptance
from crossed_wires.config import (
    load_acceptance_config,
    load_blocklist,
    load_common_words,
    load_garble_config,
)
from crossed_wires.models import (
    CandidateChain,
    DegradationSettings,
    EvaluatedCandidate,
    RoundResult,
    SolverCurve,
)
from crossed_wires.queue import PuzzleQueueManager

REPO_ROOT = Path(__file__).resolve().parents[2]


def _seed_audio_files(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "clean.opus").write_bytes(b"OggSclean")
    for r in range(1, 11):
        (folder / f"round-{r:02d}.opus").write_bytes(f"OggS-{r}".encode())


def _make_winner(cid: str, sentence: str, src_dir: Path) -> EvaluatedCandidate:
    _seed_audio_files(src_dir)
    deg = DegradationSettings(-20.0, 300, 3400, 8000, 12.0, 1.0, 0.0)
    rounds = [
        RoundResult(
            round_num=r,
            audio_file=f"round-{r:02d}.opus",
            audio_bytes=1000,
            transcript=f"transcript round {r} {sentence}",
            tts_voice=f"voice-{r}",
            stt_model="base",
            degradation=deg,
        )
        for r in range(1, 11)
    ]
    chain = CandidateChain(
        candidate_id=cid,
        original_sentence=sentence,
        category="Animals",
        seed=42,
        config_hash="hash12345678",
        config_version="1.0.0",
        tts_engine_version="v1",
        stt_engine_version="v1",
        degrade_engine_version="v1",
        clean_audio_file="clean.opus",
        clean_audio_bytes=9,
        playable_audio_total_bytes=6000,
        rounds=rounds,
        safety_passed=True,
    )
    curve = SolverCurve(cid, {10: 0.35, 9: 0.45, 8: 0.60, 7: 0.72, 6: 0.85, 5: 0.95}, {}, {}, 3)
    report = evaluate_acceptance(
        chain, curve, load_acceptance_config(), load_common_words(), load_blocklist()
    )
    assert report.passed
    return EvaluatedCandidate(chain=chain, curve=curve, acceptance=report, curve_distance=0.01)


def test_seven_day_queue_and_veto_shifting(tmp_path: Path) -> None:
    pub_dir = tmp_path / "publish"
    mgr = PuzzleQueueManager(publish_dir=pub_dir, buffer_days=7)

    sentences = [
        "My cat stole the neighbour's sandwich.",
        "Two yellow ducks followed my red umbrella.",
        "A sleepy dog hid under the kitchen table.",
    ]
    for i, sent in enumerate(sentences):
        src = tmp_path / "src" / f"c{i}"
        winner = _make_winner(f"c{i}", sent, src)
        mgr.enqueue_winner(winner, src, start_date_utc="2026-12-04")

    q = mgr.load_queue()
    assert [item["date"] for item in q["activeQueue"]] == [
        "2026-12-04",
        "2026-12-05",
        "2026-12-06",
    ]
    assert not mgr.buffer_status("2026-12-04")["healthy"]

    # Veto middle day (2026-12-05); 2026-12-06 must shift up to 2026-12-05
    veto_res = mgr.veto_puzzle("2026-12-05", reason="too noisy")
    assert veto_res["shiftedCount"] == 1
    assert veto_res["remainingQueueCount"] == 2

    q_after = mgr.load_queue()
    assert [item["date"] for item in q_after["activeQueue"]] == ["2026-12-04", "2026-12-05"]
    assert [item["puzzleNumber"] for item in q_after["activeQueue"]] == [1, 2]
    assert not (pub_dir / "puzzles" / "2026-12-06").exists()

    shifted_json = pub_dir / "puzzles" / "2026-12-05" / "puzzle.json"
    shifted_doc = json.loads(shifted_json.read_text(encoding="utf-8"))
    assert shifted_doc["originalSentence"] == "A sleepy dog hid under the kitchen table."
    assert shifted_doc["puzzleNumber"] == 2
    assert shifted_doc["reproducibility"]["seed"] == 42


def test_stage_cli_execution_and_manifests(tmp_path: Path) -> None:
    # 1. Validate docker-compose.yml references existing stage Dockerfiles
    compose = yaml.safe_load((REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    assert set(compose["services"].keys()) == {
        "sentence-gen",
        "tts",
        "degrade",
        "stt",
        "solver",
        "select-publish",
    }
    for svc in compose["services"].values():
        df_path = REPO_ROOT / svc["build"]["dockerfile"]
        assert df_path.exists(), f"Missing Dockerfile: {df_path}"

    # 2. Validate k8s/driver.py --dry-run renders complete cluster topology
    out_yaml = tmp_path / "nightly.yaml"
    subprocess.run(
        [
            sys.executable,
            str(REPO_ROOT / "k8s" / "driver.py"),
            "--dry-run",
            "--run-id",
            "test123",
            "--candidates",
            "20",
            "--rounds",
            "10",
            "--parallelism",
            "4",
            "--out-yaml",
            str(out_yaml),
        ],
        check=True,
    )
    docs = [
        d
        for d in yaml.safe_load_all(out_yaml.read_text(encoding="utf-8"))
        if isinstance(d, dict)
    ]
    kinds = [d["kind"] for d in docs]
    assert "Namespace" in kinds
    assert "ResourceQuota" in kinds
    assert "LimitRange" in kinds
    assert "ConfigMap" in kinds
    assert "PersistentVolumeClaim" in kinds
    jobs = [d for d in docs if d["kind"] == "Job"]
    # 1 sentence-gen + 10*3 round jobs + 20 x (solver + read-only check) + 1 select-publish
    assert len(jobs) == 72
    indexed_jobs = [j for j in jobs if j["spec"].get("completionMode") == "Indexed"]
    assert len(indexed_jobs) == 30 + 20  # the round jobs and one single-index solver per candidate
    assert all(j["spec"]["parallelism"] <= 4 for j in indexed_jobs)

    # 3. Run individual CLI stage commands end-to-end on 1 candidate (2 rounds test speed)
    work = tmp_path / "stage_work"
    subprocess.run(
        [
            sys.executable,
            "-m",
            "crossed_wires.cli",
            "sentence-gen",
            "--work-dir",
            str(work),
            "--mode",
            "mock",
            "--candidates",
            "1",
            "--seed",
            "20261204",
        ],
        check=True,
    )
    garble_cfg = load_garble_config()
    assert (work / "candidates.json").exists()
    assert garble_cfg["rounds"] == 10
    subprocess.run(
        [
            sys.executable,
            "-m",
            "crossed_wires.cli",
            "tts",
            "--work-dir",
            str(work),
            "--mode",
            "mock",
            "--round",
            "1",
            "--candidate-index",
            "0",
        ],
        check=True,
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "crossed_wires.cli",
            "degrade",
            "--work-dir",
            str(work),
            "--mode",
            "mock",
            "--round",
            "1",
            "--candidate-index",
            "0",
        ],
        check=True,
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "crossed_wires.cli",
            "stt",
            "--work-dir",
            str(work),
            "--mode",
            "mock",
            "--round",
            "1",
            "--candidate-index",
            "0",
        ],
        check=True,
    )
    assert (work / "cand-00" / "round-01.opus").exists()
    assert (work / "cand-00" / "round-01-stt.json").exists()
