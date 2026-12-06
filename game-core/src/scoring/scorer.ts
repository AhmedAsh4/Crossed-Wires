/**
 * Canonical guess scoring engine for Crossed Wires.
 * Mirrored 1-to-1 from `factory/src/crossed_wires/scoring/scorer.py`.
 */

import type { MatchDetail, MatchKind, ScoreResult, WordSlot } from "../types.js";
import { doubleMetaphone } from "./metaphone.js";

export const ARTICLES = new Set(["a", "an", "the"]);

const UK_US_MAP: Record<string, string> = {
  neighbour: "neighbor",
  neighbours: "neighbors",
  colour: "color",
  colours: "colors",
  flavour: "flavor",
  flavours: "flavors",
  favour: "favor",
  favours: "favors",
  favourite: "favorite",
  favourites: "favorites",
  harbour: "harbor",
  harbours: "harbors",
  humour: "humor",
  labour: "labor",
  odour: "odor",
  rumour: "rumor",
  honour: "honor",
  honours: "honors",
  centre: "center",
  centres: "centers",
  theatre: "theater",
  theatres: "theaters",
  metre: "meter",
  metres: "meters",
  litre: "liter",
  litres: "liters",
  fibre: "fiber",
  grey: "gray",
  tyre: "tire",
  tyres: "tires",
  plough: "plow",
  cheque: "check",
  doughnut: "donut",
  doughnuts: "donuts",
  pyjamas: "pajamas",
  catalogue: "catalog",
  dialogue: "dialog",
  travelling: "traveling",
  travelled: "traveled",
  cancelled: "canceled",
  cancelling: "canceling",
  labelled: "labeled",
  labelling: "labeling",
  practise: "practice",
  defence: "defense",
  offence: "offense",
  licence: "license",
  aeroplane: "airplane",
  biscuit: "biscuit",
  mum: "mom",
};

const IRREGULAR_LEMMAS: Record<string, string> = {
  children: "child",
  men: "man",
  women: "woman",
  mice: "mouse",
  geese: "goose",
  teeth: "tooth",
  feet: "foot",
  people: "person",
  leaves: "leaf",
  knives: "knife",
  wolves: "wolf",
  loaves: "loaf",
  shelves: "shelf",
  halves: "half",
  calves: "calf",
  thieves: "thief",
  wives: "wife",
  lives: "life",
  buses: "bus",
  potatoes: "potato",
  tomatoes: "tomato",
  heroes: "hero",
  echoes: "echo",
  ate: "eat",
  eaten: "eat",
  eating: "eat",
  began: "begin",
  begun: "begin",
  beginning: "begin",
  bit: "bite",
  bitten: "bite",
  blew: "blow",
  blown: "blow",
  broke: "break",
  broken: "break",
  brought: "bring",
  built: "build",
  bought: "buy",
  caught: "catch",
  chose: "choose",
  chosen: "choose",
  came: "come",
  cut: "cut",
  cutting: "cut",
  did: "do",
  done: "do",
  doing: "do",
  does: "do",
  drew: "draw",
  drawn: "draw",
  drank: "drink",
  drunk: "drink",
  drove: "drive",
  driven: "drive",
  fell: "fall",
  fallen: "fall",
  fed: "feed",
  felt: "feel",
  fought: "fight",
  found: "find",
  flew: "fly",
  flown: "fly",
  forgot: "forget",
  forgotten: "forget",
  froze: "freeze",
  frozen: "freeze",
  gave: "give",
  given: "give",
  went: "go",
  gone: "go",
  going: "go",
  goes: "go",
  grew: "grow",
  grown: "grow",
  had: "have",
  has: "have",
  having: "have",
  heard: "hear",
  hid: "hide",
  hidden: "hide",
  held: "hold",
  kept: "keep",
  knew: "know",
  known: "know",
  led: "lead",
  left: "leave",
  lent: "lend",
  lost: "lose",
  made: "make",
  met: "meet",
  paid: "pay",
  put: "put",
  putting: "put",
  ran: "run",
  running: "run",
  rang: "ring",
  rung: "ring",
  rode: "ride",
  ridden: "ride",
  rose: "rise",
  risen: "rise",
  said: "say",
  saw: "see",
  seen: "see",
  sold: "sell",
  sent: "send",
  shook: "shake",
  shaken: "shake",
  shone: "shine",
  shot: "shoot",
  sang: "sing",
  sung: "sing",
  sank: "sink",
  sunk: "sink",
  sat: "sit",
  sitting: "sit",
  slept: "sleep",
  spoke: "speak",
  spoken: "speak",
  spent: "spend",
  stood: "stand",
  stole: "steal",
  stolen: "steal",
  stealing: "steal",
  swam: "swim",
  swum: "swim",
  swimming: "swim",
  took: "take",
  taken: "take",
  taught: "teach",
  tore: "tear",
  torn: "tear",
  told: "tell",
  thought: "think",
  threw: "throw",
  thrown: "throw",
  understood: "understand",
  woke: "wake",
  woken: "wake",
  wore: "wear",
  worn: "wear",
  won: "win",
  winning: "win",
  wrote: "write",
  written: "write",
  was: "be",
  were: "be",
  been: "be",
  am: "be",
  is: "be",
  are: "be",
};

const SHORT_HOMOPHONE_GROUP: Record<string, string> = {};
[
  ["no", "know"],
  ["to", "too", "two"],
  ["by", "buy", "bye"],
  ["be", "bee"],
  ["hi", "high"],
  ["so", "sew", "sow"],
  ["or", "oar", "ore"],
  ["in", "inn"],
  ["oh", "owe"],
  ["we", "wee"],
  ["ad", "add"],
  ["ax", "axe"],
  ["for", "four", "fore"],
  ["one", "won"],
  ["ate", "eight"],
  ["see", "sea"],
  ["son", "sun"],
  ["eye", "i"],
  ["ant", "aunt"],
  ["our", "hour"],
  ["red", "read"],
  // Longer true homophones whose sound codes are too short, or spellings too far apart, to match
  ["write", "right", "rite"],
  ["wear", "where", "ware"],
  ["would", "wood"],
  ["through", "threw"],
  ["him", "hymn"],
  ["knows", "nose"],
  ["toe", "tow"],
  ["way", "weigh"],
  ["whale", "wail"],
  ["dew", "due"],
  ["suite", "sweet"],
  ["yolk", "yoke"],
].forEach((group, idx) => {
  const tag = `hg_${idx}`;
  for (const w of group) {
    SHORT_HOMOPHONE_GROUP[w] = tag;
  }
});

const NON_S_PLURAL_ENDINGS = ["ss", "us", "is", "as", "os"];
const DOUBLED_CONSONANTS = new Set(["b", "d", "g", "m", "n", "p", "r", "t"]);
const VOWELS = new Set(["a", "e", "i", "o", "u", "y"]);
const SILENT_E_STEMS = [
  "ak",
  "at",
  "av",
  "ic",
  "id",
  "ik",
  "il",
  "im",
  "in",
  "ip",
  "it",
  "iv",
  "iz",
  "ok",
  "ol",
  "om",
  "on",
  "op",
  "ot",
  "ov",
  "uk",
  "ul",
  "um",
  "un",
  "up",
  "ut",
  "uz",
];

function isVowelChar(ch: string): boolean {
  return VOWELS.has(ch);
}

export function normalizeToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function tokenizeWords(text: string): WordSlot[] {
  const rawParts = text
    .trim()
    .split(/[\s-]+/)
    .filter((p) => p.length > 0);
  const slots: WordSlot[] = [];
  for (const raw of rawParts) {
    const norm = normalizeToken(raw);
    if (!norm) continue;
    slots.push({
      index: slots.length,
      text: raw,
      normalized: norm,
      isArticle: ARTICLES.has(norm),
    });
  }
  return slots;
}

function stripPluralAndPossessive(input: string): string {
  let word = UK_US_MAP[input] ?? input;
  const irr = IRREGULAR_LEMMAS[word];
  if (irr !== undefined) return irr;

  if (word.length > 4 && word.endsWith("ies")) {
    return word.slice(0, -3) + "y";
  }
  if (
    word.length > 4 &&
    (word.endsWith("ches") ||
      word.endsWith("shes") ||
      word.endsWith("sses") ||
      word.endsWith("xes") ||
      word.endsWith("zes"))
  ) {
    return word.slice(0, -2);
  }
  if (
    word.length > 3 &&
    word.endsWith("s") &&
    !NON_S_PLURAL_ENDINGS.some((end) => word.endsWith(end))
  ) {
    let trimmed = word.slice(0, -1);
    trimmed = UK_US_MAP[trimmed] ?? trimmed;
    const trimmedIrr = IRREGULAR_LEMMAS[trimmed];
    if (trimmedIrr !== undefined) return trimmedIrr;
    return trimmed;
  }
  return word;
}

export function canonicalLemma(rawWord: string): string {
  let word = normalizeToken(rawWord);
  if (!word) return "";
  word = UK_US_MAP[word] ?? word;
  const irr = IRREGULAR_LEMMAS[word];
  if (irr !== undefined) return irr;

  let base = stripPluralAndPossessive(word);
  if (base !== word) {
    base = UK_US_MAP[base] ?? base;
    const baseIrr = IRREGULAR_LEMMAS[base];
    if (baseIrr !== undefined) return baseIrr;
    return base;
  }

  if (word.length > 4 && word.endsWith("ied")) {
    return word.slice(0, -3) + "y";
  }
  if (word.length > 4 && word.endsWith("ed")) {
    const stem = word.slice(0, -2);
    if (
      stem.length >= 3 &&
      stem.charAt(stem.length - 1) === stem.charAt(stem.length - 2) &&
      DOUBLED_CONSONANTS.has(stem.charAt(stem.length - 1))
    ) {
      return stem.slice(0, -1);
    }
    if (
      stem.length >= 3 &&
      !isVowelChar(stem.charAt(stem.length - 1)) &&
      isVowelChar(stem.charAt(stem.length - 2)) &&
      !isVowelChar(stem.charAt(stem.length - 3)) &&
      !["w", "x", "y"].includes(stem.charAt(stem.length - 1)) &&
      SILENT_E_STEMS.some((end) => stem.endsWith(end))
    ) {
      return stem + "e";
    }
    return stem;
  }

  if (word.length > 5 && word.endsWith("ing")) {
    const stem = word.slice(0, -3);
    if (
      stem.length >= 3 &&
      stem.charAt(stem.length - 1) === stem.charAt(stem.length - 2) &&
      DOUBLED_CONSONANTS.has(stem.charAt(stem.length - 1))
    ) {
      return stem.slice(0, -1);
    }
    if (
      stem.length >= 3 &&
      !isVowelChar(stem.charAt(stem.length - 1)) &&
      isVowelChar(stem.charAt(stem.length - 2)) &&
      !isVowelChar(stem.charAt(stem.length - 3)) &&
      !["w", "x", "y"].includes(stem.charAt(stem.length - 1)) &&
      SILENT_E_STEMS.some((end) => stem.endsWith(end))
    ) {
      return stem + "e";
    }
    return stem;
  }

  return word;
}

export function wordsMatch(origNorm: string, guessNorm: string): MatchKind | null {
  if (!origNorm || !guessNorm) return null;
  if (origNorm === guessNorm) return "exact";

  const origLemma = canonicalLemma(origNorm);
  const guessLemma = canonicalLemma(guessNorm);
  if (origLemma && origLemma === guessLemma) return "variant";

  const g1 = SHORT_HOMOPHONE_GROUP[origNorm];
  const g2 = SHORT_HOMOPHONE_GROUP[guessNorm];
  if (g1 !== undefined && g1 === g2) return "phonetic";

  if (origNorm.length >= 3 && guessNorm.length >= 3) {
    const [p1, s1] = doubleMetaphone(origNorm);
    const [p2, s2] = doubleMetaphone(guessNorm);
    const codes1 = [p1, s1].filter(Boolean);
    const codes2 = new Set([p2, s2].filter(Boolean));
    const overlap = codes1.filter((c) => codes2.has(c));
    if (overlap.some((c) => codeMatches(c, origNorm, guessNorm))) return "phonetic";
    if (overlap.length > 0 && p1 === p2 && s1 === s2 && spelledClose(origNorm, guessNorm)) {
      return "phonetic";
    }

    if (origLemma !== origNorm || guessLemma !== guessNorm) {
      // Same primary code of 3+ letters (neighbours/neighbor). Short codes join unrelated
      // verbs (fell/followed via fall/follow, both FL), and alternate codes are loose
      // (follow's FLF would let "fluff" in)
      const [lp1] = doubleMetaphone(origLemma);
      const [lp2] = doubleMetaphone(guessLemma);
      if (lp1 && lp1 === lp2 && lp1.length >= 3) return "phonetic";
    }
  }

  // Near spellings of longer words: the raw words or their lemmas are at least 75% alike
  if (isFuzzy(origNorm, guessNorm) || isFuzzy(origLemma, guessLemma)) return "fuzzy";

  return null;
}

/**
 * A shared sound code of 3+ letters is enough. A 2-letter code (RT, AL) is shared by many
 * different words (right/red, will/yellow), so the spelling must also be close (knight/night).
 */
function codeMatches(code: string, a: string, b: string): boolean {
  if (code.length >= 3) return true;
  return code.length === 2 && spelledClose(a, b);
}

/** Edits needed are at most half the longer word (2 * edits <= length). */
function spelledClose(a: string, b: string): boolean {
  return 2 * editDistance(a, b) <= Math.max(a.length, b.length);
}

// Three-letter words are left out: one letter apart there is usually a different word (cat, car)
const FUZZY_MIN_LENGTH = 4;

/** At least 75% alike: edits needed are at most a quarter of the longer word (4 * edits <= length). */
function isFuzzy(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < FUZZY_MIN_LENGTH) return false;
  return 4 * editDistance(a, b) <= Math.max(a.length, b.length);
}

/** Letters dropped, added or changed, with two swapped neighbours counting as one edit. */
export function editDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) {
    const row: number[] = [];
    for (let j = 0; j <= b.length; j += 1) {
      if (i === 0 || j === 0) {
        row.push(i + j);
        continue;
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min((rows[i - 1]?.[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (rows[i - 1]?.[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, (rows[i - 2]?.[j - 2] ?? 0) + 1);
      }
      row.push(best);
    }
    rows.push(row);
  }
  return rows[a.length]?.[b.length] ?? 0;
}

const MATCH_PRIORITY: Record<MatchKind, number> = {
  exact: 0,
  variant: 1,
  phonetic: 2,
  fuzzy: 3,
};

// Split-word matches rank after all single-word ones
const JOINED_PRIORITY_OFFSET = 4;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function computeOrderScore(pairs: Array<[number, number]>): number {
  const n = pairs.length;
  if (n === 0) return 0;
  if (n === 1) return 1;
  const ordered = [...pairs].sort((a, b) => a[0] - b[0]);
  const totalPairs = (n * (n - 1)) / 2;
  let concordant = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const pi = ordered[i];
      const pj = ordered[j];
      if (pi && pj && pi[1] < pj[1]) concordant += 1;
    }
  }
  return round6(concordant / totalPairs);
}

/**
 * Python `round()` uses round-half-to-even; match it identically for exact parity.
 */
function pythonRoundInt(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) < 1e-12) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

export function scoreGuess(original: string, guess: string): ScoreResult {
  const origSlots = tokenizeWords(original);
  const guessSlots = tokenizeWords(guess);

  const origContent = origSlots.filter((slot) => !slot.isArticle);
  const guessContent = guessSlots.filter((slot) => !slot.isArticle);

  const totalCount = origContent.length;
  if (totalCount === 0) {
    return {
      score: 0,
      pct: 0,
      matchedCount: 0,
      totalCount: 0,
      orderScore: 0,
      matchedIndices: [],
      matches: [],
    };
  }

  interface CandidateMatch {
    prio: number;
    dist: number;
    origIndex: number;
    guessIndex: number;
    guessSpan: number;
    guessWord: string;
    kind: MatchKind;
    origSlot: WordSlot;
  }

  const candidates: CandidateMatch[] = [];
  origContent.forEach((oSlot, oi) => {
    guessContent.forEach((gSlot, gi) => {
      const kind = wordsMatch(oSlot.normalized, gSlot.normalized);
      if (kind !== null) {
        candidates.push({
          prio: MATCH_PRIORITY[kind],
          dist: Math.abs(oi - gi),
          origIndex: oSlot.index,
          guessIndex: gSlot.index,
          guessSpan: 1,
          guessWord: gSlot.text,
          kind,
          origSlot: oSlot,
        });
      }
      // A word split in two ("sand wich"): the pair, read as one word, can match.
      // Ranked after every single-word match so it never steals a cleaner pairing.
      const next = guessContent[gi + 1];
      if (next && next.index === gSlot.index + 1) {
        const joinedKind = wordsMatch(oSlot.normalized, gSlot.normalized + next.normalized);
        // Spelling only: two words read as one can sound like anything ("fell off" ~ "follow")
        if (joinedKind !== null && joinedKind !== "phonetic") {
          candidates.push({
            prio: MATCH_PRIORITY[joinedKind] + JOINED_PRIORITY_OFFSET,
            dist: Math.abs(oi - gi),
            origIndex: oSlot.index,
            guessIndex: gSlot.index,
            guessSpan: 2,
            guessWord: `${gSlot.text} ${next.text}`,
            kind: joinedKind,
            origSlot: oSlot,
          });
        }
      }
    });
  });

  candidates.sort((a, b) => {
    if (a.prio !== b.prio) return a.prio - b.prio;
    if (a.dist !== b.dist) return a.dist - b.dist;
    if (a.origIndex !== b.origIndex) return a.origIndex - b.origIndex;
    return a.guessIndex - b.guessIndex;
  });

  const usedOrig = new Set<number>();
  const usedGuess = new Set<number>();
  const matches: MatchDetail[] = [];

  for (const c of candidates) {
    const guessIndices = c.guessSpan === 2 ? [c.guessIndex, c.guessIndex + 1] : [c.guessIndex];
    if (usedOrig.has(c.origIndex) || guessIndices.some((gi) => usedGuess.has(gi))) continue;
    usedOrig.add(c.origIndex);
    guessIndices.forEach((gi) => usedGuess.add(gi));
    matches.push({
      originalIndex: c.origSlot.index,
      originalWord: c.origSlot.text,
      guessIndex: c.guessIndex,
      guessSpan: c.guessSpan,
      guessWord: c.guessWord,
      matchType: c.kind,
    });
  }

  matches.sort((a, b) => a.originalIndex - b.originalIndex);
  const matchedCount = matches.length;
  const score = round6(matchedCount / totalCount);
  const pct = pythonRoundInt(score * 100);
  const orderScore = computeOrderScore(
    matches.map((m) => [m.originalIndex, m.guessIndex])
  );

  return {
    score,
    pct,
    matchedCount,
    totalCount,
    orderScore,
    matchedIndices: matches.map((m) => m.originalIndex),
    matches,
  };
}
