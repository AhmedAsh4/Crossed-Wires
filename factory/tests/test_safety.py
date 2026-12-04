"""Tests for sentence quality, proper names, and whole-word safety blocklist."""

from __future__ import annotations

from crossed_wires.config import load_blocklist, load_common_words
from crossed_wires.safety import check_sentence_quality, contains_blocked_word


def test_valid_everyday_sentence_passes() -> None:
    common = load_common_words()
    block = load_blocklist()
    rep = check_sentence_quality("My cat stole the neighbour's sandwich.", common, block)
    assert rep.passed
    assert rep.word_count == 6
    assert rep.reasons == []


def test_word_count_limits() -> None:
    common = load_common_words()
    block = load_blocklist()
    short = check_sentence_quality("Cat stole sandwich.", common, block)
    long_ = check_sentence_quality(
        "One two three four five six seven eight nine ten eleven.", common, block
    )
    assert not short.passed
    assert not long_.passed


def test_proper_names_and_rare_words_rejected() -> None:
    common = load_common_words()
    block = load_blocklist()

    proper_mid = check_sentence_quality("My friend Alice stole the warm bread.", common, block)
    assert not proper_mid.passed
    assert "Alice" in proper_mid.proper_names

    rare = check_sentence_quality("My cat admired the sesquipedalian dictionary.", common, block)
    assert not rare.passed
    assert rare.rare_words


def test_blocklist_whole_word_matching_avoids_scunthorpe_false_positives() -> None:
    block = load_blocklist()
    # Benign words containing substrings of blocked terms must pass cleanly
    benign = "Classic grape assistant passed the title test."
    assert contains_blocked_word(benign, block) == []

    # Punctuated or uppercased blocked terms must still be caught
    offensive = "The cat dropped SHIT! on my desk."
    assert contains_blocked_word(offensive, block) == ["shit"]
