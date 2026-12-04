"""Solver panel orchestration: 2 STT families averaged across 3 trials for rounds 10..5."""

from __future__ import annotations

from pathlib import Path

from crossed_wires.determinism import derive_seed
from crossed_wires.models import CandidateChain, SolverCurve
from crossed_wires.scoring.scorer import score_guess, tokenize_words
from crossed_wires.solver.reconstructor import PLAYABLE_ROUNDS_ORDER, Reconstructor
from crossed_wires.solver.transcribers import DualTranscriber


def evaluate_candidate(
    chain: CandidateChain,
    audio_dir: Path,
    transcriber: DualTranscriber,
    reconstructor: Reconstructor,
    trials: int = 3,
    seed: int | None = None,
) -> SolverCurve:
    """Compute averaged difficulty curve across Whisper small and Vosk over N trials."""
    if trials < 1:
        raise ValueError("trials must be >= 1")

    base_seed = chain.seed if seed is None else seed
    playable_set = set(PLAYABLE_ROUNDS_ORDER)
    playable_rounds = [r for r in chain.rounds if r.round_num in playable_set]
    word_count = len(tokenize_words(chain.original_sentence))

    dual_transcripts = transcriber.transcribe_rounds(
        rounds=playable_rounds,
        audio_dir=audio_dir,
        seed=derive_seed(base_seed, "solver_transcribe"),
    )

    whisper_totals = {r: 0.0 for r in PLAYABLE_ROUNDS_ORDER}
    vosk_totals = {r: 0.0 for r in PLAYABLE_ROUNDS_ORDER}

    for trial_idx in range(trials):
        trial_seed = derive_seed(base_seed, "solver_trial", trial_idx)
        w_guesses, v_guesses = reconstructor.reconstruct_all(
            word_count=word_count,
            category=chain.category,
            transcripts=dual_transcripts,
            seed=trial_seed,
            trial_index=trial_idx,
            original_sentence=chain.original_sentence,
        )
        for r in PLAYABLE_ROUNDS_ORDER:
            w_res = score_guess(chain.original_sentence, w_guesses.get(r, ""))
            v_res = score_guess(chain.original_sentence, v_guesses.get(r, ""))
            whisper_totals[r] += w_res.score
            vosk_totals[r] += v_res.score

    whisper_avg = {r: round(whisper_totals[r] / trials, 4) for r in PLAYABLE_ROUNDS_ORDER}
    vosk_avg = {r: round(vosk_totals[r] / trials, 4) for r in PLAYABLE_ROUNDS_ORDER}
    combined = {
        r: round((whisper_avg[r] + vosk_avg[r]) / 2.0, 4) for r in PLAYABLE_ROUNDS_ORDER
    }

    return SolverCurve(
        candidate_id=chain.candidate_id,
        scores_by_round=combined,
        whisper_scores=whisper_avg,
        vosk_scores=vosk_avg,
        trials=trials,
    )
