"""Stage 4: Deterministic Speech-to-Text engines (faster-whisper + offline mock STT)."""

from __future__ import annotations

import re
import shutil
import subprocess
import wave
from pathlib import Path
from typing import Protocol

from crossed_wires.determinism import make_rng
from crossed_wires.models import SttModelName
from crossed_wires.scoring.metaphone import double_metaphone
from crossed_wires.scoring.scorer import ARTICLES

# Curated clean phonetic/near-sound drift pairs to simulate telephone garbling in mock mode.
_PHONETIC_DRIFT_POOL: dict[str, list[str]] = {
    "cat": ["kat", "cap", "hat", "bat"],
    "cats": ["caps", "hats", "bats", "cats"],
    "stole": ["stall", "stone", "store", "rolled"],
    "neighbour's": ["neighbor's", "neighbors", "label", "paper"],
    "neighbours": ["neighbors", "labels", "papers"],
    "sandwich": ["sand wedge", "stand which", "sandwich"],
    "ducks": ["bucks", "trucks", "ducks"],
    "followed": ["borrowed", "hollowed", "followed"],
    "umbrella": ["umbrella", "umber", "barrella"],
    "kitchen": ["kittens", "pitching", "kitchen"],
    "table": ["cable", "label", "fable"],
    "parrot": ["carrot", "parent", "parrot"],
    "milk": ["silk", "melt", "milk"],
    "pancakes": ["pan cakes", "handshakes", "pancakes"],
    "soup": ["soap", "suit", "soup"],
    "copper": ["hopper", "proper", "copper"],
    "toast": ["coast", "roast", "ghost"],
    "stove": ["stone", "dove", "stove"],
    "sugar": ["shaker", "sooner", "sugar"],
    "apple": ["ample", "chapel", "apple"],
    "spoons": ["spools", "tunes", "moons"],
    "buses": ["buzzes", "brushes", "buses"],
    "bridge": ["fridge", "ridge", "bridge"],
    "train": ["rain", "crane", "chain"],
    "trucks": ["tracks", "trunks", "ducks"],
    "foggy": ["soggy", "froggy", "foggy"],
    "bell": ["fell", "shell", "well"],
    "thunder": ["under", "blunder", "thunder"],
    "window": ["meadow", "widow", "window"],
    "fog": ["frog", "log", "dog"],
    "harbor": ["arbor", "barber", "harbor"],
    "frost": ["lost", "crossed", "frost"],
    "fence": ["cents", "sense", "tense"],
    "frog": ["fog", "log", "jog"],
    "beans": ["beams", "jeans", "means"],
    "ladder": ["latter", "matter", "chatter"],
    "printer": ["winter", "splinter", "printer"],
    "coffee": ["toffee", "copy", "coughing"],
    "clock": ["block", "lock", "flock"],
    "peaches": ["beaches", "reaches", "teachers"],
    "waves": ["caves", "saves", "graves"],
    "crab": ["cab", "grab", "drab"],
    "trumpet": ["crumpet", "puppet", "trumpet"],
    "soccer": ["locker", "shocker", "soccer"],
    "yellow": ["mellow", "fellow", "hello"],
    "red": ["bread", "read", "led"],
    "cold": ["gold", "bold", "sold"],
    "warm": ["farm", "swarm", "arm"],
    "green": ["screen", "clean", "queen"],
    "blue": ["glue", "blew", "flew"],
    "small": ["tall", "hall", "smell"],
    "quiet": ["diet", "quite", "riot"],
    "heavy": ["ready", "steady", "levee"],
    "bright": ["right", "light", "flight"],
    "fresh": ["flesh", "flash", "thresh"],
    "sweet": ["street", "fleet", "wheat"],
}

_GENERIC_SYLLABLE_MUTATIONS: list[tuple[str, str]] = [
    ("p", "b"),
    ("b", "p"),
    ("t", "d"),
    ("d", "t"),
    ("k", "g"),
    ("f", "v"),
    ("s", "z"),
    ("m", "n"),
]

_LEXICAL_DECOYS: tuple[str, ...] = (
    "label",
    "bucket",
    "marble",
    "wallet",
    "lantern",
    "carpet",
    "harbor",
    "button",
    "paddle",
    "kettle",
    "ribbon",
    "ticket",
    "velvet",
    "gravel",
    "pebble",
    "muffin",
    "napkin",
    "pillow",
    "candle",
    "saddle",
    "rocket",
    "jacket",
    "basket",
    "ladder",
    "hammer",
    "butter",
    "pepper",
    "silver",
    "copper",
    "blanket",
)


class STTEngine(Protocol):
    """Protocol for Speech-to-Text engines."""

    version: str

    def transcribe(
        self,
        audio_path: Path,
        model_name: SttModelName,
        seed: int,
        round_num: int = 1,
        source_text: str | None = None,
    ) -> str:
        """Transcribe `audio_path` deterministically using `model_name`."""


def select_stt_model(
    round_num: int,
    seed: int,
    tiny_prob_by_round: dict[int | str, float] | None = None,
) -> SttModelName:
    """Deterministically choose faster-whisper `tiny` or `base` from config + seed."""
    rng = make_rng(seed, "stt_model", round_num)
    if tiny_prob_by_round is None:
        tiny_prob = 0.55
    else:
        raw = tiny_prob_by_round.get(round_num, tiny_prob_by_round.get(str(round_num), 0.55))
        tiny_prob = float(raw)
    return "tiny" if rng.random() < tiny_prob else "base"


def _metaphone_overlaps(word_a: str, word_b: str) -> bool:
    p1, s1 = double_metaphone(word_a)
    p2, s2 = double_metaphone(word_b)
    c1 = {c for c in (p1, s1) if c}
    c2 = {c for c in (p2, s2) if c}
    return bool(c1 & c2)


def _mutate_word_deterministically(word: str, rng, strong: bool = False) -> str:
    clean = re.sub(r"[^a-zA-Z']", "", word).lower()
    if clean in _PHONETIC_DRIFT_POOL:
        pool_options = [w for w in _PHONETIC_DRIFT_POOL[clean] if w != clean]
        if strong:
            non_homophone = [w for w in pool_options if not _metaphone_overlaps(clean, w)]
            if non_homophone:
                return rng.choice(non_homophone)
        elif pool_options:
            return rng.choice(pool_options)

    if strong:
        decoys = [
            d
            for d in _LEXICAL_DECOYS
            if d != clean and not _metaphone_overlaps(clean, d)
        ]
        if decoys:
            return rng.choice(decoys)

    if len(clean) >= 4:
        for src, dst in _GENERIC_SYLLABLE_MUTATIONS:
            if src in clean:
                mutated = clean.replace(src, dst, 1)
                if mutated != clean:
                    return mutated

    if len(clean) >= 3:
        first = clean[0]
        swap = {"c": "k", "k": "c", "p": "b", "b": "p", "t": "d", "d": "t", "m": "n", "n": "m"}
        if first in swap:
            return swap[first] + clean[1:]
        return "h" + clean[1:] if first != "h" else "m" + clean[1:]
    return clean + "s" if clean else word


class DeterministicMockSTT:
    """Deterministic telephone-drift simulator for offline & unit testing.

    Reads the current round input text from `<audio_path>.source.txt` (or `source_text`)
    and applies progressive phonetic drift proportional to `round_num` and `model_name`
    so repeated runs with identical seeds yield identical transcripts.
    """

    version = "deterministic-mock-stt-1.0.0"

    def transcribe(
        self,
        audio_path: Path,
        model_name: SttModelName,
        seed: int,
        round_num: int = 1,
        source_text: str | None = None,
    ) -> str:
        text = source_text
        if text is None:
            sidecar = audio_path.with_suffix(audio_path.suffix + ".source.txt")
            if sidecar.exists():
                text = sidecar.read_text(encoding="utf-8").strip()
        if not text:
            return ""

        rng = make_rng(seed, "mock_stt", round_num, model_name, text)
        tokens = [tok for tok in text.strip().split() if tok]
        if not tokens:
            return ""

        # Choose candidate word indices (prefer content words, not articles)
        content_indices = [
            i
            for i, tok in enumerate(tokens)
            if re.sub(r"[^a-z]", "", tok.lower()) not in ARTICLES
        ]
        pool_indices = content_indices or list(range(len(tokens)))

        # Early rounds keep mild phonetic slips (round 6 stays >= 80% recoverable);
        # rounds 7-10 escalate to lexical drift into the 20-50% round-10 band.
        if round_num <= 5:
            mutations_target = 1
            strong = False
        elif round_num == 6:
            mutations_target = 1
            strong = model_name == "tiny"
        elif round_num <= 8:
            mutations_target = 1
            strong = True
        else:
            mutations_target = 2
            strong = True
            non_decoy = [
                i
                for i in pool_indices
                if re.sub(r"[^a-z]", "", tokens[i].lower()) not in _LEXICAL_DECOYS
            ]
            if len(non_decoy) >= mutations_target:
                pool_indices = non_decoy

        mutations_target = min(mutations_target, len(pool_indices))

        picked = rng.sample(pool_indices, k=mutations_target)
        out_tokens = list(tokens)
        changed = False

        for idx in picked:
            candidate = _mutate_word_deterministically(out_tokens[idx], rng, strong=strong)
            if candidate and candidate != out_tokens[idx].lower():
                out_tokens[idx] = candidate
                changed = True

        # Ensure round-to-round change happens deterministically
        if not changed and pool_indices:
            fallback_idx = pool_indices[0]
            out_tokens[fallback_idx] = _mutate_word_deterministically(
                out_tokens[fallback_idx], rng, strong=strong
            )

        return " ".join(out_tokens)


def load_whisper_audio(audio_path: Path):
    """Decode audio to 16 kHz mono float32 numpy array without relying on PyAV metadata kwargs."""
    import numpy as np  # type: ignore[import-not-found]

    if audio_path.suffix.lower() == ".wav":
        with wave.open(str(audio_path), "rb") as wf:
            if (
                wf.getnchannels() == 1
                and wf.getsampwidth() == 2
                and wf.getframerate() == 16000
            ):
                pcm = wf.readframes(wf.getnframes())
                return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        proc = subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(audio_path),
                "-f",
                "s16le",
                "-ac",
                "1",
                "-ar",
                "16000",
                "pipe:1",
            ],
            check=True,
            capture_output=True,
        )
        return np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0

    return str(audio_path)


class FasterWhisperSTTEngine:
    """Production CPU faster-whisper engine (`tiny` or `base`) with fixed decoding."""

    def __init__(self, version: str = "faster-whisper-cpu-int8") -> None:
        self.version = version
        self._models: dict[str, object] = {}

    def _get_model(self, model_name: SttModelName):
        if model_name not in self._models:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]

            self._models[model_name] = WhisperModel(
                model_name,
                device="cpu",
                compute_type="int8",
            )
        return self._models[model_name]

    def transcribe(
        self,
        audio_path: Path,
        model_name: SttModelName,
        seed: int,
        round_num: int = 1,
        source_text: str | None = None,
    ) -> str:
        del seed, round_num, source_text  # Decoding is deterministic via beam_size=1, temperature=0
        model = self._get_model(model_name)
        audio_input = load_whisper_audio(audio_path)
        segments, _ = model.transcribe(
            audio_input,
            language="en",
            beam_size=1,
            temperature=0.0,
            condition_on_previous_text=False,
        )
        return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()
