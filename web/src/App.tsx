import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { BrowserSttAdapter } from "@crossed-wires/game-core";
import { AudioDeck } from "./components/AudioDeck";
import { ArchiveDialog } from "./components/ArchiveDialog";
import { CallLedger } from "./components/CallLedger";
import { GuessBar } from "./components/GuessBar";
import { Header } from "./components/Header";
import { HowToPlayDialog } from "./components/HowToPlayDialog";
import { ResultView } from "./components/ResultView";
import { RotaryPhone3D } from "./components/RotaryPhone3D";
import { StatsDialog } from "./components/StatsDialog";
import { WordSlots } from "./components/WordSlots";
import { useGameSession } from "./hooks/useGameSession";

export interface AppProps {
  sttAdapter?: BrowserSttAdapter;
}

const JOLT_KEYFRAMES: Keyframe[] = [
  { transform: "translateX(0)" },
  { transform: "translateX(-6px) rotate(-0.4deg)" },
  { transform: "translateX(5px) rotate(0.3deg)" },
  { transform: "translateX(-3px)" },
  { transform: "translateX(0)" },
];
const JOLT_MS = 320;

function formatCallDate(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function prefersReducedMotion(): boolean {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export function App({ sttAdapter }: AppProps) {
  const session = useGameSession(sttAdapter);
  const [helpOpen, setHelpOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const slipRef = useRef<HTMLElement | null>(null);

  const { state, bundle, togglePlay, replayRound } = session;
  const anyModalOpen = helpOpen || statsOpen || archiveOpen;

  useEffect(() => {
    if (!state || !bundle) return;
    const puzzle = bundle.puzzle;
    if (state.phase === "idle") {
      setAnnouncement(`Call #${puzzle.puzzleNumber} is ready.`);
    } else if (state.phase === "ringing") {
      setAnnouncement("The phone is ringing.");
    } else if (state.phase === "call") {
      const guessNum = Math.min(state.attemptsUsed + 1, state.maxGuesses);
      const hintNote = state.categoryUnlocked ? ` Category: ${puzzle.category}.` : "";
      setAnnouncement(
        `Round ${state.currentRound} ${state.isPlaying ? "playing" : "paused"}, guess ${guessNum} of ${state.maxGuesses}.${hintNote}`
      );
    } else if (state.phase === "won") {
      setAnnouncement(
        `Line cleared in ${state.attemptsUsed} ${state.attemptsUsed === 1 ? "guess" : "guesses"}. ${puzzle.originalSentence}`
      );
    } else if (state.phase === "lost") {
      setAnnouncement(`The line went dead. ${puzzle.originalSentence}`);
    }
  }, [
    state?.phase,
    state?.currentRound,
    state?.isPlaying,
    state?.attemptsUsed,
    state?.categoryUnlocked,
    bundle,
  ]);

  useEffect(() => {
    if (session.micError) {
      setAnnouncement(session.micError);
    } else if (session.micState === "recording") {
      setAnnouncement("Recording your guess.");
    } else if (session.micState === "transcribing") {
      setAnnouncement("Transcribing your guess.");
    }
  }, [session.micState, session.micError]);

  // A missed guess jolts the slip, like a fist on the table
  // Only a new miss jolts it; a resumed mid-call reload does not
  const attemptsUsed = state?.attemptsUsed ?? 0;
  const inCall = state?.phase === "call";
  const seenAttemptsRef = useRef<number | null>(null);
  useEffect(() => {
    const previous = seenAttemptsRef.current;
    seenAttemptsRef.current = attemptsUsed;
    const slip = slipRef.current;
    if (!inCall || previous === null || attemptsUsed <= previous || !slip) return;
    if (typeof slip.animate !== "function" || prefersReducedMotion()) return;
    slip.animate(JOLT_KEYFRAMES, { duration: JOLT_MS, easing: "ease-out" });
  }, [attemptsUsed, inCall]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (anyModalOpen || !state) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const isInteractive =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON" ||
        target?.isContentEditable;
      if (isInteractive) return;

      if (
        event.code === "Space" &&
        (state.phase === "call" || state.phase === "won" || state.phase === "lost")
      ) {
        event.preventDefault();
        togglePlay();
      } else if (event.key.toLowerCase() === "r" && state.phase === "call") {
        event.preventDefault();
        replayRound();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [anyModalOpen, state, togglePlay, replayRound]);

  const statusText = useMemo(() => announcement, [announcement]);

  const phase = state?.phase ?? "loading";
  const isDone = state?.phase === "won" || state?.phase === "lost";
  const lastWinAttempts = state?.phase === "won" ? state.attemptsUsed : null;
  const guessDisplay = state ? Math.min(state.attemptsUsed + 1, state.maxGuesses) : 1;
  const isReady = !session.loading && !session.loadError && state && bundle;

  const callMeta = bundle ? (
    <p className="slip-meta tabular">
      <span>Call no. {bundle.puzzle.puzzleNumber}</span>
      <span>{formatCallDate(bundle.puzzle.date)}</span>
    </p>
  ) : null;

  return (
    <div className={`room is-${phase}`}>
      <section className="room-scene" aria-label="Rotary telephone stage">
        {isReady ? (
          <RotaryPhone3D
            phase={state.phase}
            attemptsUsed={state.attemptsUsed}
            maxGuesses={state.maxGuesses}
            dialSpinCount={state.dialSpinCount}
            onStartCall={session.startCall}
            onPickUp={session.pickUp}
          />
        ) : null}
        <div className="scene-vignette" aria-hidden="true" />
      </section>

      <div className="room-hud">
        <Header
          muted={state?.muted ?? false}
          onToggleMute={session.toggleMute}
          onOpenArchive={() => setArchiveOpen(true)}
          onOpenStats={() => setStatsOpen(true)}
          onOpenHelp={() => setHelpOpen(true)}
        />

        {bundle?.isArchive ? (
          <div className="archive-bar">
            <span className="archive-bar-label tabular">
              Archive #{bundle.puzzle.puzzleNumber}
            </span>
            <button
              type="button"
              className="quiet-btn"
              onClick={() => {
                void session.selectPuzzleDate(bundle.dailyEntry.date);
              }}
            >
              <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>Back to today</span>
            </button>
          </div>
        ) : null}

        <p className="sr-only" role="status" aria-live="polite">
          {statusText}
        </p>

        <main className="room-main">
          <section
            ref={slipRef}
            key={isDone ? "done" : phase}
            className={`slip is-${phase}`}
            aria-label="Call console"
          >
            {session.loading ? (
              <p className="slip-head">Connecting the line</p>
            ) : !isReady ? (
              <>
                <p className="slip-head">Line unavailable</p>
                <button type="button" className="stamp-btn" onClick={session.retryLoad}>
                  Try again
                </button>
              </>
            ) : (
              <>
                {state.phase === "idle" ? (
                  <>
                    {callMeta}
                    <h2 className="slip-head">Someone&apos;s calling. The line is terrible.</h2>
                    <p className="slip-body">
                      Work out what they said. You get {state.maxGuesses} guesses, and each
                      miss plays a cleaner line.
                    </p>
                    <button type="button" className="stamp-btn" onClick={session.startCall}>
                      {bundle.isArchive ? "Start archive call" : "Start today's call"}
                    </button>
                  </>
                ) : null}

                {state.phase === "ringing" ? (
                  <>
                    {callMeta}
                    <h2 className="slip-head">It&apos;s for you</h2>
                    <button type="button" className="stamp-btn" onClick={session.pickUp}>
                      Pick up
                    </button>
                  </>
                ) : null}

                {state.phase === "call" ? (
                  <>
                    <p className="slip-meta tabular">
                      <span>Round {state.currentRound}</span>
                      <span aria-hidden="true">
                        Guess {guessDisplay} of {state.maxGuesses}
                      </span>
                    </p>
                    <AudioDeck
                      currentRound={state.currentRound}
                      isPlaying={state.isPlaying}
                      progress={session.audio.progress}
                      onTogglePlay={session.togglePlay}
                      onReplay={session.replayRound}
                      onSeek={session.audio.seekToFraction}
                    />
                    <WordSlots state={state} puzzle={bundle.puzzle} />
                    <CallLedger history={state.history} />
                    <GuessBar
                      value={state.draftGuess}
                      micSupported={session.micSupported}
                      micState={session.micState}
                      sttProgress={session.sttProgress}
                      onChange={session.setDraftGuess}
                      onSubmit={session.submitGuess}
                      onToggleMic={() => {
                        void session.toggleMicRecording();
                      }}
                    />
                  </>
                ) : null}

                {isDone ? (
                  <ResultView
                    state={state}
                    puzzle={bundle.puzzle}
                    onTogglePlay={session.togglePlay}
                    onStartChainReplay={session.startChainReplay}
                    onStopChainReplay={session.stopChainReplay}
                    onAdvanceChainReplay={session.advanceChainReplay}
                    onJumpToReplayStep={session.jumpToReplayStep}
                    onAnnounce={setAnnouncement}
                  />
                ) : null}
              </>
            )}
          </section>
        </main>
      </div>

      <HowToPlayDialog
        open={helpOpen}
        hardMode={state?.hardMode ?? false}
        hardModeLocked={Boolean(state && (state.attemptsUsed > 0 || isDone))}
        onToggleHardMode={session.toggleHardMode}
        onClose={() => setHelpOpen(false)}
      />

      <StatsDialog
        open={statsOpen}
        stats={session.stats}
        lastWinAttempts={lastWinAttempts}
        onClose={() => setStatsOpen(false)}
      />

      {bundle ? (
        <ArchiveDialog
          open={archiveOpen}
          dailyEntry={bundle.dailyEntry}
          archiveEntries={bundle.archiveEntries}
          activeDate={bundle.activeEntry.date}
          onSelectDate={(dateStr) => {
            void session.selectPuzzleDate(dateStr);
          }}
          onClose={() => setArchiveOpen(false)}
        />
      ) : null}
    </div>
  );
}

export default App;
