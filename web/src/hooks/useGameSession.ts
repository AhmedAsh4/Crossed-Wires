import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildAnonymousResult,
  createInitialState,
  findRepeatedGuess,
  gameReducer,
  loadDayProgress,
  loadStats,
  puzzleKey,
  recordCompletedGame,
  saveDayProgress,
  type AnonymousStatsPayload,
  type GameState,
  type PlayerStats,
  type PuzzleDocument,
  type PuzzleIndexEntry,
} from "@crossed-wires/game-core";
import { loadPreferences, savePreferences } from "../data/preferences";
import { loadPuzzleByDate, type LoadedPuzzleBundle } from "../data/puzzleLoader";
import { sendCompletion } from "../data/telemetry";
import { SfxPlayer } from "../audio/sfxPlayer";
import { useRoundAudio, type RoundAudioController } from "../audio/useRoundAudio";

export interface GameSession {
  loading: boolean;
  loadError: string | null;
  bundle: LoadedPuzzleBundle | null;
  state: GameState | null;
  stats: PlayerStats;
  lastTelemetry: AnonymousStatsPayload | null;
  audio: RoundAudioController;
  startCall: () => void;
  pickUp: () => void;
  togglePlay: () => void;
  replayRound: () => void;
  toggleMute: () => void;
  toggleHardMode: () => void;
  setDraftGuess: (text: string) => void;
  submitGuess: () => void;
  // The earlier attempt the current draft repeats, set when its submit was refused
  repeatAttempt: number | null;
  selectPuzzleDate: (dateStr: string | null) => Promise<void>;
  retryLoad: () => void;
}

const isFinished = (s: GameState | null): boolean => s?.phase === "won" || s?.phase === "lost";

function hydrateState(
  puzzle: PuzzleDocument,
  isArchive: boolean,
  prefs: { muted: boolean; hardMode: boolean },
  isPreview = false
): GameState {
  // The tuning preview always starts clean and never touches saved progress
  const saved = isPreview ? null : loadDayProgress(window.localStorage, puzzle.date);
  if (saved && saved.puzzleId === puzzleKey(puzzle)) {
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
      replayIndex: null,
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

// Unlisted blind-tuning preview: ?preview=1&date=YYYY-MM-DD
function readPreviewParam(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("preview") === "1";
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

export function useGameSession(): GameSession {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<LoadedPuzzleBundle | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [stats, setStats] = useState<PlayerStats>(() => loadStats(window.localStorage));
  const [lastTelemetry, setLastTelemetry] = useState<AnonymousStatsPayload | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [repeatAttempt, setRepeatAttempt] = useState<number | null>(null);

  const sfxRef = useRef<SfxPlayer | null>(null);
  if (!sfxRef.current) {
    sfxRef.current = new SfxPlayer();
  }

  useEffect(() => {
    return () => {
      sfxRef.current?.dispose();
    };
  }, []);

  const loadTargetDate = useCallback(async (requestedDate: string | null) => {
    setLoading(true);
    setLoadError(null);
    sfxRef.current?.stopRing();

    try {
      const loaded = await loadPuzzleByDate(requestedDate, new Date(), readPreviewParam());
      const prefs = loadPreferences();
      sfxRef.current?.setMuted(prefs.muted);
      const initial = hydrateState(loaded.puzzle, loaded.isArchive, prefs, loaded.isPreview);
      setBundle(loaded);
      setState(initial);
      setStats(loadStats(window.localStorage));
      if (initial.phase === "won" || initial.phase === "lost") {
        setLastTelemetry(buildAnonymousResult(initial, loaded.puzzle));
      } else {
        setLastTelemetry(null);
      }
      // A replayed missing day keeps a clean URL so tomorrow's visit opens tomorrow's call
      const pinned = loaded.isPreview || loaded.activeEntry.date !== loaded.dailyEntry.date;
      updateUrlDate(loaded.activeEntry.date, pinned);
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
    const previous = stateRef.current;
    setState(next);
    if (bundleRef.current?.isPreview) {
      // Preview games leave no trace: no saved day, no streak, no stats sent
      if (isFinished(next)) setLastTelemetry(buildAnonymousResult(next, puzzle));
      return;
    }
    saveDayProgress(window.localStorage, next);
    if (isFinished(next)) {
      const updatedStats = recordCompletedGame(window.localStorage, next);
      setStats(updatedStats);
      setLastTelemetry(buildAnonymousResult(next, puzzle));
      // Only the moment the call ends counts; replaying the answer afterwards does not
      if (!isFinished(previous)) sendCompletion(next, puzzle);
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

  const audio = useRoundAudio({
    puzzle: bundle?.puzzle ?? null,
    puzzleBaseUrl: bundle?.puzzleBaseUrl ?? "/",
    state,
    onSetPlaying,
  });

  const startCall = useCallback(() => {
    const sfx = sfxRef.current;
    if (sfx) {
      sfx.unlock();
      sfx.startRing();
    }
    dispatchAction({ type: "START_CALL" });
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
      // After the call, play and pause the clean original sentence
      const unlocked = current.audioUnlocked ? current : { ...current, audioUnlocked: true };
      const next = gameReducer(unlocked, { type: "TOGGLE_PLAY" }, currentBundle.puzzle);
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
      setRepeatAttempt(null);
      dispatchAction({ type: "SET_DRAFT_GUESS", text });
    },
    [dispatchAction]
  );

  const submitGuess = useCallback(() => {
    const current = stateRef.current;
    const currentBundle = bundleRef.current;
    if (!current || !currentBundle) return;
    sfxRef.current?.unlock();
    // A guess already tried would only burn an attempt: point back at it instead
    const repeated = findRepeatedGuess(current.history, current.draftGuess);
    setRepeatAttempt(repeated);
    if (repeated !== null) return;
    const next = gameReducer(current, { type: "SUBMIT_GUESS" }, currentBundle.puzzle);
    if (next === current) return;

    if (next.phase === "won" || next.phase === "lost") {
      sfxRef.current?.playHangUp();
    } else if (next.dialSpinCount > current.dialSpinCount) {
      sfxRef.current?.playDialClick();
    }
    commitState(next, currentBundle.puzzle);
  }, [commitState]);

  const selectPuzzleDate = useCallback(
    async (dateStr: string | null) => {
      await loadTargetDate(dateStr);
    },
    [loadTargetDate]
  );

  const retryLoad = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  return {
    loading,
    loadError,
    bundle,
    state,
    stats,
    lastTelemetry,
    audio,
    startCall,
    pickUp,
    togglePlay,
    replayRound,
    toggleMute,
    toggleHardMode,
    setDraftGuess,
    submitGuess,
    repeatAttempt,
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
