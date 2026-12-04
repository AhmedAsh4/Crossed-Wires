"""Pure-Python Lawrence Philips Double Metaphone implementation.

Kept strictly deterministic and structured to mirror `game-core/src/scoring/metaphone.ts`
for byte-for-byte Python <-> TypeScript parity.
"""

from __future__ import annotations

_VOWELS = frozenset("AEIOUY")


def _is_vowel(ch: str) -> bool:
    return ch in _VOWELS


def _is_slavo_germanic(word: str) -> bool:
    return "W" in word or "K" in word or "CZ" in word or "WITZ" in word


def _string_at(word: str, start: int, length: int, *targets: str) -> bool:
    if start < 0:
        return False
    sub = word[start : start + length]
    return sub in targets


def double_metaphone(text: str) -> tuple[str, str]:
    """Compute (primary, secondary) Double Metaphone codes for a single word."""
    cleaned = "".join(ch for ch in text.upper() if ch.isalpha())
    if not cleaned:
        return ("", "")

    length = len(cleaned)
    last = length - 1
    padded = cleaned + "     "
    current = 0
    primary: list[str] = []
    secondary: list[str] = []
    slavo_germanic = _is_slavo_germanic(cleaned)

    def add(prim: str, sec: str | None = None) -> None:
        primary.append(prim)
        secondary.append(prim if sec is None else sec)

    # Skip silent initial letter combinations
    if _string_at(padded, 0, 2, "GN", "KN", "PN", "WR", "PS"):
        current += 1

    # Initial X is pronounced Z
    if padded[0] == "X":
        add("S")
        current += 1

    while len("".join(primary)) < 4 or len("".join(secondary)) < 4:
        if current >= length:
            break

        ch = padded[current]

        if _is_vowel(ch):
            if current == 0:
                add("A")
            current += 1
        elif ch == "B":
            add("P")
            current += 2 if padded[current + 1] == "B" else 1
        elif ch == "C":
            if (
                current > 1
                and not _is_vowel(padded[current - 2])
                and _string_at(padded, current - 1, 3, "ACH")
                and (
                    padded[current + 2] != "I"
                    and (
                        padded[current + 2] != "E"
                        or _string_at(padded, current - 2, 6, "BACHER", "MACHER")
                    )
                )
            ):
                add("K")
                current += 2
            elif current == 0 and _string_at(padded, current, 6, "CAESAR"):
                add("S")
                current += 2
            elif _string_at(padded, current, 4, "CHIA"):
                add("K")
                current += 2
            elif _string_at(padded, current, 2, "CH"):
                if current > 0 and _string_at(padded, current, 4, "CHAE"):
                    add("K", "X")
                    current += 2
                elif (
                    current == 0
                    and (
                        _string_at(padded, current + 1, 5, "HARAC", "HARIS")
                        or _string_at(padded, current + 1, 3, "HOR", "HYM", "HIA", "HEM")
                    )
                    and not _string_at(padded, 0, 5, "CHORE")
                ):
                    add("K")
                    current += 2
                elif (
                    _string_at(padded, 0, 4, "VAN ", "VON ")
                    or _string_at(padded, 0, 3, "SCH")
                    or _string_at(padded, current - 2, 6, "ORCHES", "ARCHIT", "ORCHID")
                    or _string_at(padded, current + 2, 1, "T", "S")
                    or (
                        (current == 0 or _string_at(padded, current - 1, 1, "A", "O", "U", "E"))
                        and _string_at(
                            padded,
                            current + 2,
                            1,
                            "L",
                            "R",
                            "N",
                            "M",
                            "B",
                            "H",
                            "F",
                            "V",
                            "W",
                            " ",
                        )
                    )
                ):
                    add("K")
                    current += 2
                else:
                    if current > 0:
                        if _string_at(padded, 0, 2, "MC"):
                            add("K")
                        else:
                            add("X", "K")
                    else:
                        add("X")
                    current += 2
            elif _string_at(padded, current, 2, "CZ") and not _string_at(
                padded, current - 2, 4, "WICZ"
            ):
                add("S", "X")
                current += 2
            elif _string_at(padded, current + 1, 3, "CIA"):
                add("X")
                current += 3
            elif _string_at(padded, current, 2, "CC") and not (
                current == 1 and padded[0] == "M"
            ):
                if _string_at(padded, current + 2, 1, "I", "E", "H") and not _string_at(
                    padded, current + 2, 2, "HU"
                ):
                    if (
                        (current == 1 and padded[current - 1] == "A")
                        or _string_at(padded, current - 1, 5, "UCCEE", "UCCES")
                    ):
                        add("KS")
                    else:
                        add("X")
                    current += 3
                else:
                    add("K")
                    current += 2
            elif _string_at(padded, current, 2, "CK", "CG", "CQ"):
                add("K")
                current += 2
            elif _string_at(padded, current, 2, "CI", "CE", "CY"):
                if _string_at(padded, current, 3, "CIO", "CIE", "CIA"):
                    add("S", "X")
                else:
                    add("S")
                current += 2
            else:
                add("K")
                if _string_at(padded, current + 1, 2, " C", " Q", " G"):
                    current += 3
                elif _string_at(padded, current + 1, 1, "C", "K", "Q") and not _string_at(
                    padded, current + 1, 2, "CE", "CI"
                ):
                    current += 2
                else:
                    current += 1
        elif ch == "D":
            if _string_at(padded, current, 2, "DG"):
                if _string_at(padded, current + 2, 1, "I", "E", "Y"):
                    add("J")
                    current += 3
                else:
                    add("TK")
                    current += 2
            elif _string_at(padded, current, 2, "DT", "DD"):
                add("T")
                current += 2
            else:
                add("T")
                current += 1
        elif ch == "F":
            add("F")
            current += 2 if padded[current + 1] == "F" else 1
        elif ch == "G":
            if padded[current + 1] == "H":
                if current > 0 and not _is_vowel(padded[current - 1]):
                    add("K")
                    current += 2
                elif current == 0:
                    if padded[current + 2] == "I":
                        add("J")
                    else:
                        add("K")
                    current += 2
                elif (
                    (current > 1 and _string_at(padded, current - 2, 1, "B", "H", "D"))
                    or (current > 2 and _string_at(padded, current - 3, 1, "B", "H", "D"))
                    or (current > 3 and _string_at(padded, current - 4, 1, "B", "H"))
                ):
                    current += 2
                else:
                    if (
                        current > 2
                        and padded[current - 1] == "U"
                        and _string_at(padded, current - 3, 1, "C", "G", "L", "R", "T")
                    ):
                        add("F")
                    elif current > 0 and padded[current - 1] != "I":
                        add("K")
                    current += 2
            elif padded[current + 1] == "N":
                if current == 1 and _is_vowel(padded[0]) and not slavo_germanic:
                    add("KN", "N")
                elif (
                    not _string_at(padded, current + 2, 2, "EY")
                    and padded[current + 1] != "Y"
                    and not slavo_germanic
                ):
                    add("N", "KN")
                else:
                    add("KN")
                current += 2
            elif _string_at(padded, current + 1, 2, "LI") and not slavo_germanic:
                add("KL", "L")
                current += 2
            elif current == 0 and (
                padded[current + 1] == "Y"
                or _string_at(
                    padded,
                    current + 1,
                    2,
                    "ES",
                    "EP",
                    "EB",
                    "EL",
                    "EY",
                    "IB",
                    "IL",
                    "IN",
                    "IE",
                    "EI",
                    "ER",
                )
            ):
                add("K", "J")
                current += 2
            elif (
                (_string_at(padded, current + 1, 2, "ER") or padded[current + 1] == "Y")
                and not _string_at(padded, 0, 6, "DANGER", "RANGER", "MANGER")
                and not _string_at(padded, current - 1, 1, "E", "I")
                and not _string_at(padded, current - 1, 3, "RGY", "OGY")
            ):
                add("K", "J")
                current += 2
            elif _string_at(padded, current + 1, 1, "E", "I", "Y") or _string_at(
                padded, current - 1, 4, "AGGI", "OGGI"
            ):
                if (
                    _string_at(padded, 0, 4, "VAN ", "VON ")
                    or _string_at(padded, 0, 3, "SCH")
                    or _string_at(padded, current + 1, 2, "ET")
                ):
                    add("K")
                elif _string_at(padded, current + 1, 4, "IER "):
                    add("J")
                else:
                    add("J", "K")
                current += 2
            else:
                add("K")
                current += 2 if padded[current + 1] == "G" else 1
        elif ch == "H":
            if (current == 0 or _is_vowel(padded[current - 1])) and _is_vowel(padded[current + 1]):
                add("H")
                current += 2
            else:
                current += 1
        elif ch == "J":
            if _string_at(padded, current, 4, "JOSE") or _string_at(padded, 0, 4, "SAN "):
                if (current == 0 and padded[current + 4] == " ") or _string_at(
                    padded, 0, 4, "SAN "
                ):
                    add("H")
                else:
                    add("J", "H")
                current += 1
            else:
                if current == 0 and not _string_at(padded, current, 4, "JOSE"):
                    add("J", "A")
                elif (
                    _is_vowel(padded[current - 1])
                    and not slavo_germanic
                    and (padded[current + 1] == "A" or padded[current + 1] == "O")
                ):
                    add("J", "H")
                elif current == last:
                    add("J", "")
                elif not _string_at(
                    padded, current + 1, 1, "L", "T", "K", "S", "N", "M", "B", "Z"
                ) and not _string_at(padded, current - 1, 1, "S", "K", "L"):
                    add("J")
                current += 2 if padded[current + 1] == "J" else 1
        elif ch == "K":
            add("K")
            current += 2 if padded[current + 1] == "K" else 1
        elif ch == "L":
            if padded[current + 1] == "L":
                if (
                    current == length - 3
                    and _string_at(padded, current - 1, 4, "ILLO", "ILLA", "ALLE")
                ) or (
                    (
                        _string_at(padded, last - 1, 2, "AS", "OS")
                        or _string_at(padded, last, 1, "A", "O")
                    )
                    and _string_at(padded, current - 1, 4, "ALLE")
                ):
                    add("L", "")
                    current += 2
                else:
                    add("L")
                    current += 2
            else:
                add("L")
                current += 1
        elif ch == "M":
            add("M")
            if (
                _string_at(padded, current - 1, 3, "UMB")
                and (current + 1 == last or _string_at(padded, current + 2, 2, "ER"))
            ) or padded[current + 1] == "M":
                current += 2
            else:
                current += 1
        elif ch == "N":
            add("N")
            current += 2 if padded[current + 1] == "N" else 1
        elif ch == "P":
            if padded[current + 1] == "H":
                add("F")
                current += 2
            else:
                add("P")
                current += 2 if _string_at(padded, current + 1, 1, "P", "B") else 1
        elif ch == "Q":
            add("K")
            current += 2 if padded[current + 1] == "Q" else 1
        elif ch == "R":
            if (
                current == last
                and not slavo_germanic
                and _string_at(padded, current - 2, 2, "IE")
                and not _string_at(padded, current - 4, 2, "ME", "MA")
            ):
                add("", "R")
            else:
                add("R")
            current += 2 if padded[current + 1] == "R" else 1
        elif ch == "S":
            if _string_at(padded, current - 1, 3, "ISL", "YSL"):
                current += 1
            elif current == 0 and _string_at(padded, current, 5, "SUGAR"):
                add("X", "S")
                current += 1
            elif _string_at(padded, current, 2, "SH"):
                if _string_at(padded, current + 1, 4, "HEIM", "HOEK", "HOLM", "HOLZ"):
                    add("S")
                else:
                    add("X")
                current += 2
            elif _string_at(padded, current, 3, "SIO", "SIA") or _string_at(
                padded, current, 4, "SIAN"
            ):
                if not slavo_germanic:
                    add("S", "X")
                else:
                    add("S")
                current += 3
            elif (
                current == 0 and _string_at(padded, current + 1, 1, "M", "N", "L", "W")
            ) or _string_at(padded, current + 1, 1, "Z"):
                add("S", "X")
                current += 2 if padded[current + 1] == "Z" else 1
            elif _string_at(padded, current, 2, "SC"):
                if padded[current + 2] == "H":
                    if _string_at(
                        padded, current + 3, 2, "OO", "ER", "EN", "UY", "ED", "EM"
                    ):
                        if _string_at(padded, current + 3, 2, "ER", "EN"):
                            add("X", "SK")
                        else:
                            add("SK")
                    else:
                        if current == 0 and not _is_vowel(padded[3]) and padded[3] != "W":
                            add("X", "S")
                        else:
                            add("X")
                    current += 3
                elif _string_at(padded, current + 2, 1, "I", "E", "Y"):
                    add("S")
                    current += 3
                else:
                    add("SK")
                    current += 3
            else:
                if current == last and _string_at(padded, current - 2, 2, "AI", "OI"):
                    add("", "S")
                else:
                    add("S")
                current += 2 if _string_at(padded, current + 1, 1, "S", "Z") else 1
        elif ch == "T":
            if _string_at(padded, current, 4, "TION") or _string_at(
                padded, current, 3, "TIA", "TCH"
            ):
                add("X")
                current += 3
            elif _string_at(padded, current, 2, "TH") or _string_at(padded, current, 3, "TTH"):
                if (
                    _string_at(padded, current + 2, 2, "OM", "AM")
                    or _string_at(padded, 0, 4, "VAN ", "VON ")
                    or _string_at(padded, 0, 3, "SCH")
                ):
                    add("T")
                else:
                    add("0", "T")
                current += 2
            else:
                add("T")
                current += 2 if _string_at(padded, current + 1, 1, "T", "D") else 1
        elif ch == "V":
            add("F")
            current += 2 if padded[current + 1] == "V" else 1
        elif ch == "W":
            if _string_at(padded, current, 2, "WR"):
                add("R")
                current += 2
            elif current == 0 and (
                _is_vowel(padded[current + 1]) or _string_at(padded, current, 2, "WH")
            ):
                if _is_vowel(padded[current + 1]):
                    add("A", "F")
                else:
                    add("A")
                current += 1
            elif (
                (current == last and _is_vowel(padded[current - 1]))
                or _string_at(padded, current - 1, 5, "EWSKI", "EWSKY", "OWSKI", "OWSKY")
                or _string_at(padded, 0, 3, "SCH")
            ):
                add("", "F")
                current += 1
            elif _string_at(padded, current, 4, "WICZ", "WITZ"):
                add("TS", "FX")
                current += 4
            else:
                current += 1
        elif ch == "X":
            if not (
                current == last
                and (
                    _string_at(padded, current - 3, 3, "IAU", "EAU")
                    or _string_at(padded, current - 2, 2, "AU", "OU")
                )
            ):
                add("KS")
            current += 2 if _string_at(padded, current + 1, 1, "C", "X") else 1
        elif ch == "Z":
            if padded[current + 1] == "H":
                add("J")
                current += 2
            else:
                if _string_at(padded, current + 1, 2, "ZO", "ZI", "ZA") or (
                    slavo_germanic and current > 0 and padded[current - 1] != "T"
                ):
                    add("S", "TS")
                else:
                    add("S")
                current += 2 if padded[current + 1] == "Z" else 1
        else:
            current += 1

    return ("".join(primary)[:4], "".join(secondary)[:4])
