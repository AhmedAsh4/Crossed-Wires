import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { doubleMetaphone, scoreGuess } from "../src/index.js";

interface MetaphoneCase {
  word: string;
  expected: [string, string];
}

interface ScoringCase {
  name: string;
  original: string;
  guess: string;
  expected: {
    score: number;
    pct: number;
    matchedCount: number;
    totalCount: number;
    orderScore: number;
    matchedIndices: number[];
  };
}

interface GoldenVectors {
  metaphoneCases: MetaphoneCase[];
  scoringCases: ScoringCase[];
}

const here = dirname(fileURLToPath(import.meta.url));
const vectorsPath = resolve(here, "../../shared/test-vectors/scoring-vectors.json");
const vectors = JSON.parse(readFileSync(vectorsPath, "utf-8")) as GoldenVectors;

describe("Python <-> TypeScript scoring parity", () => {
  it("matches every Double Metaphone golden test vector", () => {
    expect(vectors.metaphoneCases.length).toBeGreaterThanOrEqual(25);
    for (const c of vectors.metaphoneCases) {
      expect(doubleMetaphone(c.word), `metaphone(${c.word})`).toEqual(c.expected);
    }
  });

  it("matches every canonical scoring golden test vector", () => {
    expect(vectors.scoringCases.length).toBeGreaterThanOrEqual(20);
    for (const c of vectors.scoringCases) {
      const actual = scoreGuess(c.original, c.guess);
      expect(actual.score, `${c.name}.score`).toBe(c.expected.score);
      expect(actual.pct, `${c.name}.pct`).toBe(c.expected.pct);
      expect(actual.matchedCount, `${c.name}.matchedCount`).toBe(c.expected.matchedCount);
      expect(actual.totalCount, `${c.name}.totalCount`).toBe(c.expected.totalCount);
      expect(actual.orderScore, `${c.name}.orderScore`).toBe(c.expected.orderScore);
      expect(actual.matchedIndices, `${c.name}.matchedIndices`).toEqual(
        c.expected.matchedIndices
      );
    }
  });

  it("uses orderScore strictly as a tiebreaker", () => {
    const orig = "Two small frogs jumped over clean water.";
    const inOrder = scoreGuess(orig, "two small frogs jumped over clean water");
    const reversed = scoreGuess(orig, "water clean over jumped frogs small two");

    expect(inOrder.score).toBe(1);
    expect(reversed.score).toBe(1);
    expect(inOrder.pct).toBe(100);
    expect(reversed.pct).toBe(100);
    expect(inOrder.orderScore).toBeGreaterThan(reversed.orderScore);
  });
});
