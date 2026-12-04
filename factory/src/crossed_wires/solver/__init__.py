"""Solver bot panel: dual STT transcription, batched reconstruction, and difficulty curves."""

from crossed_wires.solver.panel import evaluate_candidate
from crossed_wires.solver.reconstructor import (
    DeterministicMockReconstructor,
    GeminiReconstructor,
    build_solver_prompt,
)
from crossed_wires.solver.transcribers import (
    DeterministicMockDualTranscriber,
    VoskTranscriber,
    WhisperSmallTranscriber,
)

__all__ = [
    "DeterministicMockDualTranscriber",
    "DeterministicMockReconstructor",
    "GeminiReconstructor",
    "VoskTranscriber",
    "WhisperSmallTranscriber",
    "build_solver_prompt",
    "evaluate_candidate",
]
