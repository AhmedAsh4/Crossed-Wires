"""Stage 1: Candidate sentence generation via Gemini API or deterministic offline bank."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Protocol

from crossed_wires.determinism import derive_seed, make_rng
from crossed_wires.gemini import GeminiCallFailed, GeminiClient, GeminiUnavailable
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
    """Asks Gemini for candidate sentences through the shared, leak-safe client."""

    def __init__(self, client: GeminiClient | None = None) -> None:
        self.client = client or GeminiClient()

    def generate_sentences(self, count: int, seed: int) -> list[tuple[str, str]]:
        prompt = (
            f"Generate {count} short everyday English sentences for a telephone audio game. "
            "Rules: 5 to 10 common words each, NO proper names, NO profanity, concrete visual "
            "scenes (animals, kitchen, commute, weather, garden, office, market, music, sports). "
            'Return strictly JSON array of objects: [{"sentence": "...", "category": "..."}].'
        )
        items = self.client.generate_json(prompt, temperature=0.8, seed=seed)
        if not isinstance(items, list):
            raise GeminiCallFailed("Gemini sentence reply was not a JSON array")
        result: list[tuple[str, str]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            sentence = str(item.get("sentence", "")).strip()
            category = str(item.get("category", "General")).strip() or "General"
            if sentence:
                result.append((sentence, category))
        return result


class FallbackSentenceGenerator:
    """Gemini first, then the offline bank, so a missing key or spent quota never stalls.

    The offline sentences are appended after the LLM ones, so filtering and de-duplication
    in `generate_candidates` top the list up when the LLM returns too few valid sentences.
    """

    def __init__(self, primary: LLMClient, fallback: LLMClient | None = None) -> None:
        self.primary = primary
        self.fallback = fallback or DeterministicOfflineSentenceGenerator()
        self.source = "unknown"
        self.fallback_reason = ""

    def generate_sentences(self, count: int, seed: int) -> list[tuple[str, str]]:
        try:
            primary_pairs = self.primary.generate_sentences(count, seed)
            self.source = "llm"
        except (GeminiUnavailable, GeminiCallFailed) as exc:
            primary_pairs = []
            self.source = "offline"
            self.fallback_reason = str(exc)
        return primary_pairs + self.fallback.generate_sentences(count, seed)


def normalize_sentence_key(sentence: str) -> str:
    """Case- and punctuation-free key used to spot a sentence that was already published."""
    return " ".join(re.findall(r"[a-z0-9']+", sentence.lower()))


def load_used_sentences(path: Path | None) -> frozenset[str]:
    """Read one already-published sentence per line (missing file means none)."""
    if path is None or not path.exists():
        return frozenset()
    lines = path.read_text(encoding="utf-8").splitlines()
    return frozenset(normalize_sentence_key(line) for line in lines if line.strip())


def generate_candidates(
    count: int,
    seed: int,
    common_words: frozenset[str],
    blocklist: frozenset[str],
    client: LLMClient | None = None,
    min_words: int = 5,
    max_words: int = 10,
    exclude: frozenset[str] = frozenset(),
) -> list[CandidateSeed]:
    """Generate and filter up to `count` valid candidate sentences.

    `exclude` holds `normalize_sentence_key` values of sentences already published, so a
    day never repeats an earlier day's sentence.
    """
    if count <= 0:
        return []
    generator = client or DeterministicOfflineSentenceGenerator()
    # Oversample slightly so quality filtering leaves enough valid candidates
    raw_pairs = generator.generate_sentences(max(count * 2, count + 5), seed)

    accepted: list[CandidateSeed] = []
    seen_sentences: set[str] = set()
    for sentence, category in raw_pairs:
        norm_key = normalize_sentence_key(sentence)
        if norm_key in seen_sentences or norm_key in exclude:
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
