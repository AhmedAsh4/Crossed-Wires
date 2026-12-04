"""7-day UTC puzzle buffer management, publishing, and manual veto shifting."""

from __future__ import annotations

import json
import shutil
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from crossed_wires.models import EvaluatedCandidate, PuzzleDocument
from crossed_wires.scoring.scorer import tokenize_words
from crossed_wires.solver.reconstructor import PLAYABLE_ROUNDS_ORDER


def _utc_now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


class PuzzleQueueManager:
    """Manages `queue.json`, `puzzles/index.json`, and `puzzles/<YYYY-MM-DD>/` directories."""

    def __init__(
        self,
        publish_dir: Path,
        target_curve: dict[int, float] | None = None,
        target_solve_rate: float = 0.70,
        buffer_days: int = 7,
        puzzles_dir: Path | None = None,
    ) -> None:
        # In the repo the queue lives in publish/ while the served puzzles live in
        # web/public/puzzles; inside the cluster both sit under one publish dir.
        self.publish_dir = publish_dir
        self.puzzles_dir = puzzles_dir or publish_dir / "puzzles"
        self.queue_file = publish_dir / "queue.json"
        self.index_file = self.puzzles_dir / "index.json"
        self.default_curve = target_curve or {
            10: 0.32,
            9: 0.44,
            8: 0.58,
            7: 0.72,
            6: 0.85,
            5: 0.94,
        }
        self.target_solve_rate = target_solve_rate
        self.buffer_days = buffer_days

    def load_queue(self) -> dict[str, Any]:
        """Load existing queue manifest or return a fresh initialized structure."""
        if self.queue_file.exists():
            return json.loads(self.queue_file.read_text(encoding="utf-8"))
        return {
            "updatedAtUtc": _utc_now_iso(),
            "targetCurve": {str(k): v for k, v in self.default_curve.items()},
            "targetSolveRate": self.target_solve_rate,
            "bufferDays": self.buffer_days,
            "activeQueue": [],
            "archive": [],
            "vetoed": [],
        }

    def save_queue(self, queue_data: dict[str, Any]) -> None:
        """Persist queue.json and puzzles/index.json cleanly."""
        self.publish_dir.mkdir(parents=True, exist_ok=True)
        self.puzzles_dir.mkdir(parents=True, exist_ok=True)
        queue_data["updatedAtUtc"] = _utc_now_iso()
        self.queue_file.write_text(json.dumps(queue_data, indent=2) + "\n", encoding="utf-8")

        # Write lightweight public puzzle index for frontend lookup (UTC date -> path)
        by_date: dict[str, dict[str, Any]] = {}
        for item in queue_data.get("archive", []) + queue_data.get("activeQueue", []):
            by_date[item["date"]] = {
                "date": item["date"],
                "puzzleNumber": item["puzzleNumber"],
                "puzzlePath": item["puzzlePath"],
            }
        ordered_dates = sorted(by_date.keys())
        index_payload = {
            "updatedAtUtc": queue_data["updatedAtUtc"],
            "puzzles": [by_date[d] for d in ordered_dates],
        }
        self.index_file.write_text(json.dumps(index_payload, indent=2) + "\n", encoding="utf-8")

    def _next_date_and_number(
        self, queue_data: dict[str, Any], start_date: date
    ) -> tuple[date, int]:
        active = queue_data.get("activeQueue", [])
        archive = queue_data.get("archive", [])
        all_items = archive + active
        if not all_items:
            return start_date, 1

        max_date = max(date.fromisoformat(item["date"]) for item in all_items)
        max_num = max(int(item["puzzleNumber"]) for item in all_items)
        next_date = max(start_date, max_date + timedelta(days=1))
        return next_date, max_num + 1

    def enqueue_winner(
        self,
        winner: EvaluatedCandidate,
        source_audio_dir: Path,
        start_date_utc: str | None = None,
    ) -> dict[str, Any]:
        """Publish a winning puzzle into the next available UTC slot in the 7-day buffer."""
        queue_data = self.load_queue()
        start_dt = (
            date.fromisoformat(start_date_utc)
            if start_date_utc
            else datetime.now(UTC).date()
        )
        assigned_date, puzzle_num = self._next_date_and_number(queue_data, start_dt)
        date_str = assigned_date.isoformat()

        target_dir = self.puzzles_dir / date_str
        target_dir.mkdir(parents=True, exist_ok=True)

        chain = winner.chain
        shutil.copy2(source_audio_dir / chain.clean_audio_file, target_dir / chain.clean_audio_file)
        for round_item in chain.rounds:
            shutil.copy2(
                source_audio_dir / round_item.audio_file,
                target_dir / round_item.audio_file,
            )

        doc = PuzzleDocument(
            id=f"cw-{date_str}",
            puzzle_number=puzzle_num,
            date=date_str,
            category=chain.category,
            original_sentence=chain.original_sentence,
            words=tokenize_words(chain.original_sentence),
            playable_rounds=list(PLAYABLE_ROUNDS_ORDER),
            clean_audio_file=chain.clean_audio_file,
            playable_audio_total_bytes=chain.playable_audio_total_bytes,
            rounds=chain.rounds,
            reproducibility={
                "seed": chain.seed,
                "configHash": chain.config_hash,
                "configVersion": chain.config_version,
                "ttsEngineVersion": chain.tts_engine_version,
                "sttEngineVersion": chain.stt_engine_version,
                "degradeEngineVersion": chain.degrade_engine_version,
                "solverCurve": {str(k): v for k, v in winner.curve.scores_by_round.items()},
                "generatedAtUtc": _utc_now_iso(),
            },
        )
        puzzle_json_path = target_dir / "puzzle.json"
        puzzle_json_path.write_text(json.dumps(doc.to_dict(), indent=2) + "\n", encoding="utf-8")

        entry = {
            "date": date_str,
            "puzzleNumber": puzzle_num,
            "puzzlePath": f"puzzles/{date_str}/puzzle.json",
            "status": "queued",
        }
        queue_data["activeQueue"].append(entry)
        self.save_queue(queue_data)
        return entry

    def roll_forward(self, today_utc: str) -> dict[str, Any]:
        """Archive entries before `today_utc` and mark today's entry published."""
        queue_data = self.load_queue()
        keep: list[dict[str, Any]] = []
        archived = {item["date"] for item in queue_data.get("archive", [])}
        for item in sorted(queue_data.get("activeQueue", []), key=lambda i: i["date"]):
            if item["date"] < today_utc:
                if item["date"] not in archived:
                    queue_data["archive"].append(
                        {k: item[k] for k in ("date", "puzzleNumber", "puzzlePath")}
                    )
            else:
                status = "published" if item["date"] == today_utc else item["status"]
                keep.append({**item, "status": status})
        queue_data["archive"].sort(key=lambda i: i["date"])
        queue_data["activeQueue"] = keep
        return queue_data

    def veto_puzzle(
        self,
        target_date_utc: str,
        reason: str = "manual veto",
        today_utc: str | None = None,
    ) -> dict[str, Any]:
        """Remove a queued puzzle for `target_date_utc` and pull later queued puzzles up 1 day.

        With `today_utc`, days already played (before today) are refused: they are history.
        """
        if today_utc is not None and target_date_utc < today_utc:
            raise ValueError(f"{target_date_utc} was already played; only today or later")
        queue_data = self.load_queue()
        active: list[dict[str, Any]] = sorted(
            queue_data.get("activeQueue", []), key=lambda item: item["date"]
        )

        match_idx = next(
            (i for i, item in enumerate(active) if item["date"] == target_date_utc),
            None,
        )
        if match_idx is None:
            raise ValueError(f"No queued puzzle found for date {target_date_utc}")

        vetoed_entry = active[match_idx]
        vetoed_dir = self.puzzles_dir / target_date_utc
        vetoed_sentence = ""
        vetoed_json = vetoed_dir / "puzzle.json"
        if vetoed_json.exists():
            vetoed_doc = json.loads(vetoed_json.read_text(encoding="utf-8"))
            vetoed_sentence = str(vetoed_doc.get("originalSentence", ""))

        # Move later queued entries temporarily to staging names, remove vetoed dir, then re-slot
        later = active[match_idx + 1 :]
        staged: list[tuple[dict[str, Any], Path]] = []
        staging_root = self.puzzles_dir / ".veto-staging"
        if staging_root.exists():
            shutil.rmtree(staging_root)
        staging_root.mkdir(parents=True, exist_ok=True)

        for idx, item in enumerate(later):
            src_dir = self.puzzles_dir / item["date"]
            tmp_dir = staging_root / f"shift-{idx}"
            if src_dir.exists():
                shutil.move(str(src_dir), str(tmp_dir))
            staged.append((item, tmp_dir))

        if vetoed_dir.exists():
            shutil.rmtree(vetoed_dir)

        new_later: list[dict[str, Any]] = []
        prev_date = date.fromisoformat(vetoed_entry["date"])
        prev_num = int(vetoed_entry["puzzleNumber"])

        for offset, (item, tmp_dir) in enumerate(staged):
            new_date_str = (prev_date + timedelta(days=offset)).isoformat()
            new_num = prev_num + offset
            dst_dir = self.puzzles_dir / new_date_str
            if tmp_dir.exists():
                shutil.move(str(tmp_dir), str(dst_dir))
            pjson = dst_dir / "puzzle.json"
            if pjson.exists():
                doc = json.loads(pjson.read_text(encoding="utf-8"))
                doc["id"] = f"cw-{new_date_str}"
                doc["date"] = new_date_str
                doc["puzzleNumber"] = new_num
                pjson.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
            new_later.append(
                {
                    "date": new_date_str,
                    "puzzleNumber": new_num,
                    "puzzlePath": f"puzzles/{new_date_str}/puzzle.json",
                    "status": item.get("status", "queued"),
                }
            )

        if staging_root.exists():
            shutil.rmtree(staging_root)

        queue_data["activeQueue"] = active[:match_idx] + new_later
        queue_data["vetoed"].append(
            {
                "originalDate": target_date_utc,
                "vetoedAtUtc": _utc_now_iso(),
                "reason": reason,
                "originalSentence": vetoed_sentence,
            }
        )
        self.save_queue(queue_data)
        return {
            "vetoedDate": target_date_utc,
            "shiftedCount": len(new_later),
            "remainingQueueCount": len(queue_data["activeQueue"]),
        }

    def buffer_status(self, today_utc: str | None = None) -> dict[str, Any]:
        """Report remaining buffered puzzle days relative to `today_utc`."""
        queue_data = self.load_queue()
        today = (
            date.fromisoformat(today_utc)
            if today_utc
            else datetime.now(UTC).date()
        )
        today_str = today.isoformat()
        upcoming = [
            item for item in queue_data.get("activeQueue", []) if item["date"] >= today_str
        ]
        return {
            "todayUtc": today_str,
            "queuedCount": len(upcoming),
            "targetBufferDays": self.buffer_days,
            "healthy": len(upcoming) >= self.buffer_days,
        }
