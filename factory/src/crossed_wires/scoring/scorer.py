"""Canonical guess scoring engine for Crossed Wires.

Mirrored 1-to-1 by `game-core/src/scoring/scorer.ts`.
"""

from __future__ import annotations

import re

from crossed_wires.models import MatchDetail, MatchKind, ScoreResult, WordSlot
from crossed_wires.scoring.metaphone import double_metaphone

ARTICLES = frozenset({"a", "an", "the"})

# Deterministic UK <-> US spelling normalization (map to canonical US base)
UK_US_MAP: dict[str, str] = {
    "neighbour": "neighbor",
    "neighbours": "neighbors",
    "colour": "color",
    "colours": "colors",
    "flavour": "flavor",
    "flavours": "flavors",
    "favour": "favor",
    "favours": "favors",
    "favourite": "favorite",
    "favourites": "favorites",
    "harbour": "harbor",
    "harbours": "harbors",
    "humour": "humor",
    "labour": "labor",
    "odour": "odor",
    "rumour": "rumor",
    "honour": "honor",
    "honours": "honors",
    "centre": "center",
    "centres": "centers",
    "theatre": "theater",
    "theatres": "theaters",
    "metre": "meter",
    "metres": "meters",
    "litre": "liter",
    "litres": "liters",
    "fibre": "fiber",
    "grey": "gray",
    "tyre": "tire",
    "tyres": "tires",
    "plough": "plow",
    "cheque": "check",
    "doughnut": "donut",
    "doughnuts": "donuts",
    "pyjamas": "pajamas",
    "catalogue": "catalog",
    "dialogue": "dialog",
    "travelling": "traveling",
    "travelled": "traveled",
    "cancelled": "canceled",
    "cancelling": "canceling",
    "labelled": "labeled",
    "labelling": "labeling",
    "practise": "practice",
    "defence": "defense",
    "offence": "offense",
    "licence": "license",
    "aeroplane": "airplane",
    "biscuit": "biscuit",
    "mum": "mom",
}

# Common irregular nouns and verbs mapped to a canonical root lemma
IRREGULAR_LEMMAS: dict[str, str] = {
    # Plurals
    "children": "child",
    "men": "man",
    "women": "woman",
    "mice": "mouse",
    "geese": "goose",
    "teeth": "tooth",
    "feet": "foot",
    "people": "person",
    "leaves": "leaf",
    "knives": "knife",
    "wolves": "wolf",
    "loaves": "loaf",
    "shelves": "shelf",
    "halves": "half",
    "calves": "calf",
    "thieves": "thief",
    "wives": "wife",
    "lives": "life",
    "buses": "bus",
    "potatoes": "potato",
    "tomatoes": "tomato",
    "heroes": "hero",
    "echoes": "echo",
    # Verbs
    "ate": "eat",
    "eaten": "eat",
    "eating": "eat",
    "began": "begin",
    "begun": "begin",
    "beginning": "begin",
    "bit": "bite",
    "bitten": "bite",
    "blew": "blow",
    "blown": "blow",
    "broke": "break",
    "broken": "break",
    "brought": "bring",
    "built": "build",
    "bought": "buy",
    "caught": "catch",
    "chose": "choose",
    "chosen": "choose",
    "came": "come",
    "cut": "cut",
    "cutting": "cut",
    "did": "do",
    "done": "do",
    "doing": "do",
    "does": "do",
    "drew": "draw",
    "drawn": "draw",
    "drank": "drink",
    "drunk": "drink",
    "drove": "drive",
    "driven": "drive",
    "fell": "fall",
    "fallen": "fall",
    "fed": "feed",
    "felt": "feel",
    "fought": "fight",
    "found": "find",
    "flew": "fly",
    "flown": "fly",
    "forgot": "forget",
    "forgotten": "forget",
    "froze": "freeze",
    "frozen": "freeze",
    "gave": "give",
    "given": "give",
    "went": "go",
    "gone": "go",
    "going": "go",
    "goes": "go",
    "grew": "grow",
    "grown": "grow",
    "had": "have",
    "has": "have",
    "having": "have",
    "heard": "hear",
    "hid": "hide",
    "hidden": "hide",
    "held": "hold",
    "kept": "keep",
    "knew": "know",
    "known": "know",
    "led": "lead",
    "left": "leave",
    "lent": "lend",
    "lost": "lose",
    "made": "make",
    "met": "meet",
    "paid": "pay",
    "put": "put",
    "putting": "put",
    "ran": "run",
    "running": "run",
    "rang": "ring",
    "rung": "ring",
    "rode": "ride",
    "ridden": "ride",
    "rose": "rise",
    "risen": "rise",
    "said": "say",
    "saw": "see",
    "seen": "see",
    "sold": "sell",
    "sent": "send",
    "shook": "shake",
    "shaken": "shake",
    "shone": "shine",
    "shot": "shoot",
    "sang": "sing",
    "sung": "sing",
    "sank": "sink",
    "sunk": "sink",
    "sat": "sit",
    "sitting": "sit",
    "slept": "sleep",
    "spoke": "speak",
    "spoken": "speak",
    "spent": "spend",
    "stood": "stand",
    "stole": "steal",
    "stolen": "steal",
    "stealing": "steal",
    "swam": "swim",
    "swum": "swim",
    "swimming": "swim",
    "took": "take",
    "taken": "take",
    "taught": "teach",
    "tore": "tear",
    "torn": "tear",
    "told": "tell",
    "thought": "think",
    "threw": "throw",
    "thrown": "throw",
    "understood": "understand",
    "woke": "wake",
    "woken": "wake",
    "wore": "wear",
    "worn": "wear",
    "won": "win",
    "winning": "win",
    "wrote": "write",
    "written": "write",
    "was": "be",
    "were": "be",
    "been": "be",
    "am": "be",
    "is": "be",
    "are": "be",
}

# Guarded homophone equivalence classes for 1-3 letter words where generic
# Metaphone collisions like in/on or at/it would cause false positives.
SHORT_HOMOPHONE_GROUP: dict[str, str] = {}
for _group_id, _words in enumerate(
    [
        ("no", "know"),
        ("to", "too", "two"),
        ("by", "buy", "bye"),
        ("be", "bee"),
        ("hi", "high"),
        ("so", "sew", "sow"),
        ("or", "oar", "ore"),
        ("in", "inn"),
        ("oh", "owe"),
        ("we", "wee"),
        ("ad", "add"),
        ("ax", "axe"),
        ("for", "four", "fore"),
        ("one", "won"),
        ("ate", "eight"),
        ("see", "sea"),
        ("son", "sun"),
        ("eye", "i"),
        ("ant", "aunt"),
        ("our", "hour"),
        ("red", "read"),
        # Longer true homophones whose sound codes are too short, or spellings too far apart
        ("write", "right", "rite"),
        ("wear", "where", "ware"),
        ("would", "wood"),
        ("through", "threw"),
        ("him", "hymn"),
        ("knows", "nose"),
        ("toe", "tow"),
        ("way", "weigh"),
        ("whale", "wail"),
        ("dew", "due"),
        ("suite", "sweet"),
        ("yolk", "yoke"),
    ]
):
    _tag = f"hg_{_group_id}"
    for _w in _words:
        SHORT_HOMOPHONE_GROUP[_w] = _tag

_NON_S_PLURAL_ENDINGS = ("ss", "us", "is", "as", "os")
_DOUBLED_CONSONANTS = frozenset("bdgmnprt")
_VOWELS = frozenset("aeiouy")


def normalize_token(raw: str) -> str:
    """Lowercase and strip punctuation/apostrophes, keeping ASCII letters and digits."""
    return re.sub(r"[^a-z0-9]", "", raw.lower())


def tokenize_words(text: str) -> list[WordSlot]:
    """Split a sentence on whitespace/hyphens into WordSlots."""
    raw_parts = [part for part in re.split(r"[\s\-]+", text.strip()) if part]
    slots: list[WordSlot] = []
    for raw in raw_parts:
        norm = normalize_token(raw)
        if not norm:
            continue
        slots.append(
            WordSlot(
                index=len(slots),
                text=raw,
                normalized=norm,
                is_article=norm in ARTICLES,
            )
        )
    return slots


def _strip_plural_and_possessive(word: str) -> str:
    # Handle stripped possessive/plural 's artifacts like neighbor's -> neighbors -> neighbor
    if word in UK_US_MAP:
        word = UK_US_MAP[word]
    if word in IRREGULAR_LEMMAS:
        return IRREGULAR_LEMMAS[word]

    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith(("ches", "shes", "sses", "xes", "zes")):
        return word[:-2]
    if (
        len(word) > 3
        and word.endswith("s")
        and not word.endswith(_NON_S_PLURAL_ENDINGS)
    ):
        trimmed = word[:-1]
        if trimmed in UK_US_MAP:
            trimmed = UK_US_MAP[trimmed]
        if trimmed in IRREGULAR_LEMMAS:
            return IRREGULAR_LEMMAS[trimmed]
        return trimmed
    return word


_SILENT_E_STEMS = (
    "ak",
    "at",
    "av",
    "ic",
    "id",
    "ik",
    "il",
    "im",
    "in",
    "ip",
    "it",
    "iv",
    "iz",
    "ok",
    "ol",
    "om",
    "on",
    "op",
    "ot",
    "ov",
    "uk",
    "ul",
    "um",
    "un",
    "up",
    "ut",
    "uz",
)


def _restore_stem(stem: str) -> str:
    if len(stem) >= 3 and stem[-1] == stem[-2] and stem[-1] in _DOUBLED_CONSONANTS:
        return stem[:-1]
    if (
        len(stem) >= 3
        and not _is_vowel_char(stem[-1])
        and _is_vowel_char(stem[-2])
        and not _is_vowel_char(stem[-3])
        and stem[-1] not in ("w", "x", "y")
        and stem.endswith(_SILENT_E_STEMS)
    ):
        return stem + "e"
    return stem


def canonical_lemma(raw_word: str) -> str:
    """Reduce an arbitrary token to a deterministic canonical lemma for variant matching."""
    word = normalize_token(raw_word)
    if not word:
        return ""
    if word in UK_US_MAP:
        word = UK_US_MAP[word]
    if word in IRREGULAR_LEMMAS:
        return IRREGULAR_LEMMAS[word]

    # Strip plural/possessive first (neighbors -> neighbor, boxes -> box, stories -> story)
    base = _strip_plural_and_possessive(word)
    if base != word:
        if base in UK_US_MAP:
            base = UK_US_MAP[base]
        if base in IRREGULAR_LEMMAS:
            return IRREGULAR_LEMMAS[base]
        return base

    # Past tense / participle -ed
    if len(word) > 4 and word.endswith("ied"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith("ed"):
        return _restore_stem(word[:-2])

    # Progressive -ing
    if len(word) > 5 and word.endswith("ing"):
        return _restore_stem(word[:-3])

    return word


def _is_vowel_char(ch: str) -> bool:
    return ch in _VOWELS


def words_match(orig_norm: str, guess_norm: str) -> MatchKind | None:
    """Compare two normalized words and return the match tier, or None."""
    if not orig_norm or not guess_norm:
        return None
    if orig_norm == guess_norm:
        return "exact"

    orig_lemma = canonical_lemma(orig_norm)
    guess_lemma = canonical_lemma(guess_norm)
    if orig_lemma and orig_lemma == guess_lemma:
        return "variant"

    # Explicit short-word homophones
    g1 = SHORT_HOMOPHONE_GROUP.get(orig_norm)
    g2 = SHORT_HOMOPHONE_GROUP.get(guess_norm)
    if g1 is not None and g1 == g2:
        return "phonetic"

    # Double Metaphone phonetic matching requires meaningful length so tiny
    # prepositions/pronouns (in/on, at/it, to/do) never falsely match.
    if len(orig_norm) >= 3 and len(guess_norm) >= 3:
        p1, s1 = double_metaphone(orig_norm)
        p2, s2 = double_metaphone(guess_norm)
        codes1 = {c for c in (p1, s1) if c}
        codes2 = {c for c in (p2, s2) if c}
        overlap = codes1 & codes2
        if any(_code_matches(code, orig_norm, guess_norm) for code in overlap):
            return "phonetic"
        if overlap and p1 == p2 and s1 == s2 and _spelled_close(orig_norm, guess_norm):
            return "phonetic"

        # Also check lemma metaphones (e.g. neighbours vs neighbor)
        if orig_lemma != orig_norm or guess_lemma != guess_norm:
            # Same primary code of 3+ letters (neighbours/neighbor). Short codes join unrelated
            # verbs (fell/followed via fall/follow, both FL), and alternate codes are loose
            # (follow's FLF would let "fluff" in)
            lp1, _ = double_metaphone(orig_lemma)
            lp2, _ = double_metaphone(guess_lemma)
            if lp1 and lp1 == lp2 and len(lp1) >= 3:
                return "phonetic"

    # Near spellings of longer words: the raw words or their lemmas are at least 75% alike
    if _is_fuzzy(orig_norm, guess_norm) or _is_fuzzy(orig_lemma, guess_lemma):
        return "fuzzy"

    return None


def _code_matches(code: str, a: str, b: str) -> bool:
    """A shared sound code of 3+ letters is enough. A 2-letter code (RT, AL) is shared by many
    different words (right/red, will/yellow), so the spelling must also be close (knight/night)."""
    if len(code) >= 3:
        return True
    return len(code) == 2 and _spelled_close(a, b)


def _spelled_close(a: str, b: str) -> bool:
    """Edits needed are at most half the longer word (2 * edits <= len)."""
    return 2 * edit_distance(a, b) <= max(len(a), len(b))


# Three-letter words are left out: one letter apart there is usually a different word (cat, car)
FUZZY_MIN_LENGTH = 4


def _is_fuzzy(a: str, b: str) -> bool:
    """At least 75% alike: edits are at most a quarter of the longer word (4 * edits <= len)."""
    if min(len(a), len(b)) < FUZZY_MIN_LENGTH:
        return False
    return 4 * edit_distance(a, b) <= max(len(a), len(b))


def edit_distance(a: str, b: str) -> int:
    """Letters dropped, added or changed, with two swapped neighbours counting as one edit."""
    rows: list[list[int]] = []
    for i in range(len(a) + 1):
        row: list[int] = []
        for j in range(len(b) + 1):
            if i == 0 or j == 0:
                row.append(i + j)
                continue
            cost = 0 if a[i - 1] == b[j - 1] else 1
            best = min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                best = min(best, rows[i - 2][j - 2] + 1)
            row.append(best)
        rows.append(row)
    return rows[len(a)][len(b)]


_MATCH_PRIORITY: dict[MatchKind, int] = {
    "exact": 0,
    "variant": 1,
    "phonetic": 2,
    "fuzzy": 3,
}

# Split-word matches rank after all single-word ones
_JOINED_PRIORITY_OFFSET = 4


def _compute_order_score(pairs: list[tuple[int, int]]) -> float:
    """Normalized pairwise concordance [0.0, 1.0] over matched (orig_idx, guess_idx)."""
    n = len(pairs)
    if n == 0:
        return 0.0
    if n == 1:
        return 1.0
    ordered = sorted(pairs, key=lambda pair: pair[0])
    total_pairs = n * (n - 1) // 2
    concordant = 0
    for i in range(n):
        for j in range(i + 1, n):
            if ordered[i][1] < ordered[j][1]:
                concordant += 1
    return round(concordant / total_pairs, 6)


def score_guess(original: str, guess: str) -> ScoreResult:
    """Score a player/bot guess against an original sentence using canonical rules."""
    orig_slots = tokenize_words(original)
    guess_slots = tokenize_words(guess)

    orig_content = [slot for slot in orig_slots if not slot.is_article]
    guess_content = [slot for slot in guess_slots if not slot.is_article]

    total_count = len(orig_content)
    if total_count == 0:
        return ScoreResult(
            score=0.0,
            pct=0,
            matched_count=0,
            total_count=0,
            order_score=0.0,
            matched_indices=[],
            matches=[],
        )

    # (priority, distance, original index, guess index, guess span, guess word, kind, original slot)
    candidates: list[tuple[int, int, int, int, int, str, MatchKind, WordSlot]] = []
    for oi, o_slot in enumerate(orig_content):
        for gi, g_slot in enumerate(guess_content):
            kind = words_match(o_slot.normalized, g_slot.normalized)
            if kind is not None:
                candidates.append(
                    (
                        _MATCH_PRIORITY[kind],
                        abs(oi - gi),
                        o_slot.index,
                        g_slot.index,
                        1,
                        g_slot.text,
                        kind,
                        o_slot,
                    )
                )
            # A word split in two ("sand wich"): the pair, read as one word, can match.
            # Ranked after every single-word match so it never steals a cleaner pairing.
            nxt = guess_content[gi + 1] if gi + 1 < len(guess_content) else None
            if nxt is not None and nxt.index == g_slot.index + 1:
                joined_kind = words_match(o_slot.normalized, g_slot.normalized + nxt.normalized)
                # Spelling only: two words read as one can sound like anything
                # ("fell off" ~ "follow")
                if joined_kind is not None and joined_kind != "phonetic":
                    candidates.append(
                        (
                            _MATCH_PRIORITY[joined_kind] + _JOINED_PRIORITY_OFFSET,
                            abs(oi - gi),
                            o_slot.index,
                            g_slot.index,
                            2,
                            f"{g_slot.text} {nxt.text}",
                            joined_kind,
                            o_slot,
                        )
                    )

    candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3]))

    used_orig: set[int] = set()
    used_guess: set[int] = set()
    matches: list[MatchDetail] = []

    for _, _, o_idx, g_idx, span, g_word, kind, o_slot in candidates:
        guess_indices = [g_idx, g_idx + 1] if span == 2 else [g_idx]
        if o_idx in used_orig or any(gi in used_guess for gi in guess_indices):
            continue
        used_orig.add(o_idx)
        used_guess.update(guess_indices)
        matches.append(
            MatchDetail(
                original_index=o_slot.index,
                original_word=o_slot.text,
                guess_index=g_idx,
                guess_word=g_word,
                match_type=kind,
                guess_span=span,
            )
        )

    matches.sort(key=lambda m: m.original_index)
    matched_count = len(matches)
    score = round(matched_count / total_count, 6)
    pct = round(score * 100)
    order_score = _compute_order_score(
        [(m.original_index, m.guess_index) for m in matches]
    )

    return ScoreResult(
        score=score,
        pct=pct,
        matched_count=matched_count,
        total_count=total_count,
        order_score=order_score,
        matched_indices=[m.original_index for m in matches],
        matches=matches,
    )
