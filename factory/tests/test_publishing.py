"""Nightly publishing: per-date seeds, buffer health, seeding, validated sync, run checks."""

from __future__ import annotations

import io
import json
import shutil
import sys
from pathlib import Path

import pytest

from crossed_wires.cli import main
from crossed_wires.config import load_acceptance_config
from crossed_wires.determinism import date_seed
from crossed_wires.publishing import (
    PublishError,
    buffer_report,
    check_puzzle_dir,
    fetch_calibration,
    plan_nightly,
    schema_errors,
    sync_publish,
    verify_run,
    write_seed_dir,
)
from crossed_wires.queue import PuzzleQueueManager

REPO_ROOT = Path(__file__).resolve().parents[2]
REPO_QUEUE = REPO_ROOT / "publish" / "queue.json"
REPO_PUZZLES = REPO_ROOT / "web" / "public" / "puzzles"
sys.path.insert(0, str(REPO_ROOT / "k8s"))
import driver  # noqa: E402


# The tests are written against the two launch days; the nightly keeps adding real ones
FIXTURE_LAST_DATE = "2026-12-04"


def _repo_copy(tmp_path: Path) -> tuple[Path, Path]:
    """A throwaway copy of the repo's publish/ and web/public/puzzles/, cut to the launch days."""
    queue_dir = tmp_path / "repo" / "publish"
    puzzles_dir = tmp_path / "repo" / "puzzles"
    queue_dir.mkdir(parents=True)
    puzzles_dir.mkdir(parents=True)

    def early(entries: list[dict]) -> list[dict]:
        return [e for e in entries if e["date"] <= FIXTURE_LAST_DATE]

    queue = json.loads(REPO_QUEUE.read_text(encoding="utf-8"))
    queue["activeQueue"] = early(queue["activeQueue"])
    queue["archive"] = early(queue["archive"])
    (queue_dir / "queue.json").write_text(json.dumps(queue, indent=2), encoding="utf-8")

    index = json.loads((REPO_PUZZLES / "index.json").read_text(encoding="utf-8"))
    index["puzzles"] = early(index["puzzles"])
    (puzzles_dir / "index.json").write_text(json.dumps(index, indent=2), encoding="utf-8")
    for entry in index["puzzles"]:
        shutil.copytree(REPO_PUZZLES / entry["date"], puzzles_dir / entry["date"])
    return queue_dir, puzzles_dir


def _stage_run(
    work: Path, seed_dir: Path | None, candidates: int, seed: int, date: str, count: int = 1
) -> None:
    """The cluster's stage order, run in-process (what k8s/driver.py does with Jobs)."""
    if seed_dir is not None:
        shutil.copytree(seed_dir, work / "publish")
    gen = ["sentence-gen", "--work-dir", str(work), "--mode", "mock",
           "--candidates", str(candidates), "--seed", str(seed)]
    if seed_dir is not None:
        gen += ["--exclude-file", str(work / "publish" / "used-sentences.txt")]
    assert main(gen) == 0
    for idx in range(candidates):
        for rnd in range(1, 11):
            for stage in ("tts", "degrade", "stt"):
                assert main([stage, "--work-dir", str(work), "--mode", "mock", "--round",
                             str(rnd), "--candidate-index", str(idx)]) == 0
        assert main(["solver", "--work-dir", str(work), "--mode", "mock",
                     "--candidate-index", str(idx)]) == 0
    assert main(["select-publish", "--work-dir", str(work), "--mode", "mock",
                 "--publish-dir", str(work / "publish"), "--date", date,
                 "--count", str(count)]) == 0


def test_date_seed_is_per_date_and_matches_the_driver() -> None:
    assert date_seed(20261204, "2026-12-05") == date_seed(20261204, "2026-12-05")
    assert date_seed(20261204, "2026-12-05") != date_seed(20261204, "2026-12-06")
    assert driver.date_seed(20261204, "2026-12-05") == date_seed(20261204, "2026-12-05")


def test_repo_publish_state_is_consistent() -> None:
    queue = json.loads(REPO_QUEUE.read_text(encoding="utf-8"))
    assert schema_errors(queue, "queue") == []
    index = json.loads((REPO_PUZZLES / "index.json").read_text(encoding="utf-8"))
    entries = {(e["date"], e["puzzleNumber"]) for e in queue["archive"] + queue["activeQueue"]}
    assert entries == {(e["date"], e["puzzleNumber"]) for e in index["puzzles"]}
    for entry in index["puzzles"]:
        folder = REPO_PUZZLES / entry["date"]
        assert check_puzzle_dir(folder, entry["date"], entry["puzzleNumber"]) == []


def test_buffer_report_and_plan_flag_a_missing_day(tmp_path) -> None:
    _, puzzles = _repo_copy(tmp_path)
    report = buffer_report(puzzles, "2026-12-06")
    assert report["runwayDays"] == 0 and not report["hasToday"]
    assert report["fallbackDate"] == "2026-12-04"
    plan = plan_nightly(puzzles, 20261204, "2026-12-06")
    assert plan["firstSlot"] == "2026-12-06" and plan["publishCount"] == 7
    assert plan["seed"] == date_seed(20261204, "2026-12-06")
    ahead = plan_nightly(puzzles, 20261204, "2026-12-03", max_publish=3)
    assert ahead["firstSlot"] == "2026-12-05" and ahead["publishCount"] == 3
    assert buffer_report(puzzles, "2026-12-03")["runwayDays"] == 2


def test_staged_run_continues_numbering_and_syncs(tmp_path) -> None:
    queue_dir, puzzles = _repo_copy(tmp_path)
    seed_dir = tmp_path / "seed"
    assert write_seed_dir(queue_dir / "queue.json", puzzles, seed_dir)["usedSentences"] == 2

    work = tmp_path / "work"
    _stage_run(work, seed_dir, candidates=4, seed=20261204, date="2026-12-05", count=2)
    assert verify_run(work, load_acceptance_config()) == []

    used = (seed_dir / "used-sentences.txt").read_text(encoding="utf-8").lower()
    for cand in json.loads((work / "candidates.json").read_text(encoding="utf-8")):
        assert cand["sentence"].lower() not in used

    result = sync_publish(work / "publish", queue_dir, puzzles, "2026-12-05")
    assert [a["puzzleNumber"] for a in result["added"]] == [3, 4]
    assert [a["date"] for a in result["added"]] == ["2026-12-05", "2026-12-06"]
    index = json.loads((puzzles / "index.json").read_text(encoding="utf-8"))
    assert [e["puzzleNumber"] for e in index["puzzles"]] == [1, 2, 3, 4]
    queue = json.loads((queue_dir / "queue.json").read_text(encoding="utf-8"))
    assert schema_errors(queue, "queue") == []
    assert [e["date"] for e in queue["archive"]] == ["2026-12-03", "2026-12-04"]
    assert queue["activeQueue"][0]["status"] == "published"
    assert not (puzzles / "used-sentences.txt").exists()

    # Syncing the same export again adds nothing
    assert sync_publish(work / "publish", queue_dir, puzzles, "2026-12-05")["added"] == []


def test_sync_is_all_or_nothing(tmp_path) -> None:
    queue_dir, puzzles = _repo_copy(tmp_path)
    export = tmp_path / "export"
    export.mkdir()
    queue = json.loads((queue_dir / "queue.json").read_text(encoding="utf-8"))
    queue["activeQueue"].append(
        {
            "date": "2026-12-05",
            "puzzleNumber": 3,
            "puzzlePath": "puzzles/2026-12-05/puzzle.json",
            "status": "queued",
        }
    )
    (export / "queue.json").write_text(json.dumps(queue), encoding="utf-8")
    shutil.copytree(puzzles / "2026-12-04", export / "puzzles" / "2026-12-05")
    before = (queue_dir / "queue.json").read_text(encoding="utf-8")

    with pytest.raises(PublishError, match="2026-12-05"):  # its puzzle.json still names 12-04
        sync_publish(export, queue_dir, puzzles, "2026-12-05")
    assert not (puzzles / "2026-12-05").exists()
    assert (queue_dir / "queue.json").read_text(encoding="utf-8") == before

    queue["archive"] = []  # history dropped -> refused
    (export / "queue.json").write_text(json.dumps(queue), encoding="utf-8")
    with pytest.raises(PublishError, match="dropped"):
        sync_publish(export, queue_dir, puzzles, "2026-12-05")


def test_oversized_audio_is_rejected(tmp_path) -> None:
    _, puzzles = _repo_copy(tmp_path)
    day = puzzles / "2026-12-04"
    (day / "round-10.opus").write_bytes(b"0" * 310_000)
    assert any("playable audio" in p for p in check_puzzle_dir(day, "2026-12-04", 2))


def test_veto_in_repo_layout_refuses_played_days(tmp_path) -> None:
    queue_dir, puzzles = _repo_copy(tmp_path)
    seed_dir = tmp_path / "seed"
    write_seed_dir(queue_dir / "queue.json", puzzles, seed_dir)
    work = tmp_path / "work"
    _stage_run(work, seed_dir, candidates=4, seed=20261204, date="2026-12-05", count=2)
    sync_publish(work / "publish", queue_dir, puzzles, "2026-12-05")

    base = ["veto", "--publish-dir", str(queue_dir), "--puzzles-dir", str(puzzles),
            "--today", "2026-12-05", "--reason", "too noisy"]
    assert main([*base, "--date", "2026-12-04"]) == 1  # already played
    shifted = json.loads((puzzles / "2026-12-06" / "puzzle.json").read_text(encoding="utf-8"))
    assert main([*base, "--date", "2026-12-05"]) == 0
    moved = json.loads((puzzles / "2026-12-05" / "puzzle.json").read_text(encoding="utf-8"))
    assert moved["originalSentence"] == shifted["originalSentence"]
    assert moved["puzzleNumber"] == 3 and not (puzzles / "2026-12-06").exists()
    queue = PuzzleQueueManager(publish_dir=queue_dir, puzzles_dir=puzzles).load_queue()
    assert queue["vetoed"][0]["reason"] == "too noisy"
    index = json.loads((puzzles / "index.json").read_text(encoding="utf-8"))
    assert [e["date"] for e in index["puzzles"]][-1] == "2026-12-05"


class _Reply(io.BytesIO):
    def __enter__(self) -> _Reply:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def test_fetch_calibration_reads_stats_and_degrades() -> None:
    seen = []

    def opener(request, timeout):
        seen.append(request.full_url)
        return _Reply(json.dumps({"plays": 140, "solveRate": 0.81234}).encode())

    good = fetch_calibration("https://stats.example.workers.dev/", "2026-12-04", opener=opener)
    assert good == {"date": "2026-12-04", "solveRate": 0.8123, "plays": 140, "source": "stats"}
    assert seen == ["https://stats.example.workers.dev/api/stats/daily?date=2026-12-04"]

    def broken(request, timeout):
        raise OSError("down")

    assert fetch_calibration("https://x.dev", "2026-12-04", opener=broken)["solveRate"] is None
    assert fetch_calibration("http://x.dev", "2026-12-04", opener=opener)["source"] == "neutral"
    assert fetch_calibration("", "2026-12-04")["plays"] == 0

    def weird(request, timeout):
        return _Reply(json.dumps({"plays": "lots", "solveRate": 7}).encode())

    assert fetch_calibration("https://x.dev", "2026-12-04", opener=weird)["source"] == "neutral"


def test_cli_plan_and_buffer_status(tmp_path, capsys) -> None:
    _, puzzles = _repo_copy(tmp_path)
    assert main(["plan-nightly", "--puzzles-dir", str(puzzles), "--today", "2026-12-05"]) == 0
    assert json.loads(capsys.readouterr().out)["firstSlot"] == "2026-12-05"
    status = ["buffer-status", "--puzzles-dir", str(puzzles), "--today", "2026-12-05"]
    assert main([*status, "--min-days", "3"]) == 2  # low buffer -> non-zero for the alert
    capsys.readouterr()
    assert main(["date-seed", "--date", "2026-12-05"]) == 0
    assert int(capsys.readouterr().out) == date_seed(20261204, "2026-12-05")


def test_setup_failure_prints_pod_and_event_diagnostics(monkeypatch, capsys) -> None:
    calls: list[list[str]] = []

    def fake_kubectl(args, stdin=None, check=True):
        calls.append(args)
        if args[0] == "wait":
            raise RuntimeError("kubectl wait failed: timed out")
        if args[:2] == ["get", "serviceaccount"]:
            return "serviceaccount/default"
        return "io   0/1   ImagePullBackOff" if args[:2] == ["get", "pods,pvc"] else ""

    monkeypatch.setattr(driver, "_kubectl", fake_kubectl)
    code = driver.main(["--run-id", "t", "--mode", "mock"])
    assert code == 1
    assert ["get", "events", "--namespace", "crossed-wires-t", "--sort-by=.lastTimestamp"] in calls
    assert "ImagePullBackOff" in capsys.readouterr().out


def test_waits_for_default_service_account_before_creating_pods(monkeypatch) -> None:
    replies = iter(["", "", "serviceaccount/default"])
    monkeypatch.setattr(driver, "_kubectl", lambda args, stdin=None, check=True: next(replies))
    monkeypatch.setattr(driver.time, "sleep", lambda _s: None)
    driver._wait_default_service_account("ns")
    assert next(replies, None) is None  # polled until the account existed


def test_hybrid_mode_scores_transcripts_only_without_gemini() -> None:
    assert driver.solver_plan("hybrid", 18, 20) == ("none", 1)
    assert driver.solver_plan("real", 18, 20) == ("auto", 1)


def test_check_only_counts_passing_and_writes_nothing_to_the_queue(tmp_path) -> None:
    queue_dir, _ = _repo_copy(tmp_path)
    work = tmp_path / "work"
    shutil.copytree(queue_dir, work / "publish")
    before = (work / "publish" / "queue.json").read_bytes()
    gen = ["sentence-gen", "--work-dir", str(work), "--mode", "mock", "--candidates", "1",
           "--seed", "7"]
    assert main(gen) == 0
    for rnd in range(1, 11):
        for stage in ("tts", "degrade", "stt"):
            assert main([stage, "--work-dir", str(work), "--mode", "mock", "--round", str(rnd),
                         "--candidate-index", "0"]) == 0
    assert main(["solver", "--work-dir", str(work), "--mode", "mock",
                 "--candidate-index", "0"]) == 0
    check = ["select-publish", "--work-dir", str(work), "--mode", "mock", "--publish-dir",
             str(work / "publish"), "--date", "2026-12-05", "--check-only",
             "--yesterday-solve-rate", "0.2", "--yesterday-plays", "500"]
    assert main(check) == 0
    result = json.loads((work / "select-result.json").read_text(encoding="utf-8"))
    assert result["scored"] == 1 and result["passing"] in (0, 1)
    assert (work / "publish" / "queue.json").read_bytes() == before  # no calibration, no enqueue
    assert not (work / "publish" / "puzzles").exists()
