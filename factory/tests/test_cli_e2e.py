"""In-process end-to-end CLI tests covering run-local and veto."""

from __future__ import annotations

import json
from pathlib import Path

from crossed_wires.cli import main


def test_cli_run_local_and_veto_end_to_end(tmp_path: Path) -> None:
    rc1 = main(
        [
            "run-local",
            "--mode",
            "mock",
            "--candidates",
            "4",
            "--seed",
            "20261204",
            "--date",
            "2026-12-04",
            "--out",
            str(tmp_path),
        ]
    )
    assert rc1 == 0

    publish_dir = tmp_path / "publish"
    queue_file = publish_dir / "queue.json"
    index_file = publish_dir / "puzzles" / "index.json"
    day1_dir = publish_dir / "puzzles" / "2026-12-04"
    day1_json = day1_dir / "puzzle.json"

    assert queue_file.exists()
    assert index_file.exists()
    assert day1_json.exists()
    assert (day1_dir / "clean.opus").exists()
    for r in range(1, 11):
        assert (day1_dir / f"round-{r:02d}.opus").exists()

    doc1 = json.loads(day1_json.read_text(encoding="utf-8"))
    for key in (
        "id",
        "puzzleNumber",
        "date",
        "category",
        "originalSentence",
        "words",
        "playableRounds",
        "cleanAudioFile",
        "playableAudioTotalBytes",
        "rounds",
        "reproducibility",
    ):
        assert key in doc1
    assert 0 < doc1["playableAudioTotalBytes"] < 307200
    assert len(doc1["rounds"]) == 10

    # Enqueue a second day and veto day 1 -> day 2 shifts cleanly into 2026-12-04
    rc2 = main(
        [
            "run-local",
            "--mode",
            "mock",
            "--candidates",
            "4",
            "--seed",
            "20261205",
            "--date",
            "2026-12-05",
            "--out",
            str(tmp_path),
        ]
    )
    assert rc2 == 0
    assert (publish_dir / "puzzles" / "2026-12-05" / "puzzle.json").exists()

    rc_veto = main(
        [
            "veto",
            "--publish-dir",
            str(publish_dir),
            "--date",
            "2026-12-04",
            "--reason",
            "test",
        ]
    )
    assert rc_veto == 0

    queue_after = json.loads(queue_file.read_text(encoding="utf-8"))
    assert len(queue_after["activeQueue"]) == 1
    assert queue_after["activeQueue"][0]["date"] == "2026-12-04"
    assert queue_after["activeQueue"][0]["puzzleNumber"] == 1
    assert not (publish_dir / "puzzles" / "2026-12-05").exists()
