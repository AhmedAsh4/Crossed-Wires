"""Tests for Double Metaphone and canonical guess scoring against shared test vectors."""

from __future__ import annotations

import json
from pathlib import Path

from crossed_wires.scoring import double_metaphone, score_guess

VECTORS_PATH = (
    Path(__file__).resolve().parents[2] / "shared" / "test-vectors" / "scoring-vectors.json"
)


def _load_vectors() -> dict:
    return json.loads(VECTORS_PATH.read_text(encoding="utf-8"))


def test_double_metaphone_golden_vectors() -> None:
    vectors = _load_vectors()["metaphoneCases"]
    assert len(vectors) >= 25
    for case in vectors:
        word = case["word"]
        expected = tuple(case["expected"])
        assert double_metaphone(word) == expected, f"Mismatch for {word}"


def test_scoring_golden_vectors() -> None:
    vectors = _load_vectors()["scoringCases"]
    assert len(vectors) >= 20
    for case in vectors:
        res = score_guess(case["original"], case["guess"])
        exp = case["expected"]
        assert res.score == exp["score"], f"{case['name']} score"
        assert res.pct == exp["pct"], f"{case['name']} pct"
        assert res.matched_count == exp["matchedCount"], f"{case['name']} matchedCount"
        assert res.total_count == exp["totalCount"], f"{case['name']} totalCount"
        assert res.order_score == exp["orderScore"], f"{case['name']} orderScore"
        assert res.matched_indices == exp["matchedIndices"], f"{case['name']} matchedIndices"


def test_order_is_tiebreaker_only() -> None:
    orig = "Two small frogs jumped over clean water."
    in_order = score_guess(orig, "two small frogs jumped over clean water")
    reversed_order = score_guess(orig, "water clean over jumped frogs small two")

    assert in_order.score == reversed_order.score == 1.0
    assert in_order.pct == reversed_order.pct == 100
    assert in_order.order_score > reversed_order.order_score
