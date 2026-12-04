"""LLM reconstruction call (1 batched call covering all 6 playable rounds per trial)."""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Protocol

from crossed_wires.determinism import make_rng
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
    """Makes ONE Gemini API call per trial covering all 6 playable rounds."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "gemini-2.5-flash",
        timeout_seconds: float = 30.0,
    ) -> None:
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model
        self.timeout_seconds = timeout_seconds

    def reconstruct_all(
        self,
        word_count: int,
        category: str,
        transcripts: dict[int, DualTranscript],
        seed: int,
        trial_index: int,
        original_sentence: str | None = None,
    ) -> tuple[dict[int, str], dict[int, str]]:
        del original_sentence  # Real solver never sees the original sentence!
        if not self.api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")

        prompt = build_solver_prompt(word_count, category, transcripts)
        body = json.dumps(
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": 0.4,
                    "seed": int((seed + trial_index) % (2**31 - 1)),
                    "responseMimeType": "application/json",
                },
            }
        ).encode("utf-8")

        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent?key={self.api_key}"
        )
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Gemini solver call failed: {exc}") from exc

        raw_text = (
            data.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "{}")
        )
        parsed = json.loads(raw_text)
        w_raw = parsed.get("whisper_small", {})
        v_raw = parsed.get("vosk", {})
        whisper_out = {
            r: str(w_raw.get(str(r), transcripts[r].whisper_small))
            for r in PLAYABLE_ROUNDS_ORDER
        }
        vosk_out = {r: str(v_raw.get(str(r), transcripts[r].vosk)) for r in PLAYABLE_ROUNDS_ORDER}
        return whisper_out, vosk_out


class DeterministicMockReconstructor:
    """Offline heuristic solver simulating human+LLM recovery across rounds 10..5.

    Simulates realistic solver behavior: from a garbled transcript, recovers clearer
    rounds more reliably (especially once category unlocks at round <= 7) while leaving
    heavy round-10 garbling partially unsolved. Strictly deterministic per seed + trial.
    """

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
