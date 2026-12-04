"""Stage 1: Candidate sentence generation via Gemini API or deterministic offline bank."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Protocol

from crossed_wires.determinism import derive_seed, make_rng
from crossed_wires.models import CandidateSeed
from crossed_wires.safety.filters import check_sentence_quality

# Curated offline bank: 5-10 common words, zero proper names, funny on phone lines.
_OFFLINE_SENTENCES: list[tuple[str, str]] = [
    ("My cat stole the neighbour's sandwich.", "Animals"),
    ("Two yellow ducks followed my red umbrella.", "Animals"),
    ("A sleepy dog hid under the kitchen table.", "Animals"),
    ("The noisy parrot learned our morning alarm.", "Animals"),
    ("Our friendly goat ate three garden tulips.", "Animals"),
    ("She spilled cold milk over warm pancakes.", "Kitchen"),
    ("Fresh lemon soup boiled inside the copper pot.", "Kitchen"),
    ("He dropped buttered toast behind the heavy stove.", "Kitchen"),
    ("The baker forgot sugar in today's apple pie.", "Kitchen"),
    ("Two wooden spoons vanished from the top drawer.", "Kitchen"),
    ("Four yellow buses stopped near the foggy bridge.", "Commute"),
    ("A small train waited behind two slow trucks.", "Commute"),
    ("My bicycle bell rang down the quiet alley.", "Commute"),
    ("Rain soaked every seat on the open ferry.", "Commute"),
    ("The green taxi turned left before the tunnel.", "Commute"),
    ("Sudden thunder rattled every window before noon.", "Weather"),
    ("Warm autumn wind blew dry leaves across town.", "Weather"),
    ("Heavy gray fog covered the harbor until lunch.", "Weather"),
    ("Bright morning frost painted the wooden fence white.", "Weather"),
    ("Soft snow fell quietly onto empty park benches.", "Weather"),
    ("Six tall sunflowers leaned toward the garden gate.", "Garden"),
    ("A tiny frog slept inside my empty boot.", "Garden"),
    ("Fresh green beans climbed up the wooden ladder.", "Garden"),
    ("Someone buried silver spoons beneath the apple tree.", "Garden"),
    ("Blue paper kites tangled above the tall oak.", "Garden"),
    ("The printer jammed right before our team meeting.", "Office"),
    ("Purple ink stained every envelope on my desk.", "Office"),
    ("Someone left cold coffee beside the broken clock.", "Office"),
    ("Three sticky notes covered the silent alarm button.", "Office"),
    ("A loose folder slid under the locked cabinet.", "Office"),
    ("Fresh sweet peaches rolled across the market floor.", "Market"),
    ("Two striped baskets held warm crusty loaves.", "Market"),
    ("The fish seller shouted prices over loud drums.", "Market"),
    ("Red cherries tumbled out of my paper bag.", "Market"),
    ("Cold waves splashed over our bright beach towels.", "Beach"),
    ("A clever crab carried off one blue sandal.", "Beach"),
    ("The trumpet player dropped sheet music into mud.", "Music"),
    ("Four brass bells chimed loudly after midnight.", "Music"),
    ("The goalkeeper caught a muddy soccer ball.", "Sports"),
    ("Two tired runners shared cold orange slices.", "Sports"),
]


class LLMClient(Protocol):
    """Protocol for sentence generators."""

    def generate_sentences(self, count: int, seed: int) -> list[tuple[str, str]]:
        """Return a list of (sentence, category) pairs."""


class DeterministicOfflineSentenceGenerator:
    """Seeded deterministic sentence bank for local/offline/CI runs."""

    def generate_sentences(self, count: int, seed: int) -> list[tuple[str, str]]:
        rng = make_rng(seed, "offline_sentences")
        pool = list(_OFFLINE_SENTENCES)
        rng.shuffle(pool)
        if count <= len(pool):
            return pool[:count]
        expanded: list[tuple[str, str]] = []
        while len(expanded) < count:
            expanded.extend(pool)
        return expanded[:count]


class GeminiLLMClient:
    """Calls Gemini generateContent REST API using GEMINI_API_KEY."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "gemini-2.5-flash",
        timeout_seconds: float = 30.0,
    ) -> None:
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model
        self.timeout_seconds = timeout_seconds

    def generate_sentences(self, count: int, seed: int) -> list[tuple[str, str]]:
        if not self.api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")

        prompt = (
            f"Generate {count} short everyday English sentences for a telephone audio game. "
            "Rules: 5 to 10 common words each, NO proper names, NO profanity, concrete visual "
            "scenes (animals, kitchen, commute, weather, garden, office, market, music, sports). "
            'Return strictly JSON array of objects: [{"sentence": "...", "category": "..."}].'
        )
        body = json.dumps(
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": 0.8,
                    "seed": int(seed % (2**31 - 1)),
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
            raise RuntimeError(f"Gemini sentence generation failed: {exc}") from exc

        text = (
            data.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "[]")
        )
        items = json.loads(text)
        result: list[tuple[str, str]] = []
        for item in items:
            sentence = str(item.get("sentence", "")).strip()
            category = str(item.get("category", "General")).strip() or "General"
            if sentence:
                result.append((sentence, category))
        return result


def generate_candidates(
    count: int,
    seed: int,
    common_words: frozenset[str],
    blocklist: frozenset[str],
    client: LLMClient | None = None,
    min_words: int = 5,
    max_words: int = 10,
) -> list[CandidateSeed]:
    """Generate and filter up to `count` valid candidate sentences."""
    if count <= 0:
        return []
    generator = client or DeterministicOfflineSentenceGenerator()
    # Oversample slightly so quality filtering leaves enough valid candidates
    raw_pairs = generator.generate_sentences(max(count * 2, count + 5), seed)

    accepted: list[CandidateSeed] = []
    seen_sentences: set[str] = set()
    for sentence, category in raw_pairs:
        norm_key = sentence.strip().lower()
        if norm_key in seen_sentences:
            continue
        report = check_sentence_quality(
            sentence,
            common_words=common_words,
            blocklist=blocklist,
            min_words=min_words,
            max_words=max_words,
        )
        if not report.passed:
            continue
        seen_sentences.add(norm_key)
        idx = len(accepted)
        accepted.append(
            CandidateSeed(
                candidate_id=f"cand-{idx:02d}",
                sentence=sentence.strip(),
                category=category.strip() or "General",
                seed=derive_seed(seed, "candidate", idx),
            )
        )
        if len(accepted) >= count:
            break

    return accepted
