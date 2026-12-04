"""10-round garbling chain orchestrator combining TTS, degrade, STT, and safety checks."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from crossed_wires.determinism import config_hash, derive_seed
from crossed_wires.models import CandidateChain, RoundResult
from crossed_wires.pipeline.degrade import Degrader, build_round_degradation
from crossed_wires.pipeline.stt import STTEngine, select_stt_model
from crossed_wires.pipeline.tts import TTSEngine, select_round_voices
from crossed_wires.safety.filters import contains_blocked_word


def run_garbling_chain(
    candidate_id: str,
    sentence: str,
    category: str,
    config: dict[str, Any],
    seed: int,
    work_dir: Path,
    tts: TTSEngine,
    degrader: Degrader,
    stt: STTEngine,
    blocklist: frozenset[str],
) -> CandidateChain:
    """Execute 10 deterministic rounds of TTS -> degrade -> STT -> safety blocklist."""
    rounds_count = int(config.get("rounds", 10))
    playable_rounds = {int(r) for r in config.get("playable_rounds", [10, 9, 8, 7, 6, 5])}
    voice_pool = list(config.get("voice_pool", ["en_US-amy-medium"]))
    tiny_probs = dict(config.get("stt_tiny_prob", {}))
    opus_cfg = dict(config.get("opus", {}))
    opus_bitrate = int(opus_cfg.get("bitrate_kbps", 14))
    opus_sample_rate = int(opus_cfg.get("sample_rate", 16000))

    cand_dir = work_dir / candidate_id
    cand_dir.mkdir(parents=True, exist_ok=True)

    # Clean reference audio (played after the puzzle ends)
    clean_wav = cand_dir / "clean.wav"
    clean_opus = cand_dir / "clean.opus"
    clean_voice = voice_pool[0]
    tts.synthesize(sentence, clean_voice, clean_wav, derive_seed(seed, "clean_tts"))
    degrader.encode_clean(
        clean_wav,
        clean_opus,
        opus_bitrate_kbps=max(16, opus_bitrate),
        opus_sample_rate=opus_sample_rate,
    )
    clean_audio_bytes = clean_opus.stat().st_size

    voices = select_round_voices(voice_pool, rounds_count, seed)
    current_text = sentence
    round_results: list[RoundResult] = []
    safety_failures: list[str] = []
    playable_bytes = 0

    for round_num in range(1, rounds_count + 1):
        round_seed = derive_seed(seed, "round", round_num)
        voice = voices[round_num - 1]
        settings = build_round_degradation(config, round_num, round_seed)
        stt_model = select_stt_model(round_num, round_seed, tiny_probs)

        tts_wav = cand_dir / f"round-{round_num:02d}-tts.wav"
        deg_wav = cand_dir / f"round-{round_num:02d}.wav"
        deg_opus = cand_dir / f"round-{round_num:02d}.opus"

        tts.synthesize(current_text, voice, tts_wav, derive_seed(round_seed, "tts"))
        degrader.degrade(
            input_wav=tts_wav,
            output_wav=deg_wav,
            output_opus=deg_opus,
            settings=settings,
            seed=derive_seed(round_seed, "degrade"),
            opus_bitrate_kbps=opus_bitrate,
            opus_sample_rate=opus_sample_rate,
        )

        # Write source sidecar only when deterministic mock STT reads it
        sidecar = deg_wav.with_suffix(deg_wav.suffix + ".source.txt")
        sidecar.write_text(current_text, encoding="utf-8")

        transcript = stt.transcribe(
            deg_wav,
            model_name=stt_model,
            seed=derive_seed(round_seed, "stt"),
            round_num=round_num,
            source_text=current_text,
        ).strip()

        if not transcript:
            transcript = current_text

        blocked_hits = contains_blocked_word(transcript, blocklist)
        if blocked_hits:
            safety_failures.append(
                f"round {round_num} STT produced blocked words: {', '.join(blocked_hits)}"
            )

        opus_bytes = deg_opus.stat().st_size
        if round_num in playable_rounds:
            playable_bytes += opus_bytes

        round_results.append(
            RoundResult(
                round_num=round_num,
                audio_file=deg_opus.name,
                audio_bytes=opus_bytes,
                transcript=transcript,
                tts_voice=voice,
                stt_model=stt_model,
                degradation=settings,
                blocked_words=blocked_hits,
            )
        )
        current_text = transcript

    return CandidateChain(
        candidate_id=candidate_id,
        original_sentence=sentence,
        category=category,
        seed=seed,
        config_hash=config_hash(config),
        config_version=str(config.get("version", "1.0.0")),
        tts_engine_version=tts.version,
        stt_engine_version=stt.version,
        degrade_engine_version=degrader.version,
        clean_audio_file=clean_opus.name,
        clean_audio_bytes=clean_audio_bytes,
        playable_audio_total_bytes=playable_bytes,
        rounds=round_results,
        safety_passed=not safety_failures,
        safety_failures=safety_failures,
    )
