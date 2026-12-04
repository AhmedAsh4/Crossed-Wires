export type BrowserSttStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unsupported"
  | "error";

export type SttBackend = "webgpu" | "wasm" | "mock" | null;

export interface BrowserSttAdapter {
  preload(): Promise<void>;
  transcribe(audio: Float32Array | Blob): Promise<string>;
  getStatus(): BrowserSttStatus;
  getBackend(): SttBackend;
}

type PipelineFactory = (
  task: string,
  model: string,
  options?: Record<string, unknown>
) => Promise<(input: Float32Array | Blob) => Promise<{ text?: string }>>;

export interface TransformersWhisperOptions {
  modelId?: string;
  importTransformers?: () => Promise<{ pipeline: PipelineFactory }>;
  detectWebGpu?: () => Promise<boolean>;
}

async function defaultDetectWebGpu(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as unknown as {
    gpu?: { requestAdapter?: () => Promise<unknown | null> };
  };
  if (!nav.gpu || typeof nav.gpu.requestAdapter !== "function") return false;
  try {
    const adapter = await nav.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

/**
 * Browser-side Whisper STT via `@huggingface/transformers`.
 * Model files load from Hugging Face in the background; audio never leaves the browser.
 */
export class TransformersWhisperAdapter implements BrowserSttAdapter {
  private readonly modelId: string;
  private readonly importTransformers: () => Promise<{ pipeline: PipelineFactory }>;
  private readonly detectWebGpu: () => Promise<boolean>;
  private status: BrowserSttStatus = "idle";
  private backend: SttBackend = null;
  private transcriber: ((input: Float32Array | Blob) => Promise<{ text?: string }>) | null =
    null;
  private loadingPromise: Promise<void> | null = null;

  constructor(options: TransformersWhisperOptions = {}) {
    this.modelId = options.modelId ?? "onnx-community/whisper-tiny.en";
    this.importTransformers =
      options.importTransformers ??
      (async () => {
        const modName = "@huggingface/transformers";
        return (await import(/* @vite-ignore */ modName)) as {
          pipeline: PipelineFactory;
        };
      });
    this.detectWebGpu = options.detectWebGpu ?? defaultDetectWebGpu;
  }

  getStatus(): BrowserSttStatus {
    return this.status;
  }

  getBackend(): SttBackend {
    return this.backend;
  }

  async preload(): Promise<void> {
    if (this.transcriber) {
      this.status = "ready";
      return;
    }
    if (this.loadingPromise) return this.loadingPromise;

    this.status = "loading";
    this.loadingPromise = (async () => {
      try {
        const mod = await this.importTransformers();
        const hasGpu = await this.detectWebGpu();
        try {
          const device = hasGpu ? "webgpu" : "wasm";
          this.transcriber = await mod.pipeline("automatic-speech-recognition", this.modelId, {
            device,
          });
          this.backend = device;
        } catch {
          // Graceful fallback to WASM if WebGPU pipeline initialization fails
          this.transcriber = await mod.pipeline("automatic-speech-recognition", this.modelId, {
            device: "wasm",
          });
          this.backend = "wasm";
        }
        this.status = "ready";
      } catch (err) {
        this.status = "error";
        this.backend = null;
        throw err;
      } finally {
        this.loadingPromise = null;
      }
    })();

    return this.loadingPromise;
  }

  async transcribe(audio: Float32Array | Blob): Promise<string> {
    if (!this.transcriber) {
      await this.preload();
    }
    if (!this.transcriber) {
      throw new Error("Whisper browser pipeline unavailable");
    }
    const output = await this.transcriber(audio);
    return (output?.text ?? "").trim();
  }
}

export class MockSttAdapter implements BrowserSttAdapter {
  private status: BrowserSttStatus = "idle";
  private readonly transcripts: string[];
  private callIndex = 0;

  constructor(transcripts: string[] = ["my cat stole the neighbour's sandwich"]) {
    this.transcripts = transcripts;
  }

  async preload(): Promise<void> {
    this.status = "ready";
  }

  async transcribe(): Promise<string> {
    if (this.status !== "ready") {
      await this.preload();
    }
    const text =
      this.transcripts[Math.min(this.callIndex, this.transcripts.length - 1)] ?? "";
    this.callIndex += 1;
    return text;
  }

  getStatus(): BrowserSttStatus {
    return this.status;
  }

  getBackend(): SttBackend {
    return "mock";
  }
}
