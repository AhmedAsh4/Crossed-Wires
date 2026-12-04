import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildAnonymousResult,
  createInitialState,
  gameReducer,
  loadDayProgress,
  loadStats,
  recordCompletedGame,
  saveDayProgress,
  type AnonymousStatsPayload,
  type BrowserSttAdapter,
  type GameState,
  type PlayerStats,
  type PuzzleDocument,
  type PuzzleIndexEntry,
} from "@crossed-wires/game-core";
import { loadPreferences, savePreferences } from "../data/preferences";
import { loadPuzzleByDate, type LoadedPuzzleBundle } from "../data/puzzleLoader";
import { SfxPlayer } from "../audio/sfxPlayer";
import { createWhisperSttAdapter } from "../audio/sttService";
import { useRoundAudio, type RoundAudioController } from "../audio/useRoundAudio";
import { isSpeechCaptureSupported, startMicCapture, type ActiveRecording } from "../audio/micCapture";

export type MicState = "idle" | "recording" | "transcribing" | "error";

export interface GameSession {
  loading: boolean;
  loadError: string | null;
  bundle: LoadedPuzzleBundle | null;
  state: GameState | null;
  stats: PlayerStats;
  lastTelemetry: AnonymousStatsPayload | null;
  audio: RoundAudioController;
  micSupported: boolean;
  micState: MicState;
  micError: string | null;
  sttStatus: string;
  sttProgress: number | null;
  startCall: () => void;
  pickUp: () => void;
  togglePlay: () => void;
  replayRound: () => void;
  toggleMute: () => void;
  toggleHardMode: () => void;
  setDraftGuess: (text: string) => void;
  submitGuess: () => void;
  toggleMicRecording: () => Promise<void>;
  startChainReplay: () => void;
  stopChainReplay: () => void;
  advanceChainReplay: () => void;
  jumpToReplayStep: (targetIndex: number) => void;
  selectPuzzleDate: (dateStr: string | null) => Promise<void>;
  retryLoad: () => void;
}

function hydrateState(
  puzzle: PuzzleDocument,
  isArchive: boolean,
  prefs: { muted: boolean; hardMode: boolean }
): GameState {
  const saved = loadDayProgress(window.localStorage, puzzle.date);
  if (saved && saved.puzzleId === puzzle.id) {
    const finished = saved.phase === "won" || saved.phase === "lost";
    const safePhase = saved.phase === "ringing" ? "idle" : saved.phase;
    const hardMode =
      safePhase === "idle" && saved.attemptsUsed === 0
        ? prefs.hardMode
        : saved.hardMode;
    return {
      ...saved,
      phase: safePhase,
      hardMode,
      isArchive,
      muted: prefs.muted,
      audioUnlocked: safePhase === "call" ? saved.audioUnlocked : false,
      isPlaying: false,
      replayIndex: finished ? null : saved.replayIndex,
    };
  }
  const fresh = createInitialState(puzzle, {
    hardMode: prefs.hardMode,
    isArchive,
  });
  return {
    ...fresh,
    muted: prefs.muted,
  };
}

function readDateParam(): string | null {
  if (typeof window === "undefined") return null;
  const val = new URLSearchParams(window.location.search).get("date");
  return val && /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : null;
}

function updateUrlDate(dateStr: string | null, isArchive: boolean): void {
  if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") {
    return;
  }
  const url = new URL(window.location.href);
  if (dateStr && isArchive) {
    url.searchParams.set("date", dateStr);
  } else {
    url.searchParams.delete("date");
  }
  window.history.replaceState({}, "", url.toString());
}

export function useGameSession(customSttAdapter?: BrowserSttAdapter): GameSession {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<LoadedPuzzleBundle | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [stats, setStats] = useState<PlayerStats>(() => loadStats(window.localStorage));
  const [lastTelemetry, setLastTelemetry] = useState<AnonymousStatsPayload | null>(null);
  const [micState, setMicState] = useState<MicState>("idle");
  const [micError, setMicError] = useState<string | null>(null);
  const [sttStatus, setSttStatus] = useState<string>("idle");
  const [sttProgress, setSttProgress] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const sfxRef = useRef<SfxPlayer | null>(null);
  if (!sfxRef.current) {
    sfxRef.current = new SfxPlayer();
  }

  const sttRef = useRef<BrowserSttAdapter | null>(null);
  if (!sttRef.current) {
    sttRef.current =
      customSttAdapter ??
      createWhisperSttAdapter((pct) => {
        setSttProgress(pct);
      });
  }
  useEffect(() => {
    if (customSttAdapter) {
      sttRef.current = customSttAdapter;
    }
  }, [customSttAdapter]);

  const preloadTimerRef = useRef<number | null>(null);
  const activeRecordingRef = useRef<ActiveRecording | null>(null);

  useEffect(() => {
    if (!customSttAdapter && isSpeechCaptureSupported()) {
      preloadTimerRef.current = window.setTimeout(() => {
        const adapter = sttRef.current;
        if (adapter && adapter.getStatus() === "idle") {
          setSttStatus("loading");
          void adapter
            .preload()
            .then(() => {
              setSttStatus(adapter.getStatus());
              setSttProgress(null);
            })
            .catch(() => {
              setSttStatus(adapter.getStatus());
              setSttProgress(null);
            });
        }
      }, 900);
    }

    return () => {
      if (preloadTimerRef.current !== null) {
        window.clearTimeout(preloadTimerRef.current);
      }
      activeRecordingRef.current?.cancel();
      sfxRef.current?.dispose();
    };
  }, [customSttAdapter]);

  const loadTargetDate = useCallback(async (requestedDate: string | null) => {
    setLoading(true);
    setLoadError(null);
    activeRecordingRef.current?.cancel();
    activeRecordingRef.current = null;
    setMicState("idle");
    setMicError(null);
    sfxRef.current?.stopRing();

    try {
      const loaded = await loadPuzzleByDate(requestedDate);
      const prefs = loadPreferences();
      sfxRef.current?.setMuted(prefs.muted);
      const initial = hydrateState(loaded.puzzle, loaded.isArchive, prefs);
      setBundle(loaded);
      setState(initial);
      setStats(loadStats(window.localStorage));
      if (initial.phase === "won" || initial.phase === "lost") {
        setLastTelemetry(buildAnonymousResult(initial, loaded.puzzle));
      } else {
        setLastTelemetry(null);
      }
      updateUrlDate(loaded.activeEntry.date, loaded.isArchive);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load daily call");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTargetDate(readDateParam());
  }, [loadTargetDate, reloadNonce]);

  const stateRef = useRef(state);
  const bundleRef = useRef(bundle);
  stateRef.current = state;
  bundleRef.current = bundle;

  const commitState = useCallback((next: GameState, puzzle: PuzzleDocument) => {
    setState(next);
    saveDayProgress(window.localStorage, next);
    if (next.phase === "won" || next.phase === "lost") {
      const updatedStats = recordCompletedGame(window.localStorage, next);
      setStats(updatedStats);
      setLastTelemetry(buildAnonymousResult(next, puzzle));
    }
  }, []);

  const dispatchAction = useCallback(
    (action: Parameters<typeof gameReducer>[1]) => {
      const current = stateRef.current;
      const currentBundle = bundleRef.current;
      if (!current || !currentBundle) return;
      const next = gameReducer(current, action, currentBundle.puzzle);
      if (next !== current) {
        commitState(next, currentBundle.puzzle);
      }
    },
    [commitState]
  );

  const onSetPlaying = useCallback(
    (playing: boolean) => {
      dispatchAction({ type: "SET_PLAYING", playing });
    },
    [dispatchAction]
  );

  const onAdvanceReplay = useCallback(() => {
    dispatchAction({ type: "ADVANCE_CHAIN_REPLAY" });
  }, [dispatchAction]);

  const audio = useRoundAudio({
    puzzle: bundle?.puzzle ?? null,
    puzzleBaseUrl: bundle?.puzzleBaseUrl ?? "/",
    state,
    onSetPlaying,
    onAdvanceReplay,
  });

  const startCall = useCallback(() => {
    const sfx = sfxRef.current;
    if (sfx) {
      sfx.unlock();
      sfx.startRing();
    }
    dispatchAction({ type: "START_CALL" });
    if (preloadTimerRef.current !== null) {
      window.clearTimeout(preloadTimerRef.current);
      preloadTimerRef.current = null;
    }
    const adapter = sttRef.current;
    if (adapter && adapter.getStatus() === "idle") {
      setSttStatus("loading");
      void adapter
        .preload()
        .then(() => {
          setSttStatus(adapter.getStatus());
          setSttProgress(null);
        })
        .catch(() => {
          setSttStatus(adapter.getStatus());
          setSttProgress(null);
        });
    }
  }, [dispatchAction]);

  const pickUp = useCallback(() => {
    const sfx = sfxRef.current;
    if (sfx) {
      sfx.unlock();
      sfx.stopRing();
      sfx.playPickup();
    }
    dispatchAction({ type: "PICK_UP" });
  }, [dispatchAction]);

  const togglePlay = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    if (current.phase === "won" || current.phase === "lost") {
      const unlocked = current.audioUnlocked ? current : { ...current, audioUnlocked: true };
      const action =
        unlocked.replayIndex === null
          ? ({ type: "START_CHAIN_REPLAY" } as const)
          : ({ type: "TOGGLE_PLAY" } as const);
      const next = gameReducer(unlocked, action, currentBundle.puzzle);
      if (next !== current) {
        commitState(next, currentBundle.puzzle);
      }
      return;
    }
    if (!current.audioUnlocked && current.phase === "call") {
      const unlocked: GameState = { ...current, audioUnlocked: true, isPlaying: true };
      commitState(unlocked, currentBundle.puzzle);
      return;
    }
    dispatchAction({ type: "TOGGLE_PLAY" });
  }, [commitState, dispatchAction]);

  const replayRound = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    if (!current.audioUnlocked && current.phase === "call") {
      const unlocked: GameState = { ...current, audioUnlocked: true, isPlaying: true };
      commitState(unlocked, currentBundle.puzzle);
    }
    audio.replayCurrentTrack();
  }, [audio, commitState]);

  const toggleMute = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    const nextMuted = !current.muted;
    sfxRef.current?.setMuted(nextMuted);
    const prefs = loadPreferences();
    savePreferences({ ...prefs, muted: nextMuted });
    dispatchAction({ type: "SET_MUTE", muted: nextMuted });
  }, [dispatchAction]);

  const toggleHardMode = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    if (current.attemptsUsed > 0 || current.phase === "won" || current.phase === "lost") {
      return;
    }
    const nextHard = !current.hardMode;
    const prefs = loadPreferences();
    savePreferences({ ...prefs, hardMode: nextHard });
    const reinit = createInitialState(currentBundle.puzzle, {
      hardMode: nextHard,
      isArchive: current.isArchive,
    });
    const merged: GameState = {
      ...reinit,
      phase: current.phase,
      audioUnlocked: current.audioUnlocked,
      isPlaying: current.isPlaying,
      muted: current.muted,
      draftGuess: current.draftGuess,
      draftSource: current.draftSource,
    };
    commitState(merged, currentBundle.puzzle);
  }, [commitState]);

  const setDraftGuess = useCallback(
    (text: string) => {
      dispatchAction({ type: "SET_DRAFT_GUESS", text });
    },
    [dispatchAction]
  );

  const submitGuess = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    const next = gameReducer(current, { type: "SUBMIT_GUESS" }, currentBundle.puzzle);
    if (next === current) return;

    if (next.phase === "won" || next.phase === "lost") {
      sfxRef.current?.playHangUp();
    } else if (next.dialSpinCount > current.dialSpinCount) {
      sfxRef.current?.playDialClick();
    }
    commitState(next, currentBundle.puzzle);
  }, [commitState]);

  const toggleMicRecording = useCallback(async () => {
    const adapter = sttRef.current;
    const current = stateRef.current;
    if (!adapter || !current || current.phase !== "call") return;

    if (activeRecordingRef.current) {
      const recording = activeRecordingRef.current;
      activeRecordingRef.current = null;
      setMicState("transcribing");
      setMicError(null);
      try {
        const audioSamples = await recording.stop();
        const transcript = await adapter.transcribe(audioSamples);
        setSttStatus(adapter.getStatus());
        if (transcript) {
          dispatchAction({ type: "APPLY_SPEECH_TRANSCRIPT", transcript });
        }
        setMicState("idle");
      } catch (err) {
        setMicError(err instanceof Error ? err.message : "Speech recognition failed");
        setMicState("error");
      }
      return;
    }

    if (customSttAdapter && !isSpeechCaptureSupported()) {
      setMicState("transcribing");
      setMicError(null);
      try {
        const transcript = await adapter.transcribe(new Float32Array([0]));
        setSttStatus(adapter.getStatus());
        if (transcript) {
          dispatchAction({ type: "APPLY_SPEECH_TRANSCRIPT", transcript });
        }
        setMicState("idle");
      } catch (err) {
        setMicError(err instanceof Error ? err.message : "Speech recognition failed");
        setMicState("error");
      }
      return;
    }

    setMicError(null);
    try {
      const recording = await startMicCapture();
      activeRecordingRef.current = recording;
      setMicState("recording");
    } catch (err) {
      setMicError(err instanceof Error ? err.message : "Microphone permission denied");
      setMicState("error");
    }
  }, [customSttAdapter, dispatchAction]);

  const startChainReplay = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    const unlocked = current.audioUnlocked ? current : { ...current, audioUnlocked: true };
    const next = gameReducer(unlocked, { type: "START_CHAIN_REPLAY" }, currentBundle.puzzle);
    if (next !== current) {
      commitState(next, currentBundle.puzzle);
    }
  }, [commitState]);

  const stopChainReplay = useCallback(() => {
    dispatchAction({ type: "STOP_CHAIN_REPLAY" });
  }, [dispatchAction]);

  const advanceChainReplay = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    const unlocked = current.audioUnlocked ? current : { ...current, audioUnlocked: true };
    const next = gameReducer(unlocked, { type: "ADVANCE_CHAIN_REPLAY" }, currentBundle.puzzle);
    if (next !== current) {
      commitState(next, currentBundle.puzzle);
    }
  }, [commitState]);

  const jumpToReplayStep = useCallback(
    (targetIndex: number) => {
      const current = stateRef.current;
      const currentBundle = bundleRef.current;
      if (!current || !currentBundle) return;
      sfxRef.current?.unlock();
      const unlocked = current.audioUnlocked ? current : { ...current, audioUnlocked: true };
      let next = gameReducer(unlocked, { type: "START_CHAIN_REPLAY" }, currentBundle.puzzle);
      const bounded = Math.max(0, Math.min(targetIndex, next.replaySequence.length - 1));
      for (let i = 0; i < bounded; i += 1) {
        next = gameReducer(next, { type: "ADVANCE_CHAIN_REPLAY" }, currentBundle.puzzle);
      }
      commitState(next, currentBundle.puzzle);
    },
    [commitState]
  );

  const selectPuzzleDate = useCallback(
    async (dateStr: string | null) => {
      await loadTargetDate(dateStr);
    },
    [loadTargetDate]
  );

  const retryLoad = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const micSupported = useMemo(
    () => Boolean(customSttAdapter) || isSpeechCaptureSupported(),
    [customSttAdapter]
  );

  return {
    loading,
    loadError,
    bundle,
    state,
    stats,
    lastTelemetry,
    audio,
    micSupported,
    micState,
    micError,
    sttStatus,
    sttProgress,
    startCall,
    pickUp,
    togglePlay,
    replayRound,
    toggleMute,
    toggleHardMode,
    setDraftGuess,
    submitGuess,
    toggleMicRecording,
    startChainReplay,
    stopChainReplay,
    advanceChainReplay,
    jumpToReplayStep,
    selectPuzzleDate,
    retryLoad,
  };
}

export function getArchiveEntryStatus(
  entry: PuzzleIndexEntry
): { label: string; won: boolean } {
  const saved = loadDayProgress(window.localStorage, entry.date);
  if (!saved) return { label: "Play", won: false };
  if (saved.phase === "won") return { label: `${saved.attemptsUsed}/${saved.maxGuesses}`, won: true };
  if (saved.phase === "lost") return { label: `X/${saved.maxGuesses}`, won: false };
  if (saved.attemptsUsed > 0) return { label: "In call", won: false };
  return { label: "Play", won: false };
}
