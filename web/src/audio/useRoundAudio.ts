import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getCurrentReplayStep,
  type GameState,
  type PuzzleDocument,
} from "@crossed-wires/game-core";

export interface UseRoundAudioOptions {
  puzzle: PuzzleDocument | null;
  puzzleBaseUrl: string;
  state: GameState | null;
  onSetPlaying: (playing: boolean) => void;
  onAdvanceReplay: () => void;
}

export interface RoundAudioController {
  progress: number;
  duration: number;
  audioError: string | null;
  replayCurrentTrack: () => void;
  seekToFraction: (fraction: number) => void;
}

export function resolveActiveAudioFile(
  state: GameState | null,
  puzzle: PuzzleDocument | null
): string | null {
  if (!state || !puzzle) return null;
  if (state.phase === "call") {
    return `round-${String(state.currentRound).padStart(2, "0")}.opus`;
  }
  if (state.phase === "won" || state.phase === "lost") {
    const step = getCurrentReplayStep(state);
    if (step === null || step === "clean") {
      return puzzle.cleanAudioFile;
    }
    return `round-${String(step).padStart(2, "0")}.opus`;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
}

export function useRoundAudio({
  puzzle,
  puzzleBaseUrl,
  state,
  onSetPlaying,
  onAdvanceReplay,
}: UseRoundAudioOptions): RoundAudioController {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedSrcRef = useRef<string>("");
  const delayTimerRef = useRef<number | null>(null);
  const prevDialSpinRef = useRef<number>(0);

  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);

  const onSetPlayingRef = useRef(onSetPlaying);
  const onAdvanceReplayRef = useRef(onAdvanceReplay);
  onSetPlayingRef.current = onSetPlaying;
  onAdvanceReplayRef.current = onAdvanceReplay;

  const activeFile = useMemo(() => resolveActiveAudioFile(state, puzzle), [state, puzzle]);
  const activeSrc = activeFile ? `${puzzleBaseUrl}${activeFile}` : null;

  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audioRef.current = audio;

    const handleTimeUpdate = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        setProgress(Math.min(1, Math.max(0, audio.currentTime / audio.duration)));
      }
    };

    const handleEnded = () => {
      setProgress(1);
      const current = stateRef.current;
      if (
        current &&
        (current.phase === "won" || current.phase === "lost") &&
        current.replayIndex !== null
      ) {
        onAdvanceReplayRef.current();
      } else {
        onSetPlayingRef.current(false);
      }
    };

    const handleError = () => {
      setAudioError("Audio unavailable");
      onSetPlayingRef.current(false);
    };

    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("error", handleError);

    return () => {
      if (delayTimerRef.current !== null) {
        window.clearTimeout(delayTimerRef.current);
      }
      audio.pause();
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("error", handleError);
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !state) return;
    audio.muted = state.muted;
  }, [state?.muted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }

    if (!state || !state.audioUnlocked || !activeSrc) {
      audio.pause();
      loadedSrcRef.current = "";
      setProgress(0);
      setDuration(0);
      return;
    }

    const srcChanged = loadedSrcRef.current !== activeSrc;
    if (srcChanged) {
      loadedSrcRef.current = activeSrc;
      setProgress(0);
      setAudioError(null);
      audio.src = activeSrc;
      if (typeof audio.load === "function") {
        audio.load();
      }
    }

    if (!state.isPlaying) {
      audio.pause();
      prevDialSpinRef.current = state.dialSpinCount;
      return;
    }

    const dialJustSpun =
      state.phase === "call" && state.dialSpinCount > prevDialSpinRef.current;
    prevDialSpinRef.current = state.dialSpinCount;

    const startPlayback = () => {
      const result = audio.play();
      if (result && typeof result.catch === "function") {
        result.catch(() => {
          onSetPlayingRef.current(false);
        });
      }
    };

    if (dialJustSpun && !prefersReducedMotion()) {
      delayTimerRef.current = window.setTimeout(startPlayback, 420);
    } else {
      startPlayback();
    }
  }, [
    activeSrc,
    state?.audioUnlocked,
    state?.isPlaying,
    state?.phase,
    state?.dialSpinCount,
    state?.replayIndex,
  ]);

  const replayCurrentTrack = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !activeSrc) return;
    setAudioError(null);
    setProgress(0);
    try {
      audio.currentTime = 0;
    } catch {
      // Ignore if media metadata not loaded yet
    }
    onSetPlayingRef.current(true);
    const result = audio.play();
    if (result && typeof result.catch === "function") {
      result.catch(() => {
        onSetPlayingRef.current(false);
      });
    }
  }, [activeSrc]);

  const seekToFraction = useCallback((fraction: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const clamped = Math.min(0.99, Math.max(0, fraction));
    audio.currentTime = clamped * audio.duration;
    setProgress(clamped);
  }, []);

  return {
    progress,
    duration,
    audioError,
    replayCurrentTrack,
    seekToFraction,
  };
}
