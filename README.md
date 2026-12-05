<div align="center">

# Crossed Wires

**A daily listening puzzle on a bad phone line.**

[Play today's call → crossed-wires.pages.dev](https://crossed-wires.pages.dev)

</div>

---

Every day, one short sentence is passed through ten rounds of text-to-speech, phone-line noise and speech-to-text, like a game of telephone run by machines. You hear the most garbled version first and type what you think the original sentence was.

- Each wrong guess plays a clearer line and reveals the words you got right, in place.
- After guess 3, the sentence's category appears.
- Reach 90% of the sentence within 6 guesses to win.
- Streaks, stats, a spoiler-free share card, an archive of past calls, and a hard mode with no hints.

## How it's built

| Part | What it does |
|---|---|
| `factory/` | Python content pipeline: sentence generation, the TTS → phone-line degrade → STT chain, scoring, and puzzle selection |
| `images/` | One container per pipeline stage (sentence-gen, tts, degrade, stt, solver, select-publish) |
| `k8s/` | Kubernetes Jobs that run the stages nightly in a k3d cluster from GitHub Actions |
| `game-core/` | Headless TypeScript game engine, with scoring kept byte-for-byte identical to the Python side by shared test vectors |
| `web/` | React + Vite front end: a rotary-phone UI, Opus audio playback, Playwright E2E tests |
| `worker/` | Cloudflare Worker + D1 for anonymous play stats (no IPs or user agents stored) |

**Picking the puzzle.** Each candidate sentence is "played" by a bot panel (Whisper + Vosk transcriptions, then a Gemini reconstruction) over several trials. The sentence whose difficulty curve best matches the target is published. Yesterday's real plays recalibrate the target so the solve rate stays near 70%.

**Scoring.** Guesses ignore case, punctuation and articles, accept UK/US and irregular word forms, and use Double Metaphone for sound-alike matches.

The site is static (Cloudflare Pages) and runs on free tiers. See [ROADMAP.md](ROADMAP.md) for the full milestone history and [docs/PUBLISHING.md](docs/PUBLISHING.md) for deployment.
