# Crossed Wires — Project Roadmap

This roadmap organizes the 7 milestones from [Broken Telephone Daily Spec.md](Broken%20Telephone%20Daily%20Spec.md) across 3 execution phases.

---

## Phase 1 — Building the Logic *(Done)*

**Goal:** Prove and verify all core mechanics, deterministic audio/STT pipelines, solver-bot evaluation, k3s orchestration manifests, and the headless client game engine — before touching UI styling or production deployment.

- **Milestone 1: Garbling Chain Prototype**
  - Deterministic 10-round `TTS -> degrade -> STT` pipeline configured via YAML + SHA-256 derived seeds.
  - Phone-line audio degradation (`ffmpeg` + `sox` with pure-`ffmpeg` fallback) and VoIP Opus export keeping playable rounds (10 down to 5) strictly `< 300 KB` (`307,200` bytes).
  - Whole-word offensive content blocklist check after every STT round.
  - 6 stage Dockerfiles (`images/*`) and 1-candidate local `docker-compose.yml`.
- **Milestone 2: Measuring & Selection**
  - Canonical scoring engine: case/punctuation stripping, article ignoring (`a`, `an`, `the`), UK/US & morphological/irregular word variants, Double Metaphone phonetic matching, 1-to-1 greedy alignment, and word-order tiebreaker.
  - LLM + offline sentence generator with common-word, length (5–10 words), proper-name, and blocklist filters.
  - Solver panel combining Whisper `small` + Vosk transcriptions with 1 batched Gemini reconstruction call per trial across 3 trials (6 playable rounds: 10 down to 5).
  - Acceptance rules engine, RMSE target-curve winner selection, nightly 70% solve-rate curve calibration, 7-day UTC puzzle buffer, and manual veto shifting CLI.
- **Milestone 3: Content Factory k3s Orchestration**
  - Kubernetes manifests under `k8s/` (`Namespace`, `ResourceQuota`/`LimitRange`, `ConfigMap`, `Secret` template, `local-path` `PVC`, `Indexed` batch Jobs sized for 4 concurrent pods within 16 GB RAM, `select-publish` Job).
  - `k8s/driver.py` stage orchestration script with `--dry-run` YAML rendering and validation.
- **Milestone 4 (Logic Layer): Headless TypeScript Game Engine (`game-core/`)**
  - Byte-for-byte TypeScript scoring parity with Python (locked by shared golden test vectors).
  - Pure reducer state machine (`idle -> ringing -> call -> won | lost`, audio gated behind Start tap, rounds `10 -> 5`, category hint after guess 3, 90% win threshold, dial-spin counter, `clean` + `1..10` replay sequence, hard mode, archive mode).
  - UTC daily calendar resolver, `localStorage` streak & mid-call resume persistence (archive streak isolation), spoiler-free emoji share formatter, and anonymous telemetry builder (with `> 100,000`/day 1-in-10 sampling). A browser STT adapter interface was also built here; the web client no longer uses it (see Phase 2).

---

## Phase 2 — Revamping the UI *(Done)*

**Goal:** Redesign and build the static frontend experience on top of `game-core/`.

- **Milestone 4 (UI/UX) + Stretch UI**
  - Redesigned vintage rotary phone interface (`390px` mobile-first, centered desktop).
  - Real Opus round playback + waveform visualization, ring/dial-click/hang-up SFX, dial-spin animation, and mute toggle.
  - Typed guess line: word blanks filled in sentence order, first-hit marks in the guess ledger, and repeat guesses refused without costing an attempt. Browser microphone capture and in-browser Whisper STT were built, then removed: guessing is typed only, the page never requests the microphone (`Permissions-Policy: microphone=()`), and telemetry always reports `inputMode: "typed"`.
  - How-to-Play, Stats/Streaks, Share Result, and Archive Mode + Hard Mode views, clean reveal captions, `prefers-reduced-motion`, WCAG 2.2 Level AA compliance, `< 2s` mobile TTI, and headless browser E2E verification.

---

## Phase 3 — Publishing *(Built; launch setup pending)*

**Goal:** Automate nightly puzzle generation, tune difficulty with real plays, and launch at `$0` hosting cost.

Setup steps and the zero-billing checklist: [docs/PUBLISHING.md](docs/PUBLISHING.md).

- **Milestones 5, 6 & 7: CI/CD, Tuning, Launch & Stretch Infrastructure**
  - **Done:** GitHub Actions CI (`ci.yml`). It runs:
    - factory `ruff` + `pytest`;
    - game-core with the parity vectors;
    - web unit tests, build and Playwright E2E;
    - Worker tests;
    - a `kind` integration run of all six stage images, with every stage output verified.
  - **Done:** GHCR image publishing (`publish-images.yml`).
  - **Done:** nightly real-mode `k3d` factory (`nightly-factory.yml`). Features:
    - free-tier Gemini budget shared across pods;
    - per-date seeds and calibration from yesterday's plays;
    - schema-validated sync and a commit to `master`;
    - `factory-alert` issues on failure.
  - **Done:** manual veto (`veto-puzzle.yml`).
  - **Done:** blind tuning harness. It has a hidden `?preview=1` mode with a "Copy tuning line" button, plus the `tune-log` and `tune-report` commands (creator vs bots, RMSE, recommended threshold changes).
  - **Done:** Cloudflare Pages headers (CSP, `microphone=()`, cache rules). Also the Worker + D1 anonymous stats, with:
    - strict schema validation;
    - an origin allowlist;
    - no IP or user-agent storage;
    - a write budget that samples past 80% and stops past 95% of the free tier.
  - **Done:** fire-and-forget web telemetry, and the unlisted `/ops` page.
  - **Done (stretch):** Argo Workflows DAG (`k8s/argo/`) with structural tests; the driver stays the publishing path.
  - **Pending (manual):** connect Pages, create D1 and deploy the Worker, make the GHCR packages public, add the `GEMINI_API_KEY` secret, run the first backfill, then 2–4 weeks of blind tuning before launch.
