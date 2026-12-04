import {
  TransformersWhisperAdapter,
  type BrowserSttAdapter,
} from "@crossed-wires/game-core";

type TranscriberFn = (input: Float32Array | Blob) => Promise<{ text?: string }>;

interface WorkerResponse {
  id?: number;
  type?: string;
  ok?: boolean;
  text?: string;
  progress?: number;
  error?: string;
}

export function createWhisperSttAdapter(
  onProgress?: (pct: number | null) => void
): BrowserSttAdapter {
  let workerInstance: Worker | null = null;
  let nextReqId = 1;
  const pending = new Map<
    number,
    { resolve: (value: { text?: string }) => void; reject: (reason?: unknown) => void }
  >();

  const ensureWorker = (): Worker => {
    if (workerInstance) return workerInstance;
    const worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === "progress" && typeof msg.progress === "number") {
        onProgress?.(msg.progress);
        return;
      }
      if (typeof msg.id === "number") {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve({ text: msg.text ?? "" });
        } else {
          entry.reject(new Error(msg.error ?? "Whisper worker error"));
        }
      }
    });
    worker.addEventListener("error", (err) => {
      for (const [, entry] of pending) {
        entry.reject(err);
      }
      pending.clear();
    });
    workerInstance = worker;
    return worker;
  };

  const callWorker = (
    payload: Record<string, unknown>,
    transfer?: Transferable[]
  ): Promise<{ text?: string }> => {
    const worker = ensureWorker();
    const id = nextReqId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      if (transfer && transfer.length > 0) {
        worker.postMessage({ ...payload, id }, transfer);
      } else {
        worker.postMessage({ ...payload, id });
      }
    });
  };

  return new TransformersWhisperAdapter({
    modelId: "onnx-community/whisper-tiny.en",
    importTransformers: async () => {
      if (typeof Worker !== "undefined") {
        return {
          pipeline: async (_task: string, model: string, options?: Record<string, unknown>) => {
            const device = options?.device === "webgpu" ? "webgpu" : "wasm";
            onProgress?.(0);
            await callWorker({ type: "load", modelId: model, device });
            onProgress?.(null);

            return async (input: Float32Array | Blob) => {
              if (input instanceof Float32Array) {
                const copy = new Float32Array(input);
                return callWorker({ type: "transcribe", audio: copy }, [copy.buffer]);
              }
              const bytes = new Float32Array(await input.arrayBuffer());
              return callWorker({ type: "transcribe", audio: bytes }, [bytes.buffer]);
            };
          },
        };
      }

      const mod = (await import("@huggingface/transformers")) as unknown as {
        env: { allowLocalModels: boolean };
        pipeline: (
          task: string,
          model: string,
          options?: Record<string, unknown>
        ) => Promise<
          (input: Float32Array | Blob, opts?: Record<string, unknown>) => Promise<{ text?: string }>
        >;
      };
      mod.env.allowLocalModels = false;
      return {
        pipeline: async (task: string, model: string, options?: Record<string, unknown>) => {
          const device = options?.device === "webgpu" ? "webgpu" : "wasm";
          const dtype =
            device === "webgpu"
              ? { encoder_model: "fp16", decoder_model_merged: "q4" }
              : { encoder_model: "q8", decoder_model_merged: "q4" };
          const pipe = await mod.pipeline(task, model, { ...options, dtype });
          const wrapped: TranscriberFn = (input) =>
            pipe(input, {
              max_new_tokens: 48,
              return_timestamps: false,
              condition_on_prev_tokens: false,
            });
          return wrapped;
        },
      };
    },
  });
}
