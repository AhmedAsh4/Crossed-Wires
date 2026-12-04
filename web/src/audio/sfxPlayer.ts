export type SfxName = "ring" | "pickup" | "dial-click" | "hang-up";

const SFX_PATHS: Record<SfxName, string> = {
  ring: "sfx/ring.opus",
  pickup: "sfx/pickup.opus",
  "dial-click": "sfx/dial-click.opus",
  "hang-up": "sfx/hang-up.opus",
};

/** One ring cycle and its two bell strikes, in seconds, measured from sfx/ring.opus.
 * The 3D phone shakes on the same windows, so both read from here. */
export const RING_PERIOD_S = 3.6;
export const RING_STRIKES: ReadonlyArray<readonly [number, number]> = [
  [0.02, 0.68],
  [0.72, 1.47],
];
const SYNTH_LOOKAHEAD_MS = 250;

function getAssetBase(): string {
  const base = import.meta.env.BASE_URL ?? "/";
  return base.endsWith("/") ? base : `${base}/`;
}

export class SfxPlayer {
  private ctx: AudioContext | null = null;
  private buffers = new Map<SfxName, AudioBuffer>();
  private loadingStarted = false;
  private unlocked = false;
  private muted = false;
  private ringSource: AudioBufferSourceNode | null = null;
  private ringTimer: number | null = null;
  private ringing = false;
  // Audio-clock time the ring began; late decodes and unmutes join this cycle
  private ringStartAt: number | null = null;
  private synthCycle = -1;
  // Every synthesized strike goes through this, so stopping cuts strikes booked ahead
  private ringBus: GainNode | null = null;

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopRingAudio();
    } else if (this.ringing && this.unlocked) {
      this.startRingAudio();
    }
  }

  isUnlocked(): boolean {
    return this.unlocked;
  }

  unlock(): void {
    this.unlocked = true;
    const AudioCtx =
      typeof window !== "undefined"
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx) return;

    try {
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      if (!this.loadingStarted) {
        this.loadingStarted = true;
        void this.preloadAll();
      }
    } catch {
      this.ctx = null;
    }
  }

  startRing(): void {
    this.ringing = true;
    this.ringStartAt = this.ctx ? this.ctx.currentTime : null;
    if (!this.unlocked || this.muted) return;
    this.startRingAudio();
  }

  stopRing(): void {
    this.ringing = false;
    this.ringStartAt = null;
    this.stopRingAudio();
  }

  playPickup(): void {
    this.playOneShot("pickup");
  }

  playDialClick(): void {
    this.playOneShot("dial-click");
  }

  playHangUp(): void {
    this.playOneShot("hang-up");
  }

  dispose(): void {
    this.stopRing();
    if (this.ctx && typeof this.ctx.close === "function") {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }

  private async preloadAll(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const base = getAssetBase();
    await Promise.all(
      (Object.entries(SFX_PATHS) as Array<[SfxName, string]>).map(async ([name, rel]) => {
        try {
          const res = await fetch(`${base}${rel}`);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await ctx.decodeAudioData(arr);
          this.buffers.set(name, buf);
          if (name === "ring" && this.ringing && !this.muted && !this.ringSource) {
            this.startRingAudio();
          }
        } catch {
          // Graceful fallback to synthesized Web Audio tones when Opus decoding is unavailable
        }
      })
    );
  }

  private startRingAudio(): void {
    this.stopRingAudio();
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.ringStartAt === null) this.ringStartAt = ctx.currentTime;
    const elapsed = Math.max(0, ctx.currentTime - this.ringStartAt);
    const buf = this.buffers.get("ring");
    if (buf) {
      try {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        // Loop on the exact period the phone animates to, not the file's padded length
        src.loopStart = 0;
        src.loopEnd = Math.min(RING_PERIOD_S, buf.duration);
        const gain = ctx.createGain();
        gain.gain.value = 0.55;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0, elapsed % RING_PERIOD_S);
        this.ringSource = src;
        return;
      } catch {
        // Fallback below
      }
    }
    try {
      this.ringBus = ctx.createGain();
      this.ringBus.connect(ctx.destination);
    } catch {
      return;
    }
    this.synthCycle = Math.floor(elapsed / RING_PERIOD_S) - 1;
    this.scheduleSynthRing();
    this.ringTimer = window.setInterval(() => {
      if (this.ringing && !this.muted) {
        this.scheduleSynthRing();
      }
    }, SYNTH_LOOKAHEAD_MS);
  }

  // Schedules synthesized strikes for the current and next cycle on the ring clock
  private scheduleSynthRing(): void {
    const ctx = this.ctx;
    if (!ctx || this.ringStartAt === null) return;
    const upcoming = Math.floor((ctx.currentTime - this.ringStartAt) / RING_PERIOD_S) + 1;
    for (let k = this.synthCycle + 1; k <= upcoming; k += 1) {
      this.playRingStrikes(ctx, this.ringStartAt + k * RING_PERIOD_S);
    }
    this.synthCycle = Math.max(this.synthCycle, upcoming);
  }

  private stopRingAudio(): void {
    if (this.ringSource) {
      try {
        this.ringSource.stop();
        this.ringSource.disconnect();
      } catch {
        // Already stopped
      }
      this.ringSource = null;
    }
    if (this.ringTimer !== null) {
      window.clearInterval(this.ringTimer);
      this.ringTimer = null;
    }
    if (this.ringBus) {
      this.ringBus.disconnect();
      this.ringBus = null;
    }
  }

  private playOneShot(name: SfxName): void {
    if (!this.unlocked || this.muted || !this.ctx) return;
    const buf = this.buffers.get(name);
    if (buf) {
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const gain = this.ctx.createGain();
        gain.gain.value = 0.65;
        src.connect(gain);
        gain.connect(this.ctx.destination);
        src.start();
        return;
      } catch {
        // Fallback to gentle Web Audio transient
      }
    }
    this.playToneFallback(name);
  }

  private playRingStrikes(ctx: AudioContext, cycleStart: number): void {
    const bus = this.ringBus;
    if (!bus) return;
    try {
      for (const [strikeStart, strikeEnd] of RING_STRIKES) {
        let step = 0;
        for (let t = strikeStart; t <= strikeEnd; t += 0.025) {
          const hit = cycleStart + t;
          step += 1;
          if (hit < ctx.currentTime) continue;
          const freq = step % 2 === 0 ? 2060 : 2340;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(freq, hit);
          gain.gain.setValueAtTime(0.08, hit);
          gain.gain.exponentialRampToValueAtTime(0.001, hit + 0.055);
          osc.connect(gain);
          gain.connect(bus);
          osc.start(hit);
          osc.stop(hit + 0.06);
        }
      }
    } catch {
      // Ignore Web Audio errors in restricted environments
    }
  }

  private playToneFallback(name: SfxName): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      if (name === "dial-click") {
        for (let i = 0; i < 4; i += 1) {
          const t = now + i * 0.065;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(1250, t);
          gain.gain.setValueAtTime(0.12, t);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.035);
        }
        return;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(name === "pickup" ? 520 : 190, now);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } catch {
      // Ignore Web Audio errors in restricted environments
    }
  }
}
