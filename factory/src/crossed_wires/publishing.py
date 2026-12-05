"""Nightly publishing glue: buffer health, cluster seeding, validated repo sync, run checks.

Single source of truth in the repo:
- ``publish/queue.json``: the 7-day queue, archive, vetoes and calibrated target curve
  (kept out of the served site because it records vetoed sentences);
- ``web/public/puzzles/``: ``index.json`` plus one ``<YYYY-MM-DD>/`` folder per puzzle,
  served by Cloudflare Pages.
"""

from __future__ import annotations

import json
import os
import shutil
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from crossed_wires.determinism import date_seed
from crossed_wires.queue import PuzzleQueueManager
from crossed_wires.solver.reconstructor import PLAYABLE_ROUNDS_ORDER

MAX_PLAYABLE_BYTES = 307_200
USED_SENTENCES_FILE = "used-sentences.txt"
_CALIBRATION_BODY_LIMIT = 65_536


class PublishError(RuntimeError):
    """A publish artefact failed validation; nothing was written."""


def _schema_dir() -> Path:
    env_dir = os.environ.get("CW_SCHEMA_DIR")
    if env_dir:
        return Path(env_dir)
    return Path(__file__).resolve().parents[3] / "shared" / "schemas"


def schema_errors(doc: Any, schema_name: str) -> list[str]:
    """Validate `doc` against shared/schemas/<schema_name>.schema.json."""
    try:
        import jsonschema
    except ImportError as exc:  # pragma: no cover - exercised only without the extra
        raise PublishError("install crossed-wires-factory[publish] for jsonschema") from exc
    schema_path = _schema_dir() / f"{schema_name}.schema.json"
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(doc), key=lambda e: [str(p) for p in e.absolute_path])
    return [
        f"{'/'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in errors
    ]


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise PublishError(f"missing {path.name}") from None
    except ValueError:
        raise PublishError(f"{path.name} is not valid JSON") from None


def _index_dates(puzzles_dir: Path) -> list[str]:
    index = _read_json(puzzles_dir / "index.json")
    return sorted(str(entry["date"]) for entry in index.get("puzzles", []))


def buffer_report(puzzles_dir: Path, today_utc: str, target_days: int = 7) -> dict[str, Any]:
    """How many days, from today, players get a fresh puzzle before the site repeats one."""
    dates = _index_dates(puzzles_dir)
    available = set(dates)
    runway = 0
    cursor = date.fromisoformat(today_utc)
    while cursor.isoformat() in available:
        runway += 1
        cursor += timedelta(days=1)
    has_today = today_utc in available
    earlier = [d for d in dates if d < today_utc]
    return {
        "todayUtc": today_utc,
        "latestDate": dates[-1] if dates else None,
        "runwayDays": runway,
        "targetDays": target_days,
        "deficit": max(0, target_days - runway),
        "healthy": runway >= target_days,
        "hasToday": has_today,
        # What the site serves today when it has no puzzle for today (a repeat)
        "fallbackDate": None if has_today else (earlier[-1] if earlier else None),
    }


def plan_nightly(
    puzzles_dir: Path,
    base_seed: int,
    today_utc: str,
    max_publish: int = 7,
    target_days: int = 7,
) -> dict[str, Any]:
    """Pick the first open slot, its per-date seed, and how many puzzles this run publishes."""
    buffer = buffer_report(puzzles_dir, today_utc, target_days)
    latest = buffer["latestDate"]
    first_slot = today_utc
    if latest and latest >= today_utc:
        first_slot = (date.fromisoformat(latest) + timedelta(days=1)).isoformat()
    return {
        "todayUtc": today_utc,
        "firstSlot": first_slot,
        "seed": date_seed(base_seed, first_slot),
        "publishCount": max(1, min(max_publish, buffer["deficit"])),
        "buffer": buffer,
    }


def write_seed_dir(queue_file: Path, puzzles_dir: Path, out_dir: Path) -> dict[str, Any]:
    """Stage what the in-cluster publish dir needs: the live queue and used sentences."""
    queue = _read_json(queue_file)
    errors = schema_errors(queue, "queue")
    if errors:
        raise PublishError(f"publish/queue.json invalid: {errors[0]}")
    out_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(queue_file, out_dir / "queue.json")
    used: set[str] = set()
    for puzzle_json in sorted(puzzles_dir.glob("*/puzzle.json")):
        used.add(str(_read_json(puzzle_json).get("originalSentence", "")).strip())
    for vetoed in queue.get("vetoed", []):
        used.add(str(vetoed.get("originalSentence", "")).strip())
    lines = sorted(s for s in used if s)
    (out_dir / USED_SENTENCES_FILE).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"queue": str(out_dir / "queue.json"), "usedSentences": len(lines)}


def _entries_by_date(queue: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {e["date"]: e for e in queue.get("archive", []) + queue.get("activeQueue", [])}


def check_puzzle_dir(folder: Path, expected_date: str, expected_number: int) -> list[str]:
    """Schema, identity, file presence and the 300 KB playable-audio budget for one day."""
    try:
        doc = _read_json(folder / "puzzle.json")
    except PublishError as exc:
        return [f"{expected_date}: {exc}"]
    problems = [f"{expected_date}: {e}" for e in schema_errors(doc, "puzzle")]
    if problems:
        return problems
    if doc["date"] != expected_date or doc["id"] != f"cw-{expected_date}":
        problems.append(f"{expected_date}: puzzle.json names {doc['date']}")
    if doc["puzzleNumber"] != expected_number:
        problems.append(f"{expected_date}: number {doc['puzzleNumber']} != {expected_number}")
    files = [doc["cleanAudioFile"], *(r["audioFile"] for r in doc["rounds"])]
    missing = [name for name in files if not (folder / name).is_file()]
    if missing:
        problems.append(f"{expected_date}: missing audio {', '.join(missing)}")
        return problems
    playable = set(doc["playableRounds"])
    actual = sum(
        (folder / r["audioFile"]).stat().st_size for r in doc["rounds"] if r["round"] in playable
    )
    if actual >= MAX_PLAYABLE_BYTES:
        problems.append(f"{expected_date}: playable audio {actual} bytes >= {MAX_PLAYABLE_BYTES}")
    return problems


def sync_publish(
    export_dir: Path, queue_dir: Path, puzzles_dir: Path, today_utc: str
) -> dict[str, Any]:
    """Copy newly published days from a factory export into the repo, all-or-nothing.

    Everything is validated before anything is written: the exported queue must keep
    every existing day with its number, new days must continue the dates and numbers
    monotonically, and every new puzzle must pass the schema and the audio budget.
    """
    exported = _read_json(export_dir / "queue.json")
    errors = schema_errors(exported, "queue")
    if errors:
        raise PublishError(f"exported queue.json invalid: {errors[0]}")
    old = _entries_by_date(_read_json(queue_dir / "queue.json"))
    new_all = _entries_by_date(exported)

    for day, entry in old.items():
        if new_all.get(day, {}).get("puzzleNumber") != entry["puzzleNumber"]:
            raise PublishError(f"export dropped or renumbered {day}")
    added = sorted(d for d in new_all if d not in old)
    last_date = max(old, default="0000-00-00")
    last_num = max((int(e["puzzleNumber"]) for e in old.values()), default=0)
    problems: list[str] = []
    for day in added:
        num = int(new_all[day]["puzzleNumber"])
        if day <= last_date or num <= last_num:
            problems.append(f"{day} #{num} does not continue after {last_date} #{last_num}")
        last_date, last_num = day, num
        if (puzzles_dir / day).exists():
            problems.append(f"{day} already exists in the repo")
        problems += check_puzzle_dir(export_dir / "puzzles" / day, day, num)
    if problems:
        raise PublishError("; ".join(problems))

    for day in added:
        shutil.copytree(export_dir / "puzzles" / day, puzzles_dir / day)
    manager = PuzzleQueueManager(publish_dir=queue_dir, puzzles_dir=puzzles_dir)
    manager.save_queue(exported)
    manager.save_queue(manager.roll_forward(today_utc))
    final_errors = schema_errors(manager.load_queue(), "queue")
    if final_errors:
        raise PublishError(f"merged queue.json invalid: {final_errors[0]}")
    return {
        "added": [{"date": d, "puzzleNumber": new_all[d]["puzzleNumber"]} for d in added],
        "buffer": buffer_report(puzzles_dir, today_utc),
    }


def curve_problems(curve: dict[str, float], rules: dict[str, Any]) -> list[str]:
    """The solver-curve acceptance rules (easy, solvable, gradual) on a published curve."""
    scores = {int(k): float(v) for k, v in curve.items()}
    problems: list[str] = []
    lo, hi = float(rules.get("round10_min", 0.2)), float(rules.get("round10_max", 0.5))
    if not lo <= scores.get(10, -1.0) <= hi:
        problems.append(f"round 10 score {scores.get(10)} outside [{lo}, {hi}]")
    round6_min = float(rules.get("round6_min", 0.8))
    if scores.get(6, 0.0) < round6_min:
        problems.append(f"round 6 score {scores.get(6)} below {round6_min}")
    jump = float(rules.get("max_round_jump", 0.4))
    for prev_r, next_r in zip(PLAYABLE_ROUNDS_ORDER, PLAYABLE_ROUNDS_ORDER[1:], strict=False):
        if scores.get(next_r, 0.0) - scores.get(prev_r, 0.0) > jump + 1e-6:
            problems.append(f"jump {prev_r}->{next_r} above {jump}")
    return problems


def _stage_file_names(rounds: int) -> list[str]:
    # solver.json is not required: scoring stops at the first candidates that pass
    names = ["round-00.txt", "clean.opus"]
    for r in range(1, rounds + 1):
        names += [
            f"round-{r:02d}-tts.json",
            f"round-{r:02d}-degrade.json",
            f"round-{r:02d}.opus",
            f"round-{r:02d}.txt",
            f"round-{r:02d}-stt.json",
        ]
    return names


def verify_run(work_dir: Path, rules: dict[str, Any], rounds: int = 10) -> list[str]:
    """Check a finished factory work dir: every stage's files, and the published puzzles."""
    problems: list[str] = []
    try:
        candidates = _read_json(work_dir / "candidates.json")
    except PublishError as exc:
        return [f"sentence-gen: {exc}"]
    if not candidates:
        problems.append("sentence-gen: no candidates")
    expected = _stage_file_names(rounds)
    for cand in candidates:
        cdir = work_dir / cand["candidate_id"]
        missing = [name for name in expected if not (cdir / name).is_file()]
        if missing:
            problems.append(f"{cand['candidate_id']}: missing {', '.join(missing[:5])}")

    publish = work_dir / "publish"
    try:
        queue = _read_json(publish / "queue.json")
    except PublishError as exc:
        return [*problems, f"select-publish: {exc}"]
    problems += [f"queue: {e}" for e in schema_errors(queue, "queue")]
    # Seeded days from earlier runs live in the repo, not here: check what this run wrote
    written = [e for e in queue.get("activeQueue", [])
               if (publish / "puzzles" / e["date"]).is_dir()]
    if not written:
        problems.append("select-publish: no puzzle written")
    for entry in written:
        folder = publish / "puzzles" / entry["date"]
        day_problems = check_puzzle_dir(folder, entry["date"], int(entry["puzzleNumber"]))
        problems += day_problems
        if not day_problems:
            curve = _read_json(folder / "puzzle.json")["reproducibility"]["solverCurve"]
            problems += [f"{entry['date']}: {p}" for p in curve_problems(curve, rules)]
    return problems


def fetch_calibration(
    base_url: str,
    date_utc: str,
    opener: Callable[..., Any] = urllib.request.urlopen,
    timeout: float = 10.0,
) -> dict[str, Any]:
    """Yesterday's live solve rate from the stats Worker, or neutral values on any trouble."""
    neutral: dict[str, Any] = {"date": date_utc, "solveRate": None, "plays": 0}
    parsed = urllib.parse.urlparse(base_url.strip())
    local = parsed.hostname in ("localhost", "127.0.0.1")
    if not parsed.hostname or (parsed.scheme != "https" and not local):
        return {**neutral, "source": "neutral", "reason": "stats URL missing or not https"}
    query = urllib.parse.urlencode({"date": date_utc})
    url = f"{base_url.strip().rstrip('/')}/api/stats/daily?{query}"
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with opener(request, timeout=timeout) as resp:
            data = json.loads(resp.read(_CALIBRATION_BODY_LIMIT).decode("utf-8"))
    except Exception as exc:  # noqa: BLE001 - calibration is optional; never fail the night
        return {**neutral, "source": "neutral", "reason": type(exc).__name__}
    plays = data.get("plays") if isinstance(data, dict) else None
    rate = data.get("solveRate") if isinstance(data, dict) else None
    valid_plays = isinstance(plays, int) and not isinstance(plays, bool) and plays >= 0
    valid_rate = rate is None or (
        isinstance(rate, int | float) and not isinstance(rate, bool) and 0.0 <= rate <= 1.0
    )
    if not (valid_plays and valid_rate):
        return {**neutral, "source": "neutral", "reason": "unexpected stats reply"}
    return {
        "date": date_utc,
        "solveRate": None if rate is None or plays == 0 else round(float(rate), 4),
        "plays": plays,
        "source": "stats",
    }
