import {
  TransformersWhisperAdapter,
  type BrowserSttAdapter,
} from "@crossed-wires/game-core";

export function createWhisperSttAdapter(): BrowserSttAdapter {
  return new TransformersWhisperAdapter({
    modelId: "onnx-community/whisper-tiny.en",
    importTransformers: async () =>
      (await import("@huggingface/transformers")) as unknown as {
        pipeline: (
          task: string,
          model: string,
          options?: Record<string, unknown>
        ) => Promise<(input: Float32Array | Blob) => Promise<{ text?: string }>>;
      },
  });
}
