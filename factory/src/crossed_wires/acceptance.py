"""Acceptance rules enforcement for candidate garbled puzzles."""

from __future__ import annotations

from typing import Any

from crossed_wires.models import AcceptanceReport, CandidateChain, SolverCurve
from crossed_wires.safety.filters import check_sentence_quality
from crossed_wires.scoring.scorer import tokenize_words


def same_words(left: str, right: str) -> bool:
    """True when two texts hold the same normalized words (case and punctuation ignored)."""
    left_norm = [s.normalized for s in tokenize_words(left)]
    right_norm = [s.normalized for s in tokenize_words(right)]
    return left_norm == right_norm


def evaluate_acceptance(
    chain: CandidateChain,
    curve: SolverCurve,
    rules: dict[str, Any],
    common_words: frozenset[str],
    blocklist: frozenset[str],
) -> AcceptanceReport:
    """Validate all 6 spec acceptance rules against a candidate chain and solver curve."""
    round10_min = float(rules.get("round10_min", 0.20))
    round10_max = float(rules.get("round10_max", 0.50))
    round6_min = float(rules.get("round6_min", 0.80))
    max_round_jump = float(rules.get("max_round_jump", 0.40))
    min_words = int(rules.get("min_words", 5))
    max_words = int(rules.get("max_words", 10))
    max_bytes = int(rules.get("max_playable_audio_bytes", 307200))
    require_change = bool(rules.get("require_round_change", True))
    change_rounds = {int(r) for r in rules.get("round_change_rounds", range(1, 11))}

    reasons: list[str] = []

    # 1. Not too easy (and not impossible): Round 10 score between 20% and 50%
    r10 = curve.scores_by_round.get(10, 0.0)
    not_too_easy = round10_min <= r10 <= round10_max
    if not not_too_easy:
        reasons.append(
            f"round 10 score {r10:.2f} outside [{round10_min:.2f}, {round10_max:.2f}]"
        )

    # 2. Solvable: Bot score >= 80% by round 6 (or round 5 already >= 80% if monotonic)
    r6 = curve.scores_by_round.get(6, 0.0)
    solvable = r6 >= round6_min
    if not solvable:
        reasons.append(f"round 6 score {r6:.2f} below {round6_min:.2f}")

    # 3. Gradual: No round adds more than 40 pts (0.40) over the previous playable round (10 -> 5)
    gradual = True
    ordered_playable = [10, 9, 8, 7, 6, 5]
    for prev_r, next_r in zip(ordered_playable, ordered_playable[1:], strict=False):
        delta = curve.scores_by_round.get(next_r, 0.0) - curve.scores_by_round.get(prev_r, 0.0)
        if delta > max_round_jump + 1e-6:
            gradual = False
            reasons.append(
                f"jump from round {prev_r} to {next_r} is {delta:.2f} > {max_round_jump:.2f}"
            )

    # 4. Always changing: each listed round changes at least one word vs its input text.
    # Rounds 5..9 are the ones a player hears change: round N's transcript is what round N+1's
    # audio says, and playable audio runs 5..10, so a still round 1..4 is never heard.
    always_changing = True
    if require_change:
        prev_text = chain.original_sentence
        for item in sorted(chain.rounds, key=lambda r: r.round_num):
            if item.round_num in change_rounds and same_words(prev_text, item.transcript):
                always_changing = False
                reasons.append(f"round {item.round_num} transcript unchanged from input")
            prev_text = item.transcript

    # 5. Sentence quality + zero offensive words after garbling
    qual = check_sentence_quality(
        chain.original_sentence,
        common_words=common_words,
        blocklist=blocklist,
        min_words=min_words,
        max_words=max_words,
    )
    sentence_quality = qual.passed and chain.safety_passed
    if not qual.passed:
        reasons.extend(qual.reasons)
    if not chain.safety_passed:
        reasons.extend(chain.safety_failures)

    # 6. Audio weight budget: playable rounds (5-10) combined <= 300 KB
    audio_budget = 0 < chain.playable_audio_total_bytes <= max_bytes
    if not audio_budget:
        reasons.append(
            f"playable audio bytes {chain.playable_audio_total_bytes} outside (0, {max_bytes}]"
        )

    checks = {
        "not_too_easy": not_too_easy,
        "solvable": solvable,
        "gradual": gradual,
        "always_changing": always_changing,
        "sentence_quality": sentence_quality,
        "audio_budget": audio_budget,
    }
    return AcceptanceReport(
        passed=all(checks.values()),
        checks=checks,
        reasons=reasons,
    )
