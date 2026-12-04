export interface ActiveRecording {
  stop: () => Promise<Float32Array>;
  cancel: () => void;
}

export function isSpeechCaptureSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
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
    const targetRate = 16000;
    const targetLength = Math.max(1, Math.ceil(decoded.duration * targetRate));
    if (typeof OfflineAudioContext !== "undefined") {
      const offline = new OfflineAudioContext(1, targetLength, targetRate);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    }
    return new Float32Array(decoded.getChannelData(0));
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
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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

  const stopTracks = () => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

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
