"""Content safety, common-word, and proper-name sentence filters."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from crossed_wires.scoring.scorer import ARTICLES, canonical_lemma, normalize_token, tokenize_words

# Common given names / places / brands that might sneak through if capitalized or lowercased
KNOWN_PROPER_NAMES = frozenset(
    {
        "alice",
        "charlie",
        "david",
        "emma",
        "george",
        "harry",
        "james",
        "john",
        "karen",
        "linda",
        "mary",
        "michael",
        "olivia",
        "peter",
        "sarah",
        "thomas",
        "london",
        "paris",
        "tokyo",
        "berlin",
        "cairo",
        "dubai",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "january",
        "february",
        "april",
        "september",
        "october",
        "november",
        "december",
        "google",
        "amazon",
    }
)


@dataclass(frozen=True)
class QualityReport:
    """Result of validating a candidate sentence."""

    passed: bool
    word_count: int
    reasons: list[str]
    rare_words: list[str]
    proper_names: list[str]
    blocked_words: list[str]


def load_word_list(path: Path) -> frozenset[str]:
    """Load newline-delimited normalized words ignoring blank lines and # comments."""
    words: set[str] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        norm = normalize_token(stripped)
        if norm:
            words.add(norm)
    return frozenset(words)


def contains_blocked_word(text: str, blocklist: frozenset[str]) -> list[str]:
    """Return sorted list of normalized whole-word blocklist hits in text."""
    hits: set[str] = set()
    for slot in tokenize_words(text):
        if slot.normalized in blocklist:
            hits.add(slot.normalized)
    return sorted(hits)


def _detect_proper_names(sentence: str) -> list[str]:
    raw_tokens = [tok for tok in re.split(r"[\s\-]+", sentence.strip()) if tok]
    flagged: list[str] = []
    for idx, raw in enumerate(raw_tokens):
        clean_alpha = re.sub(r"[^A-Za-z']", "", raw)
        if not clean_alpha:
            continue
        norm = normalize_token(clean_alpha)
        if norm in KNOWN_PROPER_NAMES:
            flagged.append(raw)
            continue
        # Mid-sentence capitalization (except standalone 'I' and contractions like I'm)
        if idx > 0 and clean_alpha[0].isupper() and not norm.startswith("i"):
            flagged.append(raw)
    return flagged


def check_sentence_quality(
    sentence: str,
    common_words: frozenset[str],
    blocklist: frozenset[str],
    min_words: int = 5,
    max_words: int = 10,
) -> QualityReport:
    """Validate sentence word count, common words, proper names, and safety blocklist."""
    slots = tokenize_words(sentence)
    word_count = len(slots)
    reasons: list[str] = []

    if word_count < min_words or word_count > max_words:
        reasons.append(f"word count {word_count} outside [{min_words}, {max_words}]")

    blocked = contains_blocked_word(sentence, blocklist)
    if blocked:
        reasons.append(f"blocked words found: {', '.join(blocked)}")

    proper_names = _detect_proper_names(sentence)
    if proper_names:
        reasons.append(f"proper names found: {', '.join(proper_names)}")

    rare_words: list[str] = []
    for slot in slots:
        norm = slot.normalized
        if norm in ARTICLES or norm in common_words:
            continue
        lemma = canonical_lemma(norm)
        if lemma in common_words:
            continue
        # Possessive forms like neighbour's -> neighbor
        if norm.endswith("s") and canonical_lemma(norm[:-1]) in common_words:
            continue
        rare_words.append(slot.text)

    if rare_words:
        reasons.append(f"non-common words found: {', '.join(rare_words)}")

    return QualityReport(
        passed=not reasons,
        word_count=word_count,
        reasons=reasons,
        rare_words=rare_words,
        proper_names=proper_names,
        blocked_words=blocked,
    )
