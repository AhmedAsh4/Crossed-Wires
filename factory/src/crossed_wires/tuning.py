"""Pre-launch blind tuning: log the creator's per-round scores and compare them to the bots.

The creator plays queued puzzles blind in the web preview (`/?preview=1&date=...`), copies
the tuning line shown on the result page, and appends it with `crossed-wires tune-log`.
`crossed-wires tune-report` then lines each logged day up with the solver curve stored in
that day's puzzle.json and suggests acceptance/garble adjustments.
"""

from __future__ import annotations

import json
import math
import re
from datetime import UTC, datetime
from pathlib import Path
from statistics import mean, median
from typing import Any

from crossed_wires.solver.reconstructor import PLAYABLE_ROUNDS_ORDER

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# Suggestions are only worth making past this many points of disagreement
_SHIFT_THRESHOLD = 0.05


def _is_score(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100


def make_log_entry(raw: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """Validate one tuning line from the preview result page."""
    date_utc = str(raw.get("date", ""))
    scores = raw.get("attemptScores")
    number = raw.get("puzzleNumber")
    won = raw.get("won")
    if not _DATE.match(date_utc):
        raise ValueError("date must be YYYY-MM-DD")
    if not isinstance(number, int) or isinstance(number, bool) or number < 1:
        raise ValueError("puzzleNumber must be a positive integer")
    if not isinstance(won, bool):
        raise ValueError("won must be true or false")
    if (
        not isinstance(scores, list)
        or not 1 <= len(scores) <= len(PLAYABLE_ROUNDS_ORDER)
        or not all(_is_score(s) for s in scores)
    ):
        raise ValueError("attemptScores must be 1-6 integers from 0 to 100")
    logged = raw.get("loggedAtUtc")
    if not isinstance(logged, str) or not logged:
        stamp = (now or datetime.now(UTC)).replace(microsecond=0).isoformat()
        logged = stamp.replace("+00:00", "Z")
    return {
        "date": date_utc,
        "puzzleNumber": number,
        "attemptScores": list(scores),
        "won": won,
        "loggedAtUtc": logged,
    }


def append_log(path: Path, entry: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(entry, sort_keys=True) + "\n")


def load_log(path: Path) -> list[dict[str, Any]]:
    """Logged days, the latest line winning when a day was logged twice."""
    by_date: dict[str, dict[str, Any]] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            entry = make_log_entry(json.loads(line))
            by_date[entry["date"]] = entry
    return [by_date[d] for d in sorted(by_date)]


def creator_curve(entry: dict[str, Any]) -> dict[int, float]:
    """Guess i was heard at round 11 - i; after a win the last score carries forward."""
    scores = [s / 100 for s in entry["attemptScores"]]
    return {
        round_num: scores[idx] if idx < len(scores) else scores[-1]
        for idx, round_num in enumerate(PLAYABLE_ROUNDS_ORDER)
    }


def _attempts_to_solve(curve: dict[int, float], threshold: float = 0.9) -> int:
    for idx, round_num in enumerate(PLAYABLE_ROUNDS_ORDER):
        if curve[round_num] >= threshold:
            return idx + 1
    return len(PLAYABLE_ROUNDS_ORDER) + 1


def build_report(
    entries: list[dict[str, Any]],
    puzzles_dir: Path,
    acceptance: dict[str, Any],
) -> dict[str, Any]:
    """Creator vs bot per round, RMSE, easy/hard agreement and suggested config moves."""
    days: list[dict[str, Any]] = []
    for entry in entries:
        puzzle_json = puzzles_dir / entry["date"] / "puzzle.json"
        if not puzzle_json.exists():
            continue
        doc = json.loads(puzzle_json.read_text(encoding="utf-8"))
        bot_raw = doc["reproducibility"]["solverCurve"]
        bot = {r: float(bot_raw.get(str(r), 0.0)) for r in PLAYABLE_ROUNDS_ORDER}
        days.append({"date": entry["date"], "creator": creator_curve(entry), "bot": bot})
    if not days:
        return {"days": 0, "message": "no logged day has a puzzle.json to compare against"}

    per_round: dict[int, dict[str, float]] = {}
    for r in PLAYABLE_ROUNDS_ORDER:
        creator = round(mean(d["creator"][r] for d in days), 3)
        bot = round(mean(d["bot"][r] for d in days), 3)
        per_round[r] = {"creator": creator, "bot": bot, "diff": round(creator - bot, 3)}
    squared = [(d["creator"][r] - d["bot"][r]) ** 2 for d in days for r in PLAYABLE_ROUNDS_ORDER]

    creator_cost = [_attempts_to_solve(d["creator"]) for d in days]
    bot_cost = [_attempts_to_solve(d["bot"]) for d in days]
    c_mid, b_mid = median(creator_cost), median(bot_cost)
    agree = sum((c > c_mid) == (b > b_mid) for c, b in zip(creator_cost, bot_cost, strict=True))
    return {
        "days": len(days),
        "perRound": {str(r): v for r, v in per_round.items()},
        "rmse": round(math.sqrt(sum(squared) / len(squared)), 4),
        "easyHardAgreement": round(agree / len(days), 3),
        "recommendations": _recommend(per_round, acceptance),
    }


def _recommend(per_round: dict[int, dict[str, float]], acceptance: dict[str, Any]) -> list[str]:
    """Bots stand in for people: where people beat the bots, bot thresholds should drop."""
    notes: list[str] = []
    d10, d6 = per_round[10]["diff"], per_round[6]["diff"]
    if abs(d10) >= _SHIFT_THRESHOLD:
        lo = round(float(acceptance.get("round10_min", 0.2)) - d10, 2)
        hi = round(float(acceptance.get("round10_max", 0.5)) - d10, 2)
        notes.append(f"acceptance-default.yaml: round10_min {lo}, round10_max {hi}")
    if abs(d6) >= _SHIFT_THRESHOLD:
        value = round(min(0.99, float(acceptance.get("round6_min", 0.8)) - d6), 2)
        notes.append(f"acceptance-default.yaml: round6_min {value}")
    target = acceptance.get("target_curve", {})
    moved = {
        r: round(min(0.99, max(0.0, float(target.get(r, target.get(str(r), 0.5))) - v["diff"])), 2)
        for r, v in per_round.items()
        if abs(v["diff"]) >= _SHIFT_THRESHOLD
    }
    if moved:
        notes.append(f"acceptance-default.yaml: target_curve {moved}")
    if per_round[10]["creator"] > 0.5:
        notes.append(
            "garble-default.yaml: round 10 too easy; raise noise_db_by_round 9-10 by 1.5 dB"
        )
    if per_round[6]["creator"] < 0.8:
        notes.append(
            "garble-default.yaml: round 6 too hard; lower noise_db_by_round 5-7 by 1.5 dB"
        )
    return notes or ["creator and bots agree; keep the current defaults"]


def format_report(report: dict[str, Any]) -> str:
    """Short markdown report for the terminal or a step summary."""
    if not report.get("days"):
        return f"# Blind tuning report\n\n{report.get('message', 'no data')}\n"
    lines = [
        "# Blind tuning report",
        "",
        f"Days compared: {report['days']} · RMSE {report['rmse']} · "
        f"easy/hard agreement {report['easyHardAgreement']:.0%}",
        "",
        "| Round | Creator | Bots | Creator - bots |",
        "| --- | --- | --- | --- |",
    ]
    for r in PLAYABLE_ROUNDS_ORDER:
        row = report["perRound"][str(r)]
        lines.append(f"| {r} | {row['creator']:.2f} | {row['bot']:.2f} | {row['diff']:+.2f} |")
    lines += ["", "## Suggested adjustments", ""]
    lines += [f"- {note}" for note in report["recommendations"]]
    return "\n".join(lines) + "\n"
