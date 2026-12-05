"""Tests for solver bot averaging, acceptance rules, selection, and calibration."""

from __future__ import annotations

from dataclasses import replace

from crossed_wires.acceptance import evaluate_acceptance
from crossed_wires.config import load_acceptance_config, load_blocklist, load_common_words
from crossed_wires.models import (
    CandidateChain,
    DegradationSettings,
    EvaluatedCandidate,
    RoundResult,
    SolverCurve,
)
from crossed_wires.selection import (
    calibrate_target_curve,
    curve_distance,
    normalize_target_curve,
    select_winner,
)
from crossed_wires.solver import (
    DeterministicMockDualTranscriber,
    DeterministicMockReconstructor,
    build_solver_prompt,
    evaluate_candidate,
)
from crossed_wires.solver.transcribers import DualTranscript


def _make_chain(
    candidate_id: str = "cand-00",
    sentence: str = "My cat stole the neighbour's sandwich.",
    playable_bytes: int = 24000,
    safety_passed: bool = True,
    repeat_round: int | None = None,
) -> CandidateChain:
    deg = DegradationSettings(-20.0, 300, 3400, 8000, 12.0, 1.0, 0.0)
    transcripts = [
        "My cat stole the neighbor's sandwich.",
        "My cat stole a neighbor's sandwich.",
        "My kat stole a neighbor's sandwich.",
        "My kat stall a neighbor's sandwich.",
        "My kat stall a neighbors sand wedge.",
        "My hat stall a neighbors sand wedge.",
        "My hat stall a label sand wedge.",
        "My hat rolled a label sand wedge.",
        "My hat rolled the label sandwich.",
        "By hat rolled the label sand which.",
    ]
    if repeat_round is not None:
        transcripts[repeat_round - 1] = transcripts[repeat_round - 2]
    rounds = [
        RoundResult(
            round_num=i + 1,
            audio_file=f"round-{i + 1:02d}.opus",
            audio_bytes=4000,
            transcript=transcripts[i],
            tts_voice=f"voice-{i + 1}",
            stt_model="tiny" if i >= 5 else "base",
            degradation=deg,
        )
        for i in range(10)
    ]
    return CandidateChain(
        candidate_id=candidate_id,
        original_sentence=sentence,
        category="Animals",
        seed=12345,
        config_hash="abc1234567890def",
        config_version="1.0.0",
        tts_engine_version="test",
        stt_engine_version="test",
        degrade_engine_version="test",
        clean_audio_file="clean.opus",
        clean_audio_bytes=5000,
        playable_audio_total_bytes=playable_bytes,
        rounds=rounds,
        safety_passed=safety_passed,
        safety_failures=[] if safety_passed else ["blocked word found"],
    )


def test_solver_prompt_hides_category_until_after_guess_3() -> None:
    transcripts = {
        r: DualTranscript(r, f"w-{r}", f"v-{r}") for r in [10, 9, 8, 7, 6, 5]
    }
    prompt = build_solver_prompt(word_count=6, category="Animals", transcripts=transcripts)
    # Rounds 10, 9, 8 must have categoryHint: null; rounds 7, 6, 5 get "Animals"
    assert prompt.count('"categoryHint": null') == 3
    assert prompt.count('"categoryHint": "Animals"') == 3


def test_solver_panel_averages_two_families_across_trials(tmp_path) -> None:
    chain = _make_chain()
    curve = evaluate_candidate(
        chain=chain,
        audio_dir=tmp_path,
        transcriber=DeterministicMockDualTranscriber(),
        reconstructor=DeterministicMockReconstructor(),
        trials=3,
        seed=99,
    )
    assert curve.trials == 3
    for r in [10, 9, 8, 7, 6, 5]:
        expected_avg = round((curve.whisper_scores[r] + curve.vosk_scores[r]) / 2.0, 4)
        assert abs(curve.scores_by_round[r] - expected_avg) <= 1e-4


def test_acceptance_rules_enforce_every_constraint() -> None:
    rules = load_acceptance_config()
    common = load_common_words()
    block = load_blocklist()
    chain = _make_chain()

    good_curve = SolverCurve(
        candidate_id="cand-00",
        scores_by_round={10: 0.35, 9: 0.45, 8: 0.60, 7: 0.72, 6: 0.85, 5: 0.95},
        whisper_scores={},
        vosk_scores={},
        trials=3,
    )
    assert evaluate_acceptance(chain, good_curve, rules, common, block).passed

    # 1. Not too easy / too hard at round 10
    too_easy = replace(good_curve, scores_by_round={**good_curve.scores_by_round, 10: 0.70})
    rep_easy = evaluate_acceptance(chain, too_easy, rules, common, block)
    assert not rep_easy.passed and not rep_easy.checks["not_too_easy"]

    too_hard = replace(good_curve, scores_by_round={**good_curve.scores_by_round, 10: 0.10})
    rep_hard = evaluate_acceptance(chain, too_hard, rules, common, block)
    assert not rep_hard.passed and not rep_hard.checks["not_too_easy"]

    # 2. Unsolvable by round 6 (< 0.80)
    unsolvable = replace(good_curve, scores_by_round={**good_curve.scores_by_round, 6: 0.75})
    rep_unsolv = evaluate_acceptance(chain, unsolvable, rules, common, block)
    assert not rep_unsolv.passed and not rep_unsolv.checks["solvable"]

    # 3. Non-gradual (> 40 pt jump)
    sudden = replace(
        good_curve,
        scores_by_round={10: 0.25, 9: 0.85, 8: 0.85, 7: 0.85, 6: 0.90, 5: 0.95},
    )
    rep_sudden = evaluate_acceptance(chain, sudden, rules, common, block)
    assert not rep_sudden.passed and not rep_sudden.checks["gradual"]

    # 4. Always changing: a still round the player hears (6) fails; one before playable audio passes
    unchanged_chain = _make_chain(repeat_round=6)
    rep_unchanged = evaluate_acceptance(unchanged_chain, good_curve, rules, common, block)
    assert not rep_unchanged.passed and not rep_unchanged.checks["always_changing"]
    unheard_chain = _make_chain(repeat_round=3)
    assert evaluate_acceptance(unheard_chain, good_curve, rules, common, block).passed

    # 5. Audio budget exceeded (> 300 KB)
    bloated_chain = _make_chain(playable_bytes=350000)
    rep_bloated = evaluate_acceptance(bloated_chain, good_curve, rules, common, block)
    assert not rep_bloated.passed and not rep_bloated.checks["audio_budget"]

    # 6. Safety blocklist fail
    unsafe_chain = _make_chain(safety_passed=False)
    rep_unsafe = evaluate_acceptance(unsafe_chain, good_curve, rules, common, block)
    assert not rep_unsafe.passed and not rep_unsafe.checks["sentence_quality"]


def test_selection_and_calibration() -> None:
    rules = load_acceptance_config()
    common = load_common_words()
    block = load_blocklist()
    target = normalize_target_curve(rules["target_curve"])

    ch_fail = _make_chain("cand-fail")
    cv_fail = SolverCurve("cand-fail", dict(target), {}, {}, 3)
    rep_fail = evaluate_acceptance(
        _make_chain("cand-fail", playable_bytes=400000), cv_fail, rules, common, block
    )

    ch_far = _make_chain("cand-far")
    cv_far = SolverCurve(
        "cand-far", {10: 0.20, 9: 0.30, 8: 0.45, 7: 0.60, 6: 0.80, 5: 0.90}, {}, {}, 3
    )
    rep_far = evaluate_acceptance(ch_far, cv_far, rules, common, block)

    ch_close = _make_chain("cand-close")
    cv_close = SolverCurve(
        "cand-close", {10: 0.33, 9: 0.45, 8: 0.59, 7: 0.72, 6: 0.85, 5: 0.94}, {}, {}, 3
    )
    rep_close = evaluate_acceptance(ch_close, cv_close, rules, common, block)

    winner = select_winner(
        [
            EvaluatedCandidate(ch_fail, cv_fail, rep_fail, 0.0),
            EvaluatedCandidate(
                ch_far, cv_far, rep_far, curve_distance(cv_far.scores_by_round, target)
            ),
            EvaluatedCandidate(
                ch_close,
                cv_close,
                rep_close,
                curve_distance(cv_close.scores_by_round, target),
            ),
        ],
        target,
    )
    assert winner is not None
    assert winner.chain.candidate_id == "cand-close"

    # Calibration: below min_plays does not change curve
    unchanged = calibrate_target_curve(target, yesterday_solve_rate=0.90, plays_count=5)
    assert unchanged == target

    # Too easy yesterday (0.90 > 0.70) nudges curve DOWN (harder)
    harder = calibrate_target_curve(target, yesterday_solve_rate=0.90, plays_count=100)
    assert harder[10] < target[10]

    # Too hard yesterday (0.40 < 0.70) nudges curve UP (easier)
    easier = calibrate_target_curve(target, yesterday_solve_rate=0.40, plays_count=100)
    assert easier[10] > target[10]


def test_fallback_ranks_near_misses_and_never_bypasses_hard_checks() -> None:
    from crossed_wires.models import AcceptanceReport, EvaluatedCandidate
    from crossed_wires.selection import rank_fallback

    target = {10: 0.32, 9: 0.44, 8: 0.58, 7: 0.72, 6: 0.85, 5: 0.94}

    def cand(cid: str, failed: tuple[str, ...], r6: float) -> EvaluatedCandidate:
        names = ("not_too_easy", "solvable", "gradual", "always_changing",
                 "sentence_quality", "audio_budget")
        checks = {n: n not in failed for n in names}
        curve = SolverCurve(cid, {**target, 6: r6}, {}, {}, 1)
        report = AcceptanceReport(passed=not failed, checks=checks, reasons=[])
        return EvaluatedCandidate(_make_chain(candidate_id=cid), curve, report, 0.0)

    evals = [
        cand("two-misses", ("solvable", "gradual"), 0.70),
        cand("one-far", ("solvable",), 0.40),
        cand("one-near", ("solvable",), 0.78),
        cand("unsafe", ("sentence_quality",), 0.85),
        cand("too-big", ("audio_budget",), 0.85),
        cand("passes", (), 0.85),
    ]
    ranked = [ev.chain.candidate_id for ev in rank_fallback(evals, target)]
    assert ranked == ["one-near", "one-far", "two-misses"]
