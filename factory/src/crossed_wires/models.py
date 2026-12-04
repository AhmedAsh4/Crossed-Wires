"""Shared typed data models for Crossed Wires factory and scoring."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal

SttModelName = Literal["tiny", "base"]
MatchKind = Literal["exact", "variant", "phonetic", "fuzzy"]


@dataclass(frozen=True)
class WordSlot:
    """Single tokenized word slot from an original sentence."""

    index: int
    text: str
    normalized: str
    is_article: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "text": self.text,
            "normalized": self.normalized,
            "isArticle": self.is_article,
        }


@dataclass(frozen=True)
class MatchDetail:
    """Detailed word-level alignment between an original slot and guess token."""

    original_index: int
    original_word: str
    guess_index: int
    guess_word: str
    match_type: MatchKind
    # 2 when a word split in two ("sand wich") matched as one; the pair starts at guess_index
    guess_span: int = 1


@dataclass(frozen=True)
class ScoreResult:
    """Canonical score evaluation of a guess against an original sentence."""

    score: float
    pct: int
    matched_count: int
    total_count: int
    order_score: float
    matched_indices: list[int]
    matches: list[MatchDetail]


@dataclass(frozen=True)
class DegradationSettings:
    """Per-round phone-line degradation settings."""

    noise_db: float
    highpass_hz: int
    lowpass_hz: int
    sample_rate: int
    codec_bitrate_kbps: float
    speed_factor: float
    pitch_semitones: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "noiseDb": self.noise_db,
            "highpassHz": self.highpass_hz,
            "lowpassHz": self.lowpass_hz,
            "sampleRate": self.sample_rate,
            "codecBitrateKbps": self.codec_bitrate_kbps,
            "speedFactor": self.speed_factor,
            "pitchSemitones": self.pitch_semitones,
        }


@dataclass(frozen=True)
class RoundResult:
    """Artifact and telemetry produced by one garbling round."""

    round_num: int
    audio_file: str
    audio_bytes: int
    transcript: str
    tts_voice: str
    stt_model: SttModelName
    degradation: DegradationSettings
    blocked_words: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "round": self.round_num,
            "audioFile": self.audio_file,
            "audioBytes": self.audio_bytes,
            "transcript": self.transcript,
            "ttsVoice": self.tts_voice,
            "sttModel": self.stt_model,
            "degradation": self.degradation.to_dict(),
        }


@dataclass(frozen=True)
class CandidateSeed:
    """Candidate sentence specification generated in Stage 1."""

    candidate_id: str
    sentence: str
    category: str
    seed: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class CandidateChain:
    """Full 10-round garbling output for one candidate sentence."""

    candidate_id: str
    original_sentence: str
    category: str
    seed: int
    config_hash: str
    config_version: str
    tts_engine_version: str
    stt_engine_version: str
    degrade_engine_version: str
    clean_audio_file: str
    clean_audio_bytes: int
    playable_audio_total_bytes: int
    rounds: list[RoundResult]
    safety_passed: bool
    safety_failures: list[str] = field(default_factory=list)

    def round_map(self) -> dict[int, RoundResult]:
        return {item.round_num: item for item in self.rounds}


@dataclass(frozen=True)
class SolverCurve:
    """Averaged difficulty curve over the 6 playable rounds (10 down to 5)."""

    candidate_id: str
    scores_by_round: dict[int, float]
    whisper_scores: dict[int, float]
    vosk_scores: dict[int, float]
    trials: int


@dataclass(frozen=True)
class AcceptanceReport:
    """Pass/fail breakdown for all acceptance rules."""

    passed: bool
    checks: dict[str, bool]
    reasons: list[str]


@dataclass(frozen=True)
class EvaluatedCandidate:
    """Combined chain, solver curve, and acceptance verdict."""

    chain: CandidateChain
    curve: SolverCurve
    acceptance: AcceptanceReport
    curve_distance: float


@dataclass(frozen=True)
class PuzzleDocument:
    """Published puzzle.json schema representation."""

    id: str
    puzzle_number: int
    date: str
    category: str
    original_sentence: str
    words: list[WordSlot]
    playable_rounds: list[int]
    clean_audio_file: str
    playable_audio_total_bytes: int
    rounds: list[RoundResult]
    reproducibility: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "puzzleNumber": self.puzzle_number,
            "date": self.date,
            "category": self.category,
            "originalSentence": self.original_sentence,
            "words": [word.to_dict() for word in self.words],
            "playableRounds": self.playable_rounds,
            "cleanAudioFile": self.clean_audio_file,
            "playableAudioTotalBytes": self.playable_audio_total_bytes,
            "rounds": [item.to_dict() for item in self.rounds],
            "reproducibility": self.reproducibility,
        }
