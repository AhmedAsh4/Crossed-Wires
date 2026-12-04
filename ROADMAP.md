# Crossed Wires — Project Roadmap

This roadmap organizes the 7 milestones from [Broken Telephone Daily Spec.md](Broken%20Telephone%20Daily%20Spec.md) across 3 execution phases.

---

## Phase 1 — Building the Logic *(Active)*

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
  - UTC daily calendar resolver, `localStorage` streak & mid-call resume persistence (archive streak isolation), spoiler-free emoji share formatter, browser `transformers.js` Whisper STT adapter interface, and anonymous telemetry builder (with `> 100,000`/day 1-in-10 sampling).

---

## Phase 2 — Revamping the UI *(Pending)*

**Goal:** Redesign and build the static frontend experience on top of `game-core/`.

- **Milestone 4 (UI/UX) + Stretch UI**
  - Redesigned vintage rotary phone interface (`390px` mobile-first, centered desktop).
  - Real Opus round playback + waveform visualization, ring/dial-click/hang-up SFX, dial-spin animation, and mute toggle.
  - Live browser microphone capture + Whisper (`WebGPU`/`WASM`) transcription with editable pre-submit transcript and always-ready typed fallback.
  - How-to-Play, Stats/Streaks, Share Result, and Archive Mode + Hard Mode views, clean reveal captions, `prefers-reduced-motion`, WCAG 2.2 Level AA compliance, `< 2s` mobile TTI, and headless browser E2E verification.

---

## Phase 3 — Publishing *(Pending)*

**Goal:** Automate nightly puzzle generation, tune difficulty with real plays, and launch at `$0` hosting cost.

- **Milestones 5, 6 & 7: CI/CD, Tuning, Launch & Stretch Infrastructure**
  - GitHub Actions PR CI (`pytest`, `vitest`, `kind` cluster integration test, headless E2E) and GHCR image publishing.
  - Scheduled nightly `k3d`/k3s factory workflow committing daily puzzles to keep GitHub Actions active, with automatic GitHub Issue alerts on failure.
  - 2–4 week blind pre-launch tuning comparing creator scores against solver bots.
  - Cloudflare Pages static hosting + Cloudflare Worker & D1 anonymous stats ingestion ($0 guardrails, zero billing attached, 1-in-10 sampling past 100k/day), live calibration loop, and operator stats view.
  - Stretch: replace `k8s/driver.py` with Argo Workflows DAG.
