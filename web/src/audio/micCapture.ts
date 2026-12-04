export interface ActiveRecording {
  stop: () => Promise<Float32Array>;
  cancel: () => void;
}

const TARGET_SAMPLE_RATE = 16000;
const SILENCE_THRESHOLD = 0.012;
const MARGIN_SECONDS = 0.15;
const MAX_DURATION_SECONDS = 12;

export function isSpeechCaptureSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    (typeof AudioContext !== "undefined" || typeof MediaRecorder !== "undefined")
  );
}

/**
 * Trim leading and trailing near-silence and cap clip duration at 12s so on-device Whisper
 * runs on minimal speech frames.
 */
export function trimSilence(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): Float32Array {
  if (samples.length === 0) return samples;

  let firstSpeech = -1;
  let lastSpeech = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i] ?? 0) >= SILENCE_THRESHOLD) {
      if (firstSpeech === -1) firstSpeech = i;
      lastSpeech = i;
    }
  }

  if (firstSpeech === -1 || lastSpeech === -1) {
    const emptyCap = Math.min(samples.length, Math.floor(sampleRate * 0.5));
    return samples.slice(0, emptyCap);
  }

  const margin = Math.floor(sampleRate * MARGIN_SECONDS);
  const start = Math.max(0, firstSpeech - margin);
  const maxSamples = Math.floor(sampleRate * MAX_DURATION_SECONDS);
  const end = Math.min(samples.length, lastSpeech + margin + 1, start + maxSamples);
  return samples.slice(start, end);
}

function downsampleLinear(
  chunks: Float32Array[],
  inputRate: number,
  outputRate: number
): Float32Array {
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.length;
  if (totalLength === 0) return new Float32Array(0);

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  if (inputRate === outputRate) {
    return trimSilence(merged, outputRate);
  }

  const ratio = inputRate / outputRate;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const resampled = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(merged.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const v0 = merged[idx0] ?? 0;
    const v1 = merged[idx1] ?? 0;
    resampled[i] = v0 + (v1 - v0) * frac;
  }
  return trimSilence(resampled, outputRate);
}

async function blobToMono16kFloat32(blob: Blob): Promise<Float32Array> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("Web Audio unavailable");
  }
  const ctx = new AudioCtx();
  try {
    const bytes = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(bytes);
    const targetLength = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
    if (typeof OfflineAudioContext !== "undefined") {
      const offline = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      return trimSilence(new Float32Array(rendered.getChannelData(0)), TARGET_SAMPLE_RATE);
    }
    return downsampleLinear(
      [new Float32Array(decoded.getChannelData(0))],
      decoded.sampleRate,
      TARGET_SAMPLE_RATE
    );
  } finally {
    if (typeof ctx.close === "function") {
      await ctx.close().catch(() => {});
    }
  }
}

export async function startMicCapture(): Promise<ActiveRecording> {
  if (!isSpeechCaptureSupported()) {
    throw new Error("Microphone capture is not supported in this browser");
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const stopTracks = () => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (AudioCtx) {
    try {
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      const chunks: Float32Array[] = [];
      processor.addEventListener("audioprocess", (event) => {
        const input = event.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(input));
      });

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      const teardown = async () => {
        processor.disconnect();
        source.disconnect();
        silentGain.disconnect();
        stopTracks();
        if (typeof ctx.close === "function") {
          await ctx.close().catch(() => {});
        }
      };

      return {
        stop: async () => {
          const sampleRate = ctx.sampleRate || 48000;
          await teardown();
          return downsampleLinear(chunks, sampleRate, TARGET_SAMPLE_RATE);
        },
        cancel: () => {
          void teardown();
        },
      };
    } catch {
      // Fallback to MediaRecorder below
    }
  }

  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType })
    : new MediaRecorder(stream);

  const chunks: BlobPart[] = [];
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  recorder.start();

  return {
    stop: () =>
      new Promise<Float32Array>((resolve, reject) => {
        recorder.addEventListener(
          "stop",
          async () => {
            stopTracks();
            try {
              const blob = new Blob(chunks, {
                type: recorder.mimeType || "audio/webm",
              });
              const pcm = await blobToMono16kFloat32(blob);
              resolve(pcm);
            } catch (err) {
              reject(err);
            }
          },
          { once: true }
        );
        recorder.stop();
      }),
    cancel: () => {
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
      stopTracks();
    },
  };
}
