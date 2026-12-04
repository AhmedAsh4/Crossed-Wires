type TranscriberFn = (
  input: Float32Array | Blob,
  options?: Record<string, unknown>
) => Promise<{ text?: string }>;

interface LoadMessage {
  id: number;
  type: "load";
  modelId: string;
  device: "webgpu" | "wasm";
}

interface TranscribeMessage {
  id: number;
  type: "transcribe";
  audio: Float32Array;
}

type WorkerRequest = LoadMessage | TranscribeMessage;

let transcriber: TranscriberFn | null = null;
const fileProgress = new Map<string, number>();

function postWorkerMessage(payload: unknown): void {
  (globalThis as unknown as { postMessage: (msg: unknown) => void }).postMessage(payload);
}

function handleProgress(info: {
  status?: string;
  file?: string;
  progress?: number;
}): void {
  if (typeof info.progress !== "number") return;
  const key = info.file || "model";
  fileProgress.set(key, Math.min(100, Math.max(0, info.progress)));
  let sum = 0;
  for (const val of fileProgress.values()) sum += val;
  const avg = Math.round(sum / Math.max(1, fileProgress.size));
  postWorkerMessage({ type: "progress", progress: avg });
}

async function initPipeline(modelId: string, device: "webgpu" | "wasm"): Promise<TranscriberFn> {
  const mod = (await import("@huggingface/transformers")) as unknown as {
    env: { allowLocalModels: boolean };
    pipeline: (
      task: string,
      model: string,
      options?: Record<string, unknown>
    ) => Promise<TranscriberFn>;
  };

  mod.env.allowLocalModels = false;

  const dtypeCandidates: Array<Record<string, string> | string | undefined> =
    device === "webgpu"
      ? [{ encoder_model: "fp16", decoder_model_merged: "q4" }, "q8", undefined]
      : [{ encoder_model: "q8", decoder_model_merged: "q4" }, "q8", undefined];

  let lastError: unknown = null;
  for (const dtype of dtypeCandidates) {
    try {
      const opts: Record<string, unknown> = {
        device,
        progress_callback: handleProgress,
      };
      if (dtype !== undefined) {
        opts.dtype = dtype;
      }
      return await mod.pipeline("automatic-speech-recognition", modelId, opts);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to load Whisper model");
}

globalThis.addEventListener("message", (event: Event) => {
  const msg = (event as MessageEvent<WorkerRequest>).data;
  if (!msg) return;

  if (msg.type === "load") {
    void (async () => {
      try {
        fileProgress.clear();
        transcriber = await initPipeline(msg.modelId, msg.device);
        postWorkerMessage({ type: "progress", progress: 100 });
        postWorkerMessage({ id: msg.id, ok: true });
      } catch (err) {
        transcriber = null;
        postWorkerMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : "Whisper worker load failed",
        });
      }
    })();
    return;
  }

  if (msg.type === "transcribe") {
    void (async () => {
      try {
        if (!transcriber) {
          throw new Error("Whisper pipeline not initialized");
        }
        const output = await transcriber(msg.audio, {
          max_new_tokens: 48,
          return_timestamps: false,
          condition_on_prev_tokens: false,
        });
        postWorkerMessage({ id: msg.id, ok: true, text: (output?.text ?? "").trim() });
      } catch (err) {
        postWorkerMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : "Transcription failed",
        });
      }
    })();
  }
});
