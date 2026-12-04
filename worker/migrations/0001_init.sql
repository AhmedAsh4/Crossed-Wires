-- Crossed Wires anonymous stats: aggregates only. No event rows, no IP, no user agent,
-- no guess text. Idempotent: safe to apply more than once.

-- One row per puzzle day and archive flag. Score sums carry each game's last score
-- forward to round 5, so average score for a round = score_rN / plays.
CREATE TABLE IF NOT EXISTS daily_stats (
  puzzle_date TEXT NOT NULL,
  is_archive INTEGER NOT NULL CHECK (is_archive IN (0, 1)),
  plays INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  hard_plays INTEGER NOT NULL DEFAULT 0,
  score_r10 INTEGER NOT NULL DEFAULT 0,
  score_r9 INTEGER NOT NULL DEFAULT 0,
  score_r8 INTEGER NOT NULL DEFAULT 0,
  score_r7 INTEGER NOT NULL DEFAULT 0,
  score_r6 INTEGER NOT NULL DEFAULT 0,
  score_r5 INTEGER NOT NULL DEFAULT 0,
  won_in_1 INTEGER NOT NULL DEFAULT 0,
  won_in_2 INTEGER NOT NULL DEFAULT 0,
  won_in_3 INTEGER NOT NULL DEFAULT 0,
  won_in_4 INTEGER NOT NULL DEFAULT 0,
  won_in_5 INTEGER NOT NULL DEFAULT 0,
  won_in_6 INTEGER NOT NULL DEFAULT 0,
  lost INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (puzzle_date, is_archive)
) WITHOUT ROWID;

-- Rows written per UTC day, for the free-tier guardrail (100,000 rows written/day).
CREATE TABLE IF NOT EXISTS write_budget (
  day TEXT PRIMARY KEY,
  writes INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
