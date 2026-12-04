import { describe, expect, it } from "vitest";
import { MockSttAdapter, TransformersWhisperAdapter } from "../src/index.js";

describe("browser STT adapters", () => {
  it("MockSttAdapter preloads and transcribes deterministically", async () => {
    const mock = new MockSttAdapter(["first transcript", "second transcript"]);
    expect(mock.getStatus()).toBe("idle");
    await mock.preload();
    expect(mock.getStatus()).toBe("ready");
    expect(mock.getBackend()).toBe("mock");
    expect(await mock.transcribe()).toBe("first transcript");
    expect(await mock.transcribe()).toBe("second transcript");
  });

  it("TransformersWhisperAdapter selects webgpu when available and falls back to wasm", async () => {
    const adapterGpu = new TransformersWhisperAdapter({
      detectWebGpu: async () => true,
      importTransformers: async () => ({
        pipeline: async (_task, _model, opts) => {
          expect(opts?.device).toBe("webgpu");
          return async () => ({ text: " hello from webgpu " });
        },
      }),
    });

    await adapterGpu.preload();
    expect(adapterGpu.getStatus()).toBe("ready");
    expect(adapterGpu.getBackend()).toBe("webgpu");
    expect(await adapterGpu.transcribe(new Float32Array([0, 0]))).toBe("hello from webgpu");

    // Fallback to WASM if WebGPU pipeline creation throws
    const calls: string[] = [];
    const adapterFallback = new TransformersWhisperAdapter({
      detectWebGpu: async () => true,
      importTransformers: async () => ({
        pipeline: async (_task, _model, opts) => {
          const device = String(opts?.device);
          calls.push(device);
          if (device === "webgpu") {
            throw new Error("WebGPU adapter init failed");
          }
          return async () => ({ text: "hello from wasm" });
        },
      }),
    });

    const transcript = await adapterFallback.transcribe(new Float32Array([0, 0]));
    expect(calls).toEqual(["webgpu", "wasm"]);
    expect(adapterFallback.getBackend()).toBe("wasm");
    expect(transcript).toBe("hello from wasm");
  });
});
