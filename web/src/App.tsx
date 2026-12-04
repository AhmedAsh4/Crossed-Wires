import { useEffect, useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { BrowserSttAdapter } from "@crossed-wires/game-core";
import { AudioDeck } from "./components/AudioDeck";
import { ArchiveDialog } from "./components/ArchiveDialog";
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

export function App({ sttAdapter }: AppProps) {
  const session = useGameSession(sttAdapter);
  const [helpOpen, setHelpOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");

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

  const isDone = state?.phase === "won" || state?.phase === "lost";
  const lastWinAttempts = state?.phase === "won" ? state.attemptsUsed : null;
  const guessDisplay = state
    ? isDone
      ? state.attemptsUsed
      : Math.min(state.attemptsUsed + 1, state.maxGuesses)
    : 1;

  return (
    <div className="desk-stage">
      <div className="app-shell">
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
              className="archive-return-btn"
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

        <main className="call-main">
          {session.loading ? (
            <div className="state-panel">
              <p className="state-title">Connecting line…</p>
            </div>
          ) : session.loadError || !state || !bundle ? (
            <div className="state-panel">
              <p className="state-title">Line unavailable</p>
              <button type="button" className="primary-btn" onClick={session.retryLoad}>
                Try again
              </button>
            </div>
          ) : (
            <>
              <section
                className={`phone-viewport${isDone ? " is-done" : ""}`}
                aria-label="Rotary telephone stage"
              >
                <RotaryPhone3D
                  phase={state.phase}
                  attemptsUsed={state.attemptsUsed}
                  maxGuesses={state.maxGuesses}
                  dialSpinCount={state.dialSpinCount}
                  onStartCall={session.startCall}
                  onPickUp={session.pickUp}
                />
                <div className="phone-vignette" aria-hidden="true" />
                {state.phase === "call" ? (
                  <div className="phone-readout-bar" aria-hidden="true">
                    <span className="phone-readout-pill">
                      Guess {guessDisplay}/{state.maxGuesses}
                    </span>
                    <span className="phone-readout-pill is-live">
                      Round {state.currentRound}
                    </span>
                  </div>
                ) : null}
              </section>

              <section className="console-column" aria-label="Call console">
                {state.phase === "idle" ? (
                  <>
                    <h2 className="idle-headline">
                      Someone&apos;s calling. The line is terrible.
                    </h2>
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={session.startCall}
                    >
                      {bundle.isArchive ? "Start archive call" : "Start today's call"}
                    </button>
                  </>
                ) : null}

                {state.phase === "ringing" ? (
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={session.pickUp}
                  >
                    Pick up
                  </button>
                ) : null}

                {state.phase === "call" ? (
                  <>
                    <AudioDeck
                      currentRound={state.currentRound}
                      isPlaying={state.isPlaying}
                      progress={session.audio.progress}
                      onTogglePlay={session.togglePlay}
                      onReplay={session.replayRound}
                      onSeek={session.audio.seekToFraction}
                    />
                    <WordSlots state={state} puzzle={bundle.puzzle} />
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
              </section>
            </>
          )}
        </main>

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
    </div>
  );
}

export default App;
