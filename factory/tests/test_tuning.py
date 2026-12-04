"""Blind tuning: log validation, creator curves and the creator-vs-bot report."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from crossed_wires.cli import main
from crossed_wires.config import load_acceptance_config
from crossed_wires.tuning import build_report, creator_curve, format_report, make_log_entry

REPO_PUZZLES = Path(__file__).resolve().parents[2] / "web" / "public" / "puzzles"


def _line(date: str, scores: list[int], won: bool) -> str:
    return json.dumps({"date": date, "puzzleNumber": 1, "attemptScores": scores, "won": won})


def test_log_entry_validation() -> None:
    entry = make_log_entry(json.loads(_line("2026-12-03", [20, 40, 100], True)))
    assert entry["attemptScores"] == [20, 40, 100] and entry["loggedAtUtc"].endswith("Z")
    for bad in (
        {"date": "12/03", "puzzleNumber": 1, "attemptScores": [1], "won": True},
        {"date": "2026-12-03", "puzzleNumber": 0, "attemptScores": [1], "won": True},
        {"date": "2026-12-03", "puzzleNumber": 1, "attemptScores": [101], "won": True},
        {"date": "2026-12-03", "puzzleNumber": 1, "attemptScores": [1] * 7, "won": False},
        {"date": "2026-12-03", "puzzleNumber": 1, "attemptScores": [1], "won": "yes"},
    ):
        with pytest.raises(ValueError):
            make_log_entry(bad)


def test_creator_curve_carries_the_winning_score_forward() -> None:
    curve = creator_curve({"attemptScores": [20, 60, 100]})
    assert curve == {10: 0.2, 9: 0.6, 8: 1.0, 7: 1.0, 6: 1.0, 5: 1.0}


def test_report_compares_against_bot_curves(tmp_path) -> None:
    puzzles = tmp_path / "puzzles"
    shutil.copytree(REPO_PUZZLES, puzzles)
    entries = [
        make_log_entry(json.loads(_line("2026-12-03", [90, 100], True))),
        make_log_entry(json.loads(_line("2026-12-04", [10, 20, 30, 40, 50, 60], False))),
        make_log_entry(json.loads(_line("2030-01-01", [50], True))),  # no puzzle: skipped
    ]
    report = build_report(entries, puzzles, load_acceptance_config())
    assert report["days"] == 2
    assert set(report["perRound"]) == {"10", "9", "8", "7", "6", "5"}
    assert 0.0 <= report["rmse"] <= 1.0 and 0.0 <= report["easyHardAgreement"] <= 1.0
    assert report["recommendations"]
    text = format_report(report)
    assert "| 10 |" in text and "Suggested adjustments" in text


def test_cli_tune_log_and_report(tmp_path) -> None:
    log = tmp_path / "tuning" / "creator-log.jsonl"
    entry = _line("2026-12-03", [30, 95], True)
    assert main(["tune-log", "--log", str(log), "--entry", entry]) == 0
    assert main(["tune-log", "--log", str(log), "--entry", "{not json"]) == 1
    assert len(log.read_text(encoding="utf-8").splitlines()) == 1
    out = tmp_path / "report.md"
    report_args = ["tune-report", "--log", str(log), "--puzzles-dir", str(REPO_PUZZLES)]
    assert main([*report_args, "--out", str(out)]) == 0
    assert "Days compared: 1" in out.read_text(encoding="utf-8")
