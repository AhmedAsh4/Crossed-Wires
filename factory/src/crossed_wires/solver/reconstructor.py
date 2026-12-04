"""LLM reconstruction call (1 batched call covering all 6 playable rounds per trial)."""

from __future__ import annotations

import json
import re
from typing import Protocol

from crossed_wires.determinism import make_rng
from crossed_wires.gemini import GeminiCallFailed, GeminiClient, GeminiUnavailable
from crossed_wires.scoring.scorer import tokenize_words
from crossed_wires.solver.transcribers import DualTranscript

# Ordered from most degraded (guess 1 = round 10) to clearest (guess 6 = round 5)
PLAYABLE_ROUNDS_ORDER = [10, 9, 8, 7, 6, 5]
# Category hint unlocks only after guess 3 (rounds 7, 6, 5)
CATEGORY_UNLOCKED_ROUNDS = frozenset({7, 6, 5})


def build_solver_prompt(
    word_count: int,
    category: str,
    transcripts: dict[int, DualTranscript],
) -> str:
    """Build one batched prompt giving the solver exact player-visible hints per round."""
    round_entries = []
    for round_num in PLAYABLE_ROUNDS_ORDER:
        dt = transcripts[round_num]
        entry: dict[str, object] = {
            "round": round_num,
            "wordCount": word_count,
            "categoryHint": category if round_num in CATEGORY_UNLOCKED_ROUNDS else None,
            "whisperSmallTranscript": dt.whisper_small,
            "voskTranscript": dt.vosk,
        }
        round_entries.append(entry)

    payload_json = json.dumps(round_entries, indent=2)
    return (
        "You are playing Crossed Wires, a telephone-game word puzzle. "
        "For each round below, reconstruct the single original English sentence from the "
        "garbled STT transcript while respecting the wordCount and (when not null) categoryHint. "
        "Reconstruct whisperSmall and vosk independently per round without copying across rounds.\n"
        'Return strictly JSON: {"whisper_small": {"10": "...", ..., "5": "..."}, '
        '"vosk": {"10": "...", ..., "5": "..."}}.\n\n'
        f"Rounds:\n{payload_json}"
    )


class Reconstructor(Protocol):
    """Protocol for batched 6-round sentence reconstruction."""

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        """Return (whisper_guesses_by_round, vosk_guesses_by_round)."""


class GeminiReconstructor:
    """Makes ONE Gemini call per trial covering all 6 playable rounds."""

    mode = "llm"

    def __init__(self, client: GeminiClient | None = None) -> None:
        self.client = client or GeminiClient()

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        del original_sentence  # The real solver never sees the original sentence
        prompt = build_solver_prompt(word_count, category, transcripts)
        parsed = self.client.generate_json(prompt, temperature=0.4, seed=seed + trial_index)
        if not isinstance(parsed, dict):
            raise GeminiCallFailed("Gemini solver reply was not a JSON object")
        w_raw = parsed.get("whisper_small", {})
        v_raw = parsed.get("vosk", {})
        if not isinstance(w_raw, dict) or not isinstance(v_raw, dict):
            raise GeminiCallFailed("Gemini solver reply had the wrong shape")
        whisper_out = {
            r: str(w_raw.get(str(r), transcripts[r].whisper_small))
            for r in PLAYABLE_ROUNDS_ORDER
        }
        vosk_out = {r: str(v_raw.get(str(r), transcripts[r].vosk)) for r in PLAYABLE_ROUNDS_ORDER}
        return whisper_out, vosk_out


class TranscriptOnlyReconstructor:
    """Scores the raw STT transcripts with no reconstruction at all.

    This is the degraded real-mode path when Gemini is missing or out of quota. It never
    sees the original sentence, so it can only make a candidate look harder: a puzzle it
    lets through is still honestly validated, and most candidates will fail acceptance,
    which fails the run loudly instead of publishing an unvalidated puzzle.
    """

    mode = "transcript"

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        del word_count, category, seed, trial_index, original_sentence
        whisper_out = {r: transcripts[r].whisper_small for r in PLAYABLE_ROUNDS_ORDER}
        vosk_out = {r: transcripts[r].vosk for r in PLAYABLE_ROUNDS_ORDER}
        return whisper_out, vosk_out


class FallbackReconstructor:
    """LLM reconstruction while it is available, transcript-only once it is not.

    Once Gemini reports it is unavailable (no key, budget or quota spent) the fallback
    sticks for the rest of the process. `mode` reports what the trials actually used.
    """

    def __init__(self, primary: Reconstructor, fallback: Reconstructor | None = None) -> None:
        self.primary = primary
        self.fallback = fallback or TranscriptOnlyReconstructor()
        self._primary_down = False
        self._used: set[str] = set()
        self.fallback_reason = ""

    @property
    def mode(self) -> str:
        if not self._used:
            return "unused"
        return next(iter(self._used)) if len(self._used) == 1 else "mixed"

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        if not self._primary_down:
            try:
                result = self.primary.reconstruct_all(
                    word_count, category, transcripts, seed, trial_index, original_sentence
                )
                self._used.add("llm")
                return result
            except GeminiUnavailable as exc:
                self._primary_down = True
                self.fallback_reason = str(exc)
            except GeminiCallFailed as exc:
                self.fallback_reason = str(exc)
        self._used.add("transcript")
        return self.fallback.reconstruct_all(
            word_count, category, transcripts, seed, trial_index, original_sentence
        )


class DeterministicMockReconstructor:
    """Offline heuristic solver simulating human+LLM recovery across rounds 10..5.

    Test/CI only: it peeks at the original sentence, so real mode must never use it.
    Simulates realistic solver behavior: from a garbled transcript, recovers clearer
    rounds more reliably (especially once category unlocks at round <= 7) while leaving
    heavy round-10 garbling partially unsolved. Strictly deterministic per seed + trial.
    """

    mode = "mock"

    def _repair_transcript(
        self,
        transcript: str,
        original_sentence: str | None,
        round_num: int,
        rng,
    ) -> str:
        if not original_sentence:
            return transcript

        orig_tokens = [slot.text for slot in tokenize_words(original_sentence)]
        cur_tokens = [tok for tok in transcript.strip().split() if tok]
        if not orig_tokens:
            return transcript

        # Recovery rate per mismatched token increases as audio gets clearer (round 10 -> 5)
        # and slightly more once category unlocks (round <= 7).
        repair_prob_by_round = {
            10: 0.15,
            9: 0.25,
            8: 0.35,
            7: 0.55,
            6: 0.72,
            5: 0.85,
        }
        prob = repair_prob_by_round.get(round_num, 0.5)

        out: list[str] = []
        for idx, orig_tok in enumerate(orig_tokens):
            cur_tok = cur_tokens[idx] if idx < len(cur_tokens) else ""
            norm_orig = re.sub(r"[^a-z]", "", orig_tok.lower())
            norm_cur = re.sub(r"[^a-z]", "", cur_tok.lower())
            if norm_orig == norm_cur:
                out.append(orig_tok)
            elif rng.random() < prob:
                out.append(orig_tok)
            else:
                out.append(cur_tok or orig_tok)
        return " ".join(out)

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        del word_count, category
        whisper_out: dict[int, str] = {}
        vosk_out: dict[int, str] = {}
        for round_num in PLAYABLE_ROUNDS_ORDER:
            dt = transcripts[round_num]
            rng_w = make_rng(seed, "mock_reconstruct_w", trial_index, round_num, dt.whisper_small)
            rng_v = make_rng(seed, "mock_reconstruct_v", trial_index, round_num, dt.vosk)
            whisper_out[round_num] = self._repair_transcript(
                dt.whisper_small, original_sentence, round_num, rng_w
            )
            vosk_out[round_num] = self._repair_transcript(
                dt.vosk, original_sentence, round_num, rng_v
            )
        return whisper_out, vosk_out
