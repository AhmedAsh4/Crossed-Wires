export type SttModelName = "tiny" | "base";
export type MatchKind = "exact" | "variant" | "phonetic" | "fuzzy";
export type GamePhase = "idle" | "ringing" | "call" | "won" | "lost";
export type InputMode = "voice" | "typed" | "mixed";
export type ReplayStep = "clean" | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface WordSlot {
  index: number;
  text: string;
  normalized: string;
  isArticle: boolean;
}

export interface DegradationSettings {
  noiseDb: number;
  highpassHz: number;
  lowpassHz: number;
  sampleRate: number;
  codecBitrateKbps: number;
  speedFactor: number;
  pitchSemitones: number;
}

export interface PuzzleRound {
  round: number;
  audioFile: string;
  audioBytes: number;
  transcript: string;
  ttsVoice: string;
  sttModel: SttModelName;
  degradation: DegradationSettings;
}

export interface PuzzleReproducibility {
  seed: number;
  configHash: string;
  configVersion: string;
  ttsEngineVersion: string;
  sttEngineVersion: string;
  degradeEngineVersion: string;
  solverCurve: Record<string, number>;
  generatedAtUtc: string;
}

export interface PuzzleDocument {
  id: string;
  puzzleNumber: number;
  date: string;
  category: string;
  originalSentence: string;
  words: WordSlot[];
  playableRounds: number[];
  cleanAudioFile: string;
  playableAudioTotalBytes: number;
  rounds: PuzzleRound[];
  reproducibility: PuzzleReproducibility;
}

export interface PuzzleIndexEntry {
  date: string;
  puzzleNumber: number;
  puzzlePath: string;
}

export interface PuzzleIndex {
  updatedAtUtc: string;
  puzzles: PuzzleIndexEntry[];
}

export interface MatchDetail {
  originalIndex: number;
  originalWord: string;
  guessIndex: number;
  // 2 when a word split in two ("sand wich") matched as one; the pair starts at guessIndex
  guessSpan: number;
  guessWord: string;
  matchType: MatchKind;
}

export interface ScoreResult {
  score: number;
  pct: number;
  matchedCount: number;
  totalCount: number;
  orderScore: number;
  matchedIndices: number[];
  matches: MatchDetail[];
}

export interface GuessRecord {
  attempt: number;
  round: number;
  guessText: string;
  inputSource: "voice" | "typed";
  pct: number;
  score: number;
  orderScore: number;
  matchedIndices: number[];
}

export interface GameConfigOptions {
  maxGuesses?: number;
  winThresholdPct?: number;
  categoryAfterGuesses?: number;
  hardMode?: boolean;
  isArchive?: boolean;
  revealArticlesOnStart?: boolean;
}

export interface GameState {
  puzzleId: string;
  puzzleDate: string;
  puzzleNumber: number;
  phase: GamePhase;
  audioUnlocked: boolean;
  isPlaying: boolean;
  muted: boolean;
  currentRound: number;
  attemptsUsed: number;
  maxGuesses: number;
  winThresholdPct: number;
  categoryAfterGuesses: number;
  hardMode: boolean;
  isArchive: boolean;
  revealArticlesOnStart: boolean;
  categoryUnlocked: boolean;
  draftGuess: string;
  draftSource: "voice" | "typed";
  revealedWordIndices: number[];
  history: GuessRecord[];
  dialSpinCount: number;
  replayIndex: number | null;
  replaySequence: ReplayStep[];
}

export interface PlayerStats {
  gamesPlayed: number;
  gamesWon: number;
  currentStreak: number;
  maxStreak: number;
  lastCompletedDate: string | null;
  completedDates: string[];
  guessDistribution: Record<string, number>;
}

export interface AnonymousStatsPayload {
  puzzleDate: string;
  puzzleNumber: number;
  attemptsUsed: number;
  won: boolean;
  attemptScores: number[];
  inputMode: InputMode;
  hardMode: boolean;
  isArchive: boolean;
  clientVersion: string;
}
