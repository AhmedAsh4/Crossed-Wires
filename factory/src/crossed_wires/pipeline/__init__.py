"""Garbling chain stages: sentence generation, TTS, degradation, STT, and chain runner."""

from crossed_wires.pipeline.chain import run_garbling_chain
from crossed_wires.pipeline.degrade import (
    FfmpegSoxDegrader,
    build_round_degradation,
    degrade_audio,
    encode_clean_opus,
)
from crossed_wires.pipeline.sentence_gen import (
    DeterministicOfflineSentenceGenerator,
    GeminiLLMClient,
    generate_candidates,
)
from crossed_wires.pipeline.stt import (
    DeterministicMockSTT,
    FasterWhisperSTTEngine,
    select_stt_model,
)
from crossed_wires.pipeline.tts import (
    DeterministicWavTTS,
    PiperTTSEngine,
    select_round_voices,
)

__all__ = [
    "DeterministicMockSTT",
    "DeterministicOfflineSentenceGenerator",
    "DeterministicWavTTS",
    "FasterWhisperSTTEngine",
    "FfmpegSoxDegrader",
    "GeminiLLMClient",
    "PiperTTSEngine",
    "build_round_degradation",
    "degrade_audio",
    "encode_clean_opus",
    "generate_candidates",
    "run_garbling_chain",
    "select_round_voices",
    "select_stt_model",
]
