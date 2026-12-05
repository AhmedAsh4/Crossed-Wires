"""Target curve selection and nightly 70% solve-rate curve calibration."""

from __future__ import annotations

import math

from crossed_wires.models import EvaluatedCandidate
from crossed_wires.solver.reconstructor import PLAYABLE_ROUNDS_ORDER


def normalize_target_curve(raw_curve: dict[int | str, float]) -> dict[int, float]:
    """Convert YAML target_curve keys to integer round numbers."""
    return {r: float(raw_curve.get(r, raw_curve.get(str(r), 0.5))) for r in PLAYABLE_ROUNDS_ORDER}


def curve_distance(
    scores_by_round: dict[int, float],
    target_curve: dict[int, float],
) -> float:
    """Compute RMSE across the 6 playable rounds (10 down to 5)."""
    squared = [
        (scores_by_round.get(r, 0.0) - target_curve.get(r, 0.0)) ** 2
        for r in PLAYABLE_ROUNDS_ORDER
    ]
    return round(math.sqrt(sum(squared) / len(PLAYABLE_ROUNDS_ORDER)), 6)


def select_winner(
    evaluations: list[EvaluatedCandidate],
    target_curve: dict[int, float],
) -> EvaluatedCandidate | None:
    """Select the passing candidate whose solver curve has minimal RMSE to target_curve."""
    ranked = rank_passing(evaluations, target_curve)
    return ranked[0] if ranked else None


def rank_passing(
    evaluations: list[EvaluatedCandidate],
    target_curve: dict[int, float],
) -> list[EvaluatedCandidate]:
    """Passing candidates ordered by RMSE to target_curve (best first, ties by id)."""
    passing = [ev for ev in evaluations if ev.acceptance.passed]
    scored = [
        EvaluatedCandidate(
            chain=ev.chain,
            curve=ev.curve,
            acceptance=ev.acceptance,
            curve_distance=curve_distance(ev.curve.scores_by_round, target_curve),
        )
        for ev in passing
    ]
    scored.sort(key=lambda ev: (ev.curve_distance, ev.chain.candidate_id))
    return scored


# Never relaxed, even for a fallback: sentence safety/quality and the audio size budget
HARD_CHECKS = ("sentence_quality", "audio_budget")


def rank_fallback(
    evaluations: list[EvaluatedCandidate],
    target_curve: dict[int, float],
) -> list[EvaluatedCandidate]:
    """Near-misses that pass every hard check: fewest failed difficulty checks, then RMSE."""
    near = [
        ev
        for ev in evaluations
        if not ev.acceptance.passed and all(ev.acceptance.checks.get(k) for k in HARD_CHECKS)
    ]
    scored = [
        EvaluatedCandidate(
            chain=ev.chain,
            curve=ev.curve,
            acceptance=ev.acceptance,
            curve_distance=curve_distance(ev.curve.scores_by_round, target_curve),
        )
        for ev in near
    ]

    def failed(ev: EvaluatedCandidate) -> int:
        return sum(1 for ok in ev.acceptance.checks.values() if not ok)

    scored.sort(key=lambda ev: (failed(ev), ev.curve_distance, ev.chain.candidate_id))
    return scored


def calibrate_target_curve(
    current_curve: dict[int, float],
    yesterday_solve_rate: float | None,
    plays_count: int,
    target_solve_rate: float = 0.70,
    min_plays: int = 20,
    step_rate: float = 0.05,
) -> dict[int, float]:
    """Nudge target difficulty curve toward the 70% target solve rate.

    If yesterday's real solve rate was TOO HIGH (> 0.70), puzzles were too easy,
    so the target difficulty curve shifts DOWN (harder audio/lower bot scores).
    If yesterday's solve rate was TOO LOW (< 0.70), the target curve shifts UP.
    """
    normalized = normalize_target_curve(dict(current_curve))
    if yesterday_solve_rate is None or plays_count < min_plays:
        return normalized

    error = yesterday_solve_rate - target_solve_rate
    # Clamp single-night adjustment step to avoid oscillation
    delta = max(-step_rate, min(step_rate, -error * 0.25))

    bounds = {
        10: (0.20, 0.50),
        9: (0.30, 0.65),
        8: (0.45, 0.78),
        7: (0.60, 0.88),
        6: (0.80, 0.96),
        5: (0.85, 0.99),
    }

    updated: dict[int, float] = {}
    for r in PLAYABLE_ROUNDS_ORDER:
        lo, hi = bounds[r]
        val = max(lo, min(hi, normalized[r] + delta))
        updated[r] = round(val, 4)

    # Keep curve non-decreasing from round 10 -> 5
    prev = updated[10]
    for r in PLAYABLE_ROUNDS_ORDER[1:]:
        if updated[r] < prev:
            updated[r] = prev
        prev = updated[r]
    return updated
