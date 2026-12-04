# Publishing Crossed Wires

How the daily puzzle gets made, shipped and watched, at a hard $0. Gameplay depends only
on static files: the stats Worker, the factory and Gemini can all be down and players
still get a puzzle with no errors.

```
nightly-factory.yml (02:17 UTC, k3d on a GitHub runner)
  plan → calibrate → 6 stage images (GHCR) → verify + sync → commit to master
                                                                │
Cloudflare Pages builds master ──► static site + puzzles/ ◄─────┘
        │ fire-and-forget POST (optional)
        ▼
Cloudflare Worker + D1 (anonymous aggregates) ──► ops page, next night's calibration
```

## Zero-billing checklist

Work through this once. Every item is a free tier that refuses work instead of charging.

- [ ] **Gemini:** the API key comes from a Google AI Studio project with **no Cloud
      Billing account linked**. With no billing account, over-quota calls get HTTP 429;
      nothing is charged. Never "upgrade" the project.
- [ ] **GitHub:** the repository is public (Actions minutes are free for public repos),
      and the six GHCR packages are public (free storage and pulls).
- [ ] **GitHub default branch is `master`.** Scheduled workflows run only from the
      default branch, and Run workflow buttons only list workflows that exist there. If
      the default is anything else, the nightly never fires.
- [ ] **Cloudflare:** Pages Free and Workers Free with D1 Free. Do not add a payment
      method or subscribe to Workers Paid. On the free plan, requests past the daily
      limit are refused, not billed.
- [ ] `worker/wrangler.toml` keeps `WRITE_BUDGET_PER_DAY = "80000"`, below D1 Free's
      100,000 rows written per day.
- [ ] No other paid service is wired in: no analytics, no error tracker, no CDN add-on.

## Secrets and variables (GitHub → Settings → Secrets and variables → Actions)

| Name | Kind | Used by | Value |
|---|---|---|---|
| `GEMINI_API_KEY` | secret | nightly-factory | Free-tier AI Studio key (see checklist) |
| `STATS_API_URL` | variable | nightly-factory, site-check | `https://crossed-wires-stats.<you>.workers.dev`, or unset |
| `SITE_URL` | variable | site-check | `https://crossed-wires.pages.dev`, or unset until launch |

Only the nightly's "Require the key" and "Run the factory" steps receive the key. The
driver hands it to a per-run Kubernetes Secret on stdin, so it never appears in a
manifest, an argument list or a log. The client sends it in the `x-goog-api-key` header,
never in a URL. Error messages are scrubbed of URLs, keys and request bodies, and the
failure issue carries only the run link, a stage name and the buffer size.

### Gemini free tier and the nightly budget

The free tier for `gemini-2.5-flash` was cut sharply in late 2025. The sources below put
it at roughly **5 requests per minute and about 20 requests per day** per project. Google
changes these limits without notice, so every limit the factory uses is an environment
setting, not a constant:

| Setting | Default | Meaning |
|---|---|---|
| `CW_GEMINI_DAILY_BUDGET` (`--gemini-budget`) | 19 | Calls one nightly run may make (one spare under 20/day) |
| `CW_GEMINI_RPM` (`--gemini-rpm`) | 5 | Spacing between calls |
| `CW_GEMINI_MODEL` (`--gemini-model`) | `gemini-2.5-flash` | Model name |

Every pod in a run shares one budget through a lock-file ledger on the shared volume.
Sentence generation spends 1 call. The solver gets `(budget − 1) // candidates` trials
per candidate: with 18 candidates that is 1 trial each (18 calls), and the run lands at
19. With 20 or more candidates there is no room left, so the solver uses its
transcript-only reconstructor, which makes no Gemini calls. A 429 or an outage makes
each stage fall back the same way (offline sentence bank, transcript-only solving).
Every puzzle still has to pass the schema, the audio budget and the solver-curve
acceptance rules before `sync-publish` lets it into the repo. A run that produces
nothing valid fails loudly; it never publishes anyway.

Free-tier prompts may be used by Google to improve its products. The factory sends only
generated sentences and machine transcripts, never player data.

Sources:
[rapidevelopers: Gemini 2.5 Flash limits](https://www.rapidevelopers.com/ai-api-limits-performance-matrix/gemini-2-5-flash),
[imisofts: Gemini API free tier limits](https://imisofts.com/blog/gemini-api-free-tier-limits/),
[aifreeapi: Google Gemini API free tier](https://www.aifreeapi.com/en/posts/google-gemini-api-free-tier),
[aipromptshub: Gemini API free tier rate limits](https://aipromptshub.co/blog/gemini-api-free-tier-rate-limits).

## Stage images on GHCR

`publish-images.yml` builds `images/<stage>/Dockerfile` for all six stages and pushes
`ghcr.io/<owner>/crossed-wires/<stage>` with `:sha-<commit>` and `:latest` tags. It runs
on pushes to master that touch `factory/` or `images/`, or by hand (Actions → Publish
stage images → Run workflow).

After the first run, make each package public, because k3d pulls without credentials:
GitHub → your profile → Packages → `crossed-wires/<stage>` → Package settings →
Change visibility → Public. Repeat for all six.

## Cloudflare Pages (the game)

Workers & Pages → Create → Pages → Connect to Git → pick this repository, then:

| Setting | Value |
|---|---|
| Production branch | `master` |
| Root directory | *(repository root)* |
| Build command | `npm --prefix game-core ci && npm --prefix game-core run build && npm --prefix web ci && npm --prefix web run build` |
| Build output directory | `web/dist` |
| Environment variables | `NODE_VERSION=24`; `VITE_STATS_API_URL=https://crossed-wires-stats.<you>.workers.dev` (leave unset to ship with stats off) |

`web/public/_headers` becomes `dist/_headers`. At build time the stats origin is written
into the CSP's `connect-src`. With no stats URL it stays `'self'`. The file sets:

- **CSP:** self only, no inline script, `frame-ancestors 'none'`. `Permissions-Policy`
  includes `microphone=()`; the game never asks for the microphone.
- **`/assets/*` and `/sfx/*`:** `immutable`, one year. Vite content-hashes asset names.
  The SFX `.opus` files never change.
- **`/puzzles/index.json`:** `max-age=60, must-revalidate`.
- **`/puzzles/<date>/*`, including the round `.opus` files:** `max-age=300,
  must-revalidate`. This is a deliberate deviation from "immutable `.opus`". A veto
  rewrites a day's folder in place (see below), so an immutable year-long cache would
  keep serving the vetoed audio.

Pages rebuilds on every push to master, including the nightly's commit. Commits made
with `GITHUB_TOKEN` do not start other workflows, so the nightly does not set off CI.
Pages uses its own Git integration and builds anyway.

## Stats Worker + D1 (optional)

```powershell
cd worker
npm ci
npx --yes wrangler@4 login
npx --yes wrangler@4 d1 create crossed-wires-stats
```

1. Paste the printed `database_id` into `worker/wrangler.toml`.
2. Set `ALLOWED_ORIGINS` there to your Pages origin, for example
   `https://crossed-wires.pages.dev`. Separate several origins with commas.
3. Then run:

```powershell
npm --prefix worker run migrate:remote
npm --prefix worker run deploy
```

Migrations are idempotent (`CREATE … IF NOT EXISTS`), so re-running them is safe.
Then set `VITE_STATS_API_URL` on Pages (and redeploy), and set `STATS_API_URL` as an
Actions variable so the nightly can calibrate.

What the Worker does:

- **`POST /api/stats`:**
  - Accepts one completion per puzzle per browser, validated field by field against
    `shared/schemas/stats.schema.json`.
  - Bodies over 2 KB are cut off while streaming.
  - Only allowlisted origins are accepted.
  - It stores aggregates only: no IP, user agent, guess text, name or account.
- **Write guardrail:** each event writes 2 rows.
  - Past 80% of the daily budget it keeps 1 event in 10 and weights it ×10.
  - Past 95% it stops writing and still answers `202`.
  - D1 errors also answer `202`, so a client never sees an error.
- **`GET /api/stats/summary` and `GET /api/stats/daily?date=YYYY-MM-DD`:** public
  aggregates, cached for 5 minutes.

The client sends `text/plain` with `keepalive`, so there is no CORS preflight, and it
never waits for or reports the result. `inputMode` is always `"typed"`: voice input was
removed, and the field is kept so the schema stays stable.

## First run and backfill

1. Rehearse with no quota spent: Actions → Nightly factory → Run workflow with
   `mode=mock`, `dry_run=true`. Everything runs and validates; nothing is committed.
2. Fill the buffer: run it with `mode=real`, `backfill_days=7`. One night's Gemini
   budget covers one run. If fewer than 7 candidates pass acceptance, the run publishes
   what passed and the next nights top the buffer up (each publishes the 7-day deficit).
3. From then on the cron runs nightly in `real` mode.

Puzzle numbers continue from #1 (2026-12-03) and #2 (2026-12-04). `sync-publish`
refuses any export that drops, renumbers or reorders a published day.

## When the nightly fails

The `alert` job opens an issue labelled `factory-alert`, or comments on the open one.
The issue has the run link, the failed stage and how many days of fresh puzzles are
left. At 0 days the site does not break: it replays the newest earlier puzzle under
archive rules (no streak, no stats), and the ops page shows "Repeat in play".

Re-run from Actions once the cause is fixed. `backfill_days` catches up several days at
once.

## When the live site breaks

`site-check.yml` runs daily at 05:47 UTC (and by hand). It fetches `SITE_URL`, the live
`/puzzles/index.json` and today's puzzle file. If any is missing it opens an issue
labelled `site-alert`, or comments on the open one. The stats Worker is checked too, but
only as a warning, since play never depends on it. With `SITE_URL` unset the check does
nothing.

There is no client-side error tracker, on purpose: it would need a paid service or
would send player data. Billing is capped by the zero-billing checklist above, so there
is no cost spike to watch for.

## Backups and rollback

- **Puzzles and the queue** live in git. To undo a bad nightly, `git revert` its commit
  and push; Pages rebuilds from master.
- **The site:** Workers & Pages → the project → Deployments → pick an earlier build →
  Rollback. This is instant and does not touch git, so fix master before the next push.
- **The stats Worker:** `npx --yes wrangler@4 rollback` from `worker/` restores the
  previous deployment.
- **D1:** Time Travel can restore the database to a point in the recent past
  (`npx --yes wrangler@4 d1 time-travel restore crossed-wires-stats --timestamp=<ISO>`).
  Check the retention window on your plan; the Free plan keeps about 7 days. The data
  is anonymous aggregates only, so losing it costs calibration history, not player data.
- **Player progress and stats** live in each browser's local storage. There is nothing
  server-side to back up or restore.

## Privacy page

`web/public/privacy.html` is linked from How to play. Before launch, replace
`CONTACT_EMAIL_PLACEHOLDER` (twice) with a real contact address. Keep the page in step
with `shared/schemas/stats.schema.json` and the localStorage keys if either changes.

## Blind tuning (2–4 weeks before launch)

Play queued puzzles without seeing them first:

1. Open `https://<site>/?preview=1&date=YYYY-MM-DD`. Preview plays under archive rules:
   no save, no streak, no stats, no telemetry. The sentence stays hidden until the call
   ends.
2. On the result page press **Copy tuning line**, then log it:

   ```powershell
   .\.venv\Scripts\crossed-wires.exe tune-log --entry '<pasted JSON>'
   ```

   Entries go to `tuning/creator-log.jsonl`, which is gitignored.
3. Compare against the bots:

   ```powershell
   .\.venv\Scripts\crossed-wires.exe tune-report --out tuning/report.md
   ```

   The report covers creator vs bot score by round (10 → 5), easy/hard agreement and
   RMSE, plus recommended changes to the acceptance thresholds and garble settings.

Without `preview=1`, a future date is refused and today's puzzle loads instead.

## Veto

Actions → Veto puzzle → Run workflow with the date and a reason. It runs
`crossed-wires veto`, validates the queue and commits to master. It shares a
concurrency group with the nightly, so the two never write the queue at once.

The vetoed day is removed and every later queued day moves up one day and one number.
Only today or later can be vetoed. **Vetoing today** gives the next puzzle today's date
and id. Saved games match on id plus the puzzle's seed (`puzzleKey` in game-core), so
nobody resumes the vetoed game on the new puzzle, or sees the new sentence revealed.
Anyone who already finished starts the replacement fresh. Their earlier result stays in
their stats, and a second completion that day is not sent to the stats Worker. Prefer
vetoing future days. After a
veto the change reaches players within about 5 minutes (the puzzle cache), plus the
Pages build.

## Ops page

`https://<site>/ops` (or `?ops=1`), unlisted and `noindex`. It shows:

- solve rate by day against the 70% target;
- the players' solved-by-round curve against the bots' curve;
- plays per day;
- the 7-day puzzle buffer, with an alert when a repeat is in play.

With no stats URL it still shows the buffer and the bot curve.

## Known limits

- **Future puzzles are public files.** `index.json` lists queued days, and their folders
  are static. A determined player could read ahead. This is accepted: static hosting is
  what keeps gameplay free and unbreakable.
- **Branch protection** on master must let `github-actions[bot]` push, or the nightly
  and veto commits fail. The failure raises an alert.
- **`dry_run` in real mode still spends that day's Gemini quota.** Rehearse in `mock`.
- **Argo** (`k8s/argo/`) is the stretch replacement for `k8s/driver.py`. It has no step
  that seeds the live queue into the run, so use the driver for publishing nights.
- **Sloplint** (`tools/sloplint.mjs`) is vendored from the Hallmark skill under MIT
  (`tools/LICENSE-sloplint`). CI fails the web job on any FAIL or WARN. Re-copy the
  script when the skill updates it.
