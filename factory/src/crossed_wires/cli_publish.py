"""Publishing, alerting and tuning subcommands used by the GitHub workflows and the creator."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from crossed_wires.config import load_acceptance_config
from crossed_wires.determinism import date_seed
from crossed_wires.publishing import (
    PublishError,
    buffer_report,
    fetch_calibration,
    plan_nightly,
    sync_publish,
    verify_run,
    write_seed_dir,
)
from crossed_wires.tuning import append_log, build_report, format_report, load_log, make_log_entry

DEFAULT_BASE_SEED = 20261204


def _today(value: str | None) -> str:
    if value:
        return date.fromisoformat(value).isoformat()
    return datetime.now(UTC).date().isoformat()


def _emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, indent=2))


def cmd_date_seed(args: argparse.Namespace) -> int:
    print(date_seed(args.base_seed, _today(args.date)))
    return 0


def cmd_plan_nightly(args: argparse.Namespace) -> int:
    _emit(
        plan_nightly(
            Path(args.puzzles_dir),
            base_seed=args.base_seed,
            today_utc=_today(args.today),
            max_publish=args.max_publish,
            target_days=args.target_days,
        )
    )
    return 0


def cmd_buffer_status(args: argparse.Namespace) -> int:
    report = buffer_report(Path(args.puzzles_dir), _today(args.today), args.target_days)
    _emit(report)
    return 0 if report["runwayDays"] >= args.min_days else 2


def cmd_seed_publish(args: argparse.Namespace) -> int:
    try:
        _emit(write_seed_dir(Path(args.queue), Path(args.puzzles_dir), Path(args.out)))
    except PublishError as exc:
        _emit({"seeded": False, "error": str(exc)})
        return 1
    return 0


def cmd_sync_publish(args: argparse.Namespace) -> int:
    try:
        result = sync_publish(
            Path(args.export_dir), Path(args.queue_dir), Path(args.puzzles_dir), _today(args.today)
        )
    except PublishError as exc:
        _emit({"synced": False, "error": str(exc)})
        return 1
    _emit({"synced": True, **result})
    return 0 if result["added"] else 3


def cmd_verify_run(args: argparse.Namespace) -> int:
    rules = load_acceptance_config(Path(args.acceptance_config) if args.acceptance_config else None)
    problems = verify_run(Path(args.work_dir), rules, rounds=args.rounds)
    _emit({"ok": not problems, "problems": problems})
    return 0 if not problems else 1


def cmd_fetch_calibration(args: argparse.Namespace) -> int:
    target = args.date or (date.fromisoformat(_today(args.today)) - timedelta(days=1)).isoformat()
    _emit(fetch_calibration(args.url or "", target))
    return 0


def cmd_tune_log(args: argparse.Namespace) -> int:
    try:
        entry = make_log_entry(json.loads(args.entry))
    except (ValueError, TypeError, AttributeError) as exc:
        _emit({"logged": False, "error": str(exc)})
        return 1
    append_log(Path(args.log), entry)
    _emit({"logged": True, "entry": entry})
    return 0


def cmd_tune_report(args: argparse.Namespace) -> int:
    acceptance = load_acceptance_config(
        Path(args.acceptance_config) if args.acceptance_config else None
    )
    report = build_report(load_log(Path(args.log)), Path(args.puzzles_dir), acceptance)
    text = format_report(report)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    print(text)
    return 0


def register_publish_commands(sub: argparse._SubParsersAction) -> None:
    """Attach the publishing and tuning subcommands to the main `crossed-wires` parser."""
    p = sub.add_parser("date-seed", help="per-date nightly seed")
    p.add_argument("--date", default=None)
    p.add_argument("--base-seed", type=int, default=DEFAULT_BASE_SEED)
    p.set_defaults(handler=cmd_date_seed)

    p = sub.add_parser("plan-nightly", help="first open slot, seed and publish count")
    p.add_argument("--puzzles-dir", default="web/public/puzzles")
    p.add_argument("--base-seed", type=int, default=DEFAULT_BASE_SEED)
    p.add_argument("--today", default=None)
    p.add_argument("--max-publish", type=int, default=7)
    p.add_argument("--target-days", type=int, default=7)
    p.set_defaults(handler=cmd_plan_nightly)

    p = sub.add_parser("buffer-status", help="days of fresh puzzles left (exit 2 if low)")
    p.add_argument("--puzzles-dir", default="web/public/puzzles")
    p.add_argument("--today", default=None)
    p.add_argument("--target-days", type=int, default=7)
    p.add_argument("--min-days", type=int, default=0)
    p.set_defaults(handler=cmd_buffer_status)

    p = sub.add_parser("seed-publish", help="stage queue + used sentences for the cluster")
    p.add_argument("--queue", default="publish/queue.json")
    p.add_argument("--puzzles-dir", default="web/public/puzzles")
    p.add_argument("--out", required=True)
    p.set_defaults(handler=cmd_seed_publish)

    p = sub.add_parser("sync-publish", help="validate and copy new days into the repo")
    p.add_argument("--export-dir", required=True)
    p.add_argument("--queue-dir", default="publish")
    p.add_argument("--puzzles-dir", default="web/public/puzzles")
    p.add_argument("--today", default=None)
    p.set_defaults(handler=cmd_sync_publish)

    p = sub.add_parser("verify-run", help="check every stage output of a factory run")
    p.add_argument("--work-dir", required=True)
    p.add_argument("--rounds", type=int, default=10)
    p.add_argument("--acceptance-config", default=None)
    p.set_defaults(handler=cmd_verify_run)

    p = sub.add_parser("fetch-calibration", help="yesterday's solve rate from the stats Worker")
    p.add_argument("--url", default=None)
    p.add_argument("--date", default=None, help="defaults to the day before --today")
    p.add_argument("--today", default=None)
    p.set_defaults(handler=cmd_fetch_calibration)

    p = sub.add_parser("tune-log", help="append one blind-play tuning line")
    p.add_argument("--log", default="tuning/creator-log.jsonl")
    p.add_argument("--entry", required=True, help="the JSON line copied from the preview")
    p.set_defaults(handler=cmd_tune_log)

    p = sub.add_parser("tune-report", help="creator vs bots comparison report")
    p.add_argument("--log", default="tuning/creator-log.jsonl")
    p.add_argument("--puzzles-dir", default="web/public/puzzles")
    p.add_argument("--acceptance-config", default=None)
    p.add_argument("--out", default=None)
    p.set_defaults(handler=cmd_tune_report)
