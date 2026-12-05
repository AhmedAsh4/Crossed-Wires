"""Command-line interface for Crossed Wires factory stages and local pipeline."""

from __future__ import annotations

import argparse
import json
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any

from crossed_wires.acceptance import evaluate_acceptance, same_words
from crossed_wires.cli_publish import register_publish_commands
from crossed_wires.config import (
    load_acceptance_config,
    load_blocklist,
    load_common_words,
    load_garble_config,
)
from crossed_wires.determinism import config_hash, derive_seed
from crossed_wires.models import (
    CandidateChain,
    DegradationSettings,
    EvaluatedCandidate,
    RoundResult,
    SolverCurve,
)
from crossed_wires.pipeline.chain import run_garbling_chain
from crossed_wires.pipeline.degrade import (
    FfmpegSoxDegrader,
    build_round_degradation,
)
from crossed_wires.pipeline.sentence_gen import (
    DeterministicOfflineSentenceGenerator,
    FallbackSentenceGenerator,
    GeminiLLMClient,
    generate_candidates,
    load_used_sentences,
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
from crossed_wires.queue import PuzzleQueueManager
from crossed_wires.safety.filters import contains_blocked_word
from crossed_wires.selection import (
    calibrate_target_curve,
    curve_distance,
    normalize_target_curve,
    rank_fallback,
    rank_passing,
    select_winner,
)
from crossed_wires.solver.panel import evaluate_candidate
from crossed_wires.solver.reconstructor import (
    PLAYABLE_ROUNDS_ORDER,
    DeterministicMockReconstructor,
    FallbackReconstructor,
    GeminiReconstructor,
    TranscriptOnlyReconstructor,
)
from crossed_wires.solver.transcribers import (
    DeterministicMockDualTranscriber,
    ProductionDualTranscriber,
)


def _resolve_candidate_index(explicit: int | None) -> int:
    if explicit is not None:
        return explicit
    for env_key in ("JOB_COMPLETION_INDEX", "CW_CANDIDATE_INDEX"):
        raw = os.environ.get(env_key)
        if raw is not None and raw.strip() != "":
            return int(raw)
    return 0


def _make_engines(mode: str):
    # hybrid is real minus Gemini: the workflow sends it no key, so the same engines fall back
    # to the offline sentence bank and transcript-only solving, and real audio costs nothing
    if mode in ("real", "hybrid"):
        # Gemini degrades to the offline sentence bank and to transcript-only solving;
        # real mode never falls back to the mock solver, which peeks at the answer.
        return (
            FallbackSentenceGenerator(GeminiLLMClient()),
            PiperTTSEngine(),
            FfmpegSoxDegrader(),
            FasterWhisperSTTEngine(),
            ProductionDualTranscriber(),
            FallbackReconstructor(GeminiReconstructor()),
        )
    # mode == "mock"
    return (
        DeterministicOfflineSentenceGenerator(),
        DeterministicWavTTS(),
        FfmpegSoxDegrader(),
        DeterministicMockSTT(),
        DeterministicMockDualTranscriber(),
        DeterministicMockReconstructor(),
    )


def _load_candidates_file(work_dir: Path) -> list[dict[str, Any]]:
    path = work_dir / "candidates.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _build_chain_from_stage_files(
    cand_meta: dict[str, Any],
    work_dir: Path,
    garble_cfg: dict[str, Any],
    tts_version: str = "piper-or-wav",
    stt_version: str = "faster-whisper-or-mock",
    degrade_version: str = "ffmpeg-sox",
) -> CandidateChain:
    cid = cand_meta["candidate_id"]
    cand_dir = work_dir / cid
    rounds_count = int(garble_cfg.get("rounds", 10))
    playable_set = {int(r) for r in garble_cfg.get("playable_rounds", [10, 9, 8, 7, 6, 5])}

    rounds: list[RoundResult] = []
    safety_failures: list[str] = []
    playable_bytes = 0

    for round_num in range(1, rounds_count + 1):
        deg_meta = json.loads(
            (cand_dir / f"round-{round_num:02d}-degrade.json").read_text(encoding="utf-8")
        )
        stt_meta = json.loads(
            (cand_dir / f"round-{round_num:02d}-stt.json").read_text(encoding="utf-8")
        )
        tts_meta = json.loads(
            (cand_dir / f"round-{round_num:02d}-tts.json").read_text(encoding="utf-8")
        )

        opus_file = cand_dir / f"round-{round_num:02d}.opus"
        opus_bytes = opus_file.stat().st_size
        if round_num in playable_set:
            playable_bytes += opus_bytes

        blocked = list(stt_meta.get("blocked_words", []))
        if blocked:
            safety_failures.append(f"round {round_num} blocked: {', '.join(blocked)}")

        settings = DegradationSettings(
            noise_db=float(deg_meta["noise_db"]),
            highpass_hz=int(deg_meta["highpass_hz"]),
            lowpass_hz=int(deg_meta["lowpass_hz"]),
            sample_rate=int(deg_meta["sample_rate"]),
            codec_bitrate_kbps=float(deg_meta["codec_bitrate_kbps"]),
            speed_factor=float(deg_meta["speed_factor"]),
            pitch_semitones=float(deg_meta["pitch_semitones"]),
        )
        rounds.append(
            RoundResult(
                round_num=round_num,
                audio_file=opus_file.name,
                audio_bytes=opus_bytes,
                transcript=str(stt_meta["transcript"]),
                tts_voice=str(tts_meta["voice"]),
                stt_model=stt_meta["stt_model"],
                degradation=settings,
                blocked_words=blocked,
            )
        )

    clean_opus = cand_dir / "clean.opus"
    return CandidateChain(
        candidate_id=cid,
        original_sentence=str(cand_meta["sentence"]),
        category=str(cand_meta["category"]),
        seed=int(cand_meta["seed"]),
        config_hash=config_hash(garble_cfg),
        config_version=str(garble_cfg.get("version", "1.0.0")),
        tts_engine_version=tts_version,
        stt_engine_version=stt_version,
        degrade_engine_version=degrade_version,
        clean_audio_file=clean_opus.name,
        clean_audio_bytes=clean_opus.stat().st_size if clean_opus.exists() else 0,
        playable_audio_total_bytes=playable_bytes,
        rounds=rounds,
        safety_passed=not safety_failures,
        safety_failures=safety_failures,
    )


def cmd_sentence_gen(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = Path(args.acceptance_config) if args.acceptance_config else None
    acceptance_cfg = load_acceptance_config(cfg_path)
    common_words = load_common_words()
    blocklist = load_blocklist()
    llm_client, *_ = _make_engines(args.mode)
    exclude = load_used_sentences(Path(args.exclude_file) if args.exclude_file else None)

    candidates = generate_candidates(
        count=args.candidates,
        seed=args.seed,
        common_words=common_words,
        blocklist=blocklist,
        client=llm_client,
        min_words=int(acceptance_cfg.get("min_words", 5)),
        max_words=int(acceptance_cfg.get("max_words", 10)),
        exclude=exclude,
    )
    payload = [c.to_dict() for c in candidates]
    (work_dir / "candidates.json").write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )

    for cand in candidates:
        cdir = work_dir / cand.candidate_id
        cdir.mkdir(parents=True, exist_ok=True)
        (cdir / "round-00.txt").write_text(cand.sentence, encoding="utf-8")

    print(
        json.dumps(
            {
                "generated": len(candidates),
                "workDir": str(work_dir),
                "excluded": len(exclude),
                "sentenceSource": getattr(llm_client, "source", "offline"),
                "fallbackReason": getattr(llm_client, "fallback_reason", ""),
            }
        )
    )
    return 0 if candidates else 1


def cmd_tts(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    idx = _resolve_candidate_index(args.candidate_index)
    candidates = _load_candidates_file(work_dir)
    if idx >= len(candidates):
        print(json.dumps({"skipped": idx, "reason": "beyond candidate count"}))
        return 0
    cand = candidates[idx]
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    _, tts_engine, *_ = _make_engines(args.mode)

    cdir = work_dir / cand["candidate_id"]
    cdir.mkdir(parents=True, exist_ok=True)
    round_num = args.round
    prev_txt = cdir / (f"round-{round_num - 1:02d}.txt" if round_num > 1 else "round-00.txt")
    text = prev_txt.read_text(encoding="utf-8").strip()

    voice_pool = list(garble_cfg.get("voice_pool", ["en_US-amy-medium"]))
    voices = select_round_voices(voice_pool, int(garble_cfg.get("rounds", 10)), int(cand["seed"]))
    voice = voices[round_num - 1]
    round_seed = derive_seed(int(cand["seed"]), "round", round_num)

    if round_num == 1:
        tts_engine.synthesize(
            str(cand["sentence"]),
            voice_pool[0],
            cdir / "clean.wav",
            derive_seed(int(cand["seed"]), "clean_tts"),
        )

    out_wav = cdir / f"round-{round_num:02d}-tts.wav"
    tts_engine.synthesize(text, voice, out_wav, derive_seed(round_seed, "tts"))
    (cdir / f"round-{round_num:02d}-tts.json").write_text(
        json.dumps({"round": round_num, "voice": voice, "inputText": text}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({"candidate": cand["candidate_id"], "round": round_num, "voice": voice}))
    return 0


def cmd_degrade(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    idx = _resolve_candidate_index(args.candidate_index)
    candidates = _load_candidates_file(work_dir)
    if idx >= len(candidates):
        return 0
    cand = candidates[idx]
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    _, _, degrader, *_ = _make_engines(args.mode)

    cdir = work_dir / cand["candidate_id"]
    round_num = args.round
    round_seed = derive_seed(int(cand["seed"]), "round", round_num)
    settings = build_round_degradation(garble_cfg, round_num, round_seed)
    opus_cfg = dict(garble_cfg.get("opus", {}))
    opus_bitrate = int(opus_cfg.get("bitrate_kbps", 14))
    opus_sr = int(opus_cfg.get("sample_rate", 16000))

    if round_num == 1 and (cdir / "clean.wav").exists():
        degrader.encode_clean(
            cdir / "clean.wav",
            cdir / "clean.opus",
            opus_bitrate_kbps=max(16, opus_bitrate),
            opus_sample_rate=opus_sr,
        )

    degrader.degrade(
        input_wav=cdir / f"round-{round_num:02d}-tts.wav",
        output_wav=cdir / f"round-{round_num:02d}.wav",
        output_opus=cdir / f"round-{round_num:02d}.opus",
        settings=settings,
        seed=derive_seed(round_seed, "degrade"),
        opus_bitrate_kbps=opus_bitrate,
        opus_sample_rate=opus_sr,
    )
    (cdir / f"round-{round_num:02d}-degrade.json").write_text(
        json.dumps(asdict(settings), indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({"candidate": cand["candidate_id"], "round": round_num}))
    return 0


def cmd_stt(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    idx = _resolve_candidate_index(args.candidate_index)
    candidates = _load_candidates_file(work_dir)
    if idx >= len(candidates):
        return 0
    cand = candidates[idx]
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    blocklist = load_blocklist()
    _, _, _, stt_engine, *_ = _make_engines(args.mode)

    cdir = work_dir / cand["candidate_id"]
    round_num = args.round
    round_seed = derive_seed(int(cand["seed"]), "round", round_num)
    stt_model = select_stt_model(round_num, round_seed, garble_cfg.get("stt_tiny_prob"))
    prev_txt = cdir / (f"round-{round_num - 1:02d}.txt" if round_num > 1 else "round-00.txt")
    prev_text = prev_txt.read_text(encoding="utf-8").strip()

    def transcribe(model: str) -> str:
        return stt_engine.transcribe(
            cdir / f"round-{round_num:02d}.wav",
            model_name=model,
            seed=derive_seed(round_seed, "stt"),
            round_num=round_num,
            source_text=prev_text,
        ).strip() or prev_text

    transcript = transcribe(stt_model)
    # A round the player hears must change a word, so a perfect hearing gets one more listen
    # from the other model before the candidate is lost to the acceptance rule
    acceptance = load_acceptance_config(
        Path(args.acceptance_config) if args.acceptance_config else None
    )
    change_rounds = {int(r) for r in acceptance.get("round_change_rounds", [])}
    if round_num in change_rounds and same_words(prev_text, transcript):
        stt_model = "base" if stt_model == "tiny" else "tiny"
        transcript = transcribe(stt_model)

    blocked = contains_blocked_word(transcript, blocklist)
    (cdir / f"round-{round_num:02d}.txt").write_text(transcript, encoding="utf-8")
    (cdir / f"round-{round_num:02d}-stt.json").write_text(
        json.dumps(
            {
                "round": round_num,
                "stt_model": stt_model,
                "transcript": transcript,
                "blocked_words": blocked,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "candidate": cand["candidate_id"],
                "round": round_num,
                "sttModel": stt_model,
            }
        )
    )
    return 0


def cmd_solver(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    idx = _resolve_candidate_index(args.candidate_index)
    candidates = _load_candidates_file(work_dir)
    if idx >= len(candidates):
        return 0
    cand = candidates[idx]
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    _, _, _, _, transcriber, reconstructor = _make_engines(args.mode)
    if args.reconstructor == "none":
        reconstructor = TranscriptOnlyReconstructor()

    chain = _build_chain_from_stage_files(cand, work_dir, garble_cfg)
    cdir = work_dir / cand["candidate_id"]
    curve = evaluate_candidate(
        chain=chain,
        audio_dir=cdir,
        transcriber=transcriber,
        reconstructor=reconstructor,
        trials=args.trials,
        seed=chain.seed,
    )
    (cdir / "solver.json").write_text(
        json.dumps(
            {
                "candidate_id": curve.candidate_id,
                "scores_by_round": {str(k): v for k, v in curve.scores_by_round.items()},
                "whisper_scores": {str(k): v for k, v in curve.whisper_scores.items()},
                "vosk_scores": {str(k): v for k, v in curve.vosk_scores.items()},
                "trials": curve.trials,
                "reconstructor": getattr(reconstructor, "mode", "unknown"),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "candidate": cand["candidate_id"],
                "curve": curve.scores_by_round,
                "reconstructor": getattr(reconstructor, "mode", "unknown"),
                "fallbackReason": getattr(reconstructor, "fallback_reason", ""),
            }
        )
    )
    return 0


def _candidate_line(ev: EvaluatedCandidate) -> dict[str, Any]:
    """One candidate's curve and failed checks, compact enough for a Job's log tail."""
    return {
        "candidate": ev.chain.candidate_id,
        "words": len(ev.chain.original_sentence.split()),
        "curve": {r: round(ev.curve.scores_by_round.get(r, 0.0), 2) for r in PLAYABLE_ROUNDS_ORDER},
        "failed": [k for k, ok in ev.acceptance.checks.items() if not ok],
        "unchanged": [int(s.split()[1]) for s in ev.acceptance.reasons
                      if s.endswith("unchanged from input")],
    }


def cmd_select_publish(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    publish_dir = Path(args.publish_dir)
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    acceptance_cfg = load_acceptance_config(
        Path(args.acceptance_config) if args.acceptance_config else None
    )
    common_words = load_common_words()
    blocklist = load_blocklist()
    candidates = _load_candidates_file(work_dir)

    target_curve = normalize_target_curve(acceptance_cfg.get("target_curve", {}))
    queue_mgr = PuzzleQueueManager(
        publish_dir=publish_dir,
        target_curve=target_curve,
        target_solve_rate=float(acceptance_cfg.get("target_solve_rate", 0.70)),
        buffer_days=int(acceptance_cfg.get("buffer_days", 7)),
    )
    queue_data = queue_mgr.load_queue()
    if queue_data.get("targetCurve"):
        target_curve = normalize_target_curve(queue_data["targetCurve"])

    # A check is read-only: it may run once per scored candidate, so it never recalibrates
    if args.yesterday_solve_rate is not None and not args.check_only:
        target_curve = calibrate_target_curve(
            current_curve=target_curve,
            yesterday_solve_rate=args.yesterday_solve_rate,
            plays_count=args.yesterday_plays,
            target_solve_rate=float(acceptance_cfg.get("target_solve_rate", 0.70)),
            min_plays=int(acceptance_cfg.get("calibration_min_plays", 20)),
            step_rate=float(acceptance_cfg.get("calibration_step_rate", 0.05)),
        )
        queue_data["targetCurve"] = {str(k): v for k, v in target_curve.items()}
        queue_mgr.save_queue(queue_data)

    evaluations: list[EvaluatedCandidate] = []
    solver_modes: dict[str, int] = {}
    fallback_reasons: dict[str, int] = {}  # why Gemini was skipped: fixed messages, no secrets
    for cand in candidates:
        cdir = work_dir / cand["candidate_id"]
        solver_file = cdir / "solver.json"
        if not solver_file.exists():
            continue
        sdata = json.loads(solver_file.read_text(encoding="utf-8"))
        mode_name = str(sdata.get("reconstructor", "unknown"))
        solver_modes[mode_name] = solver_modes.get(mode_name, 0) + 1
        reason = str(sdata.get("fallbackReason") or "")[:120]
        if reason:
            fallback_reasons[reason] = fallback_reasons.get(reason, 0) + 1
        curve = SolverCurve(
            candidate_id=cand["candidate_id"],
            scores_by_round={int(k): float(v) for k, v in sdata["scores_by_round"].items()},
            whisper_scores={int(k): float(v) for k, v in sdata["whisper_scores"].items()},
            vosk_scores={int(k): float(v) for k, v in sdata["vosk_scores"].items()},
            trials=int(sdata["trials"]),
        )
        chain = _build_chain_from_stage_files(cand, work_dir, garble_cfg)
        report = evaluate_acceptance(
            chain=chain,
            curve=curve,
            rules=acceptance_cfg,
            common_words=common_words,
            blocklist=blocklist,
        )
        evaluations.append(
            EvaluatedCandidate(
                chain=chain,
                curve=curve,
                acceptance=report,
                curve_distance=curve_distance(curve.scores_by_round, target_curve),
            )
        )

    passing = rank_passing(evaluations, target_curve)
    if args.check_only:
        # The driver reads this to decide whether to score another candidate; nothing is written
        # to the queue, so a check can run after every candidate
        result = {"scored": len(evaluations), "passing": len(passing),
                  "solverModes": solver_modes, "fallbackReasons": fallback_reasons}
        (work_dir / "select-result.json").write_text(json.dumps(result) + "\n", encoding="utf-8")
        print(json.dumps(result))
        for ev in evaluations[-1:]:
            print(json.dumps(_candidate_line(ev)))
        return 0

    wanted = max(1, args.count)
    ranked = passing[:wanted]
    # Out of tries: the best near-miss (hard checks still pass) fills at most fallback_max days,
    # so a day is never left empty but one run cannot fill the week with near-misses
    fallbacks = []
    if len(ranked) < wanted and args.fallback_max > 0:
        room = min(args.fallback_max, wanted - len(ranked))
        fallbacks = rank_fallback(evaluations, target_curve)[:room]
    if not ranked and not fallbacks:
        # One line per candidate, so the whole report fits in the tail a failed Job keeps
        print(json.dumps({"published": False, "evaluated": len(evaluations),
                          "solverModes": solver_modes, "fallbackReasons": fallback_reasons}))
        for ev in evaluations:
            print(json.dumps(_candidate_line(ev)))
        return 1
    fallback_ids = {ev.chain.candidate_id for ev in fallbacks}
    ranked = ranked + fallbacks

    entries = [
        {
            "candidate": winner.chain.candidate_id,
            "curveDistance": winner.curve_distance,
            "fallback": winner.chain.candidate_id in fallback_ids,
            "failed": [k for k, ok in winner.acceptance.checks.items() if not ok],
            "entry": queue_mgr.enqueue_winner(
                winner=winner,
                source_audio_dir=work_dir / winner.chain.candidate_id,
                start_date_utc=args.date,
            ),
        }
        for winner in ranked
    ]
    print(
        json.dumps(
            {
                "published": True,
                "requested": args.count,
                "publishedCount": len(entries),
                "winners": entries,
                "solverModes": solver_modes,
                "bufferStatus": queue_mgr.buffer_status(args.date),
            },
            indent=2,
        )
    )
    return 0


def cmd_chain(args: argparse.Namespace) -> int:
    work_dir = Path(args.work_dir)
    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    blocklist = load_blocklist()
    _, tts, degrader, stt, *_ = _make_engines(args.mode)

    chain = run_garbling_chain(
        candidate_id=args.candidate_id,
        sentence=args.sentence,
        category=args.category,
        config=garble_cfg,
        seed=args.seed,
        work_dir=work_dir,
        tts=tts,
        degrader=degrader,
        stt=stt,
        blocklist=blocklist,
    )
    print(
        json.dumps(
            {
                "candidateId": chain.candidate_id,
                "playableAudioTotalBytes": chain.playable_audio_total_bytes,
                "safetyPassed": chain.safety_passed,
                "rounds": [
                    {
                        "round": r.round_num,
                        "voice": r.tts_voice,
                        "sttModel": r.stt_model,
                        "audioBytes": r.audio_bytes,
                        "transcript": r.transcript,
                    }
                    for r in chain.rounds
                ],
            },
            indent=2,
        )
    )
    return 0


def cmd_veto(args: argparse.Namespace) -> int:
    queue_mgr = PuzzleQueueManager(
        publish_dir=Path(args.publish_dir),
        puzzles_dir=Path(args.puzzles_dir) if args.puzzles_dir else None,
    )
    try:
        result = queue_mgr.veto_puzzle(args.date, reason=args.reason, today_utc=args.today)
    except ValueError as exc:
        print(json.dumps({"vetoed": False, "error": str(exc)}))
        return 1
    print(json.dumps(result, indent=2))
    return 0


def cmd_run_local(args: argparse.Namespace) -> int:
    out_root = Path(args.out)
    work_dir = out_root / "work"
    publish_dir = out_root / "publish"
    work_dir.mkdir(parents=True, exist_ok=True)
    publish_dir.mkdir(parents=True, exist_ok=True)

    garble_cfg = load_garble_config(Path(args.garble_config) if args.garble_config else None)
    acceptance_cfg = load_acceptance_config(
        Path(args.acceptance_config) if args.acceptance_config else None
    )
    common_words = load_common_words()
    blocklist = load_blocklist()
    llm_client, tts, degrader, stt, transcriber, reconstructor = _make_engines(args.mode)

    candidates = generate_candidates(
        count=args.candidates,
        seed=args.seed,
        common_words=common_words,
        blocklist=blocklist,
        client=llm_client,
        min_words=int(acceptance_cfg.get("min_words", 5)),
        max_words=int(acceptance_cfg.get("max_words", 10)),
    )

    target_curve = normalize_target_curve(acceptance_cfg.get("target_curve", {}))
    evaluations: list[EvaluatedCandidate] = []
    for cand in candidates:
        chain = run_garbling_chain(
            candidate_id=cand.candidate_id,
            sentence=cand.sentence,
            category=cand.category,
            config=garble_cfg,
            seed=cand.seed,
            work_dir=work_dir,
            tts=tts,
            degrader=degrader,
            stt=stt,
            blocklist=blocklist,
        )
        cdir = work_dir / cand.candidate_id
        curve = evaluate_candidate(
            chain=chain,
            audio_dir=cdir,
            transcriber=transcriber,
            reconstructor=reconstructor,
            trials=args.trials,
            seed=cand.seed,
        )
        report = evaluate_acceptance(
            chain=chain,
            curve=curve,
            rules=acceptance_cfg,
            common_words=common_words,
            blocklist=blocklist,
        )
        evaluations.append(
            EvaluatedCandidate(
                chain=chain,
                curve=curve,
                acceptance=report,
                curve_distance=curve_distance(curve.scores_by_round, target_curve),
            )
        )

    winner = select_winner(evaluations, target_curve)
    if winner is None:
        print(
            json.dumps(
                {
                    "ok": False,
                    "candidatesEvaluated": len(evaluations),
                    "rejections": [
                        {
                            "candidate": ev.chain.candidate_id,
                            "sentence": ev.chain.original_sentence,
                            "curve": ev.curve.scores_by_round,
                            "reasons": ev.acceptance.reasons,
                        }
                        for ev in evaluations
                    ],
                },
                indent=2,
            )
        )
        return 1

    queue_mgr = PuzzleQueueManager(
        publish_dir=publish_dir,
        target_curve=target_curve,
        target_solve_rate=float(acceptance_cfg.get("target_solve_rate", 0.70)),
        buffer_days=int(acceptance_cfg.get("buffer_days", 7)),
    )
    entry = queue_mgr.enqueue_winner(
        winner=winner,
        source_audio_dir=work_dir / winner.chain.candidate_id,
        start_date_utc=args.date,
    )
    print(
        json.dumps(
            {
                "ok": True,
                "candidatesEvaluated": len(evaluations),
                "passingCount": sum(1 for e in evaluations if e.acceptance.passed),
                "winner": {
                    "candidateId": winner.chain.candidate_id,
                    "sentence": winner.chain.original_sentence,
                    "category": winner.chain.category,
                    "playableAudioTotalBytes": winner.chain.playable_audio_total_bytes,
                    "curve": {
                        str(r): winner.curve.scores_by_round[r] for r in PLAYABLE_ROUNDS_ORDER
                    },
                    "curveDistance": winner.curve_distance,
                },
                "publishedEntry": entry,
            },
            indent=2,
        )
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="crossed-wires")
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common_stage_args(p: argparse.ArgumentParser) -> None:
        p.add_argument("--work-dir", default="/work")
        p.add_argument("--mode", choices=["mock", "hybrid", "real"], default="real")
        p.add_argument("--garble-config", default=None)
        p.add_argument("--acceptance-config", default=None)

    p_gen = sub.add_parser("sentence-gen")
    add_common_stage_args(p_gen)
    p_gen.add_argument("--candidates", type=int, default=20)
    p_gen.add_argument("--seed", type=int, default=20261204)
    p_gen.add_argument("--exclude-file", default=None, help="already-published sentences")

    p_tts = sub.add_parser("tts")
    add_common_stage_args(p_tts)
    p_tts.add_argument("--round", type=int, required=True)
    p_tts.add_argument("--candidate-index", type=int, default=None)

    p_deg = sub.add_parser("degrade")
    add_common_stage_args(p_deg)
    p_deg.add_argument("--round", type=int, required=True)
    p_deg.add_argument("--candidate-index", type=int, default=None)

    p_stt = sub.add_parser("stt")
    add_common_stage_args(p_stt)
    p_stt.add_argument("--round", type=int, required=True)
    p_stt.add_argument("--candidate-index", type=int, default=None)

    p_sol = sub.add_parser("solver")
    add_common_stage_args(p_sol)
    p_sol.add_argument("--candidate-index", type=int, default=None)
    p_sol.add_argument("--trials", type=int, default=3)
    p_sol.add_argument(
        "--reconstructor",
        choices=["auto", "none"],
        default="auto",
        help="none: score raw transcripts only (no LLM calls)",
    )

    p_sel = sub.add_parser("select-publish")
    add_common_stage_args(p_sel)
    p_sel.add_argument("--publish-dir", default="/work/publish")
    p_sel.add_argument("--date", default=None)
    p_sel.add_argument("--yesterday-solve-rate", type=float, default=None)
    p_sel.add_argument("--yesterday-plays", type=int, default=0)
    p_sel.add_argument("--count", type=int, default=1, help="publish up to N best passing")
    p_sel.add_argument("--check-only", action="store_true",
                       help="count passing candidates into select-result.json; publish nothing")
    p_sel.add_argument("--fallback-max", type=int, default=0,
                       help="if too few pass, publish up to N best near-misses (hard checks pass)")

    p_chain = sub.add_parser("chain")
    add_common_stage_args(p_chain)
    p_chain.add_argument("--candidate-id", default="cand-00")
    p_chain.add_argument("--sentence", required=True)
    p_chain.add_argument("--category", default="Animals")
    p_chain.add_argument("--seed", type=int, default=20261204)

    p_veto = sub.add_parser("veto")
    p_veto.add_argument("--publish-dir", required=True)
    p_veto.add_argument("--date", required=True)
    p_veto.add_argument("--reason", default="manual veto")
    p_veto.add_argument("--puzzles-dir", default=None, help="defaults to <publish-dir>/puzzles")
    p_veto.add_argument("--today", default=None, help="refuse days before this UTC date")

    p_local = sub.add_parser("run-local")
    p_local.add_argument("--out", required=True)
    p_local.add_argument("--mode", choices=["mock", "hybrid", "real"], default="mock")
    p_local.add_argument("--candidates", type=int, default=4)
    p_local.add_argument("--seed", type=int, default=20261204)
    p_local.add_argument("--trials", type=int, default=3)
    p_local.add_argument("--date", default=None)
    p_local.add_argument("--garble-config", default=None)
    p_local.add_argument("--acceptance-config", default=None)

    register_publish_commands(sub)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    dispatch = {
        "sentence-gen": cmd_sentence_gen,
        "tts": cmd_tts,
        "degrade": cmd_degrade,
        "stt": cmd_stt,
        "solver": cmd_solver,
        "select-publish": cmd_select_publish,
        "chain": cmd_chain,
        "veto": cmd_veto,
        "run-local": cmd_run_local,
    }
    handler = dispatch.get(args.command) or args.handler
    return handler(args)


if __name__ == "__main__":
    raise SystemExit(main())
