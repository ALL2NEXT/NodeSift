import type { ConversionOptions, ConversionResult, SourceDocument } from "../domain/pipeline.ts";
import type { DetectedImportInput } from "../domain/input/split-input.ts";
import type { ConversionWorkerRequest, ConversionWorkerResponse } from "../domain/worker-messages.ts";
import { ConversionError } from "../../../shared/util/failure.ts";

function createId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

export function convertInWorker(
  createWorker: () => Worker,
  sources: SourceDocument[],
  options: ConversionOptions = {},
): Promise<ConversionResult> {
  const worker = createWorker();
  const id = createId();
  const signal = options.signal;
  const { signal: _signal, ...serializableOptions } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let cancelTimer: number | null = null;
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const settle = (complete: () => void) => {
      if (settled) return;
      settled = true;
      if (cancelTimer !== null) clearTimeout(cancelTimer);
      cleanup();
      complete();
    };
    const post = (message: ConversionWorkerRequest) => worker.postMessage(message);
    const cancel = () => {
      if (settled) return;
      try {
        post({ type: "cancel", id });
      } catch {
        // The hard cancellation timer below still terminates a broken worker.
      }
      cancelTimer ??= setTimeout(() => {
        settle(() => reject(new ConversionError("cancelled", "处理已取消。")));
      }, 250);
    };

    worker.onmessage = (event: MessageEvent<ConversionWorkerResponse>) => {
      if (event.data.id !== id) return;
      if ("result" in event.data) {
        const result = event.data.result;
        settle(() => resolve(result));
      } else if ("error" in event.data) {
        const message = event.data.error || "Conversion worker returned an empty result.";
        settle(() => reject(new Error(message)));
      }
    };
    worker.onerror = event => {
      settle(() => reject(new Error(event.message || "Conversion worker failed.")));
    };
    worker.onmessageerror = () => {
      settle(() => reject(new Error("Conversion worker response could not be read.")));
    };
    try {
      signal?.addEventListener("abort", cancel, { once: true });
      post({ type: "convert", id, sources, options: serializableOptions });
      if (signal?.aborted) cancel();
    } catch (error) {
      settle(() => reject(error));
    }
  });
}

export function detectInputInWorker(
  createWorker: () => Worker,
  content: string,
  signal?: AbortSignal,
): Promise<DetectedImportInput> {
  const worker = createWorker();
  const id = createId();
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const settle = (complete: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      complete();
    };
    const cancel = () => {
      settle(() => reject(new ConversionError("cancelled", "处理已取消。")));
    };
    worker.onmessage = (event: MessageEvent<ConversionWorkerResponse>) => {
      if (event.data.id !== id) return;
      if ("input" in event.data) {
        const input = event.data.input;
        settle(() => resolve(input));
      } else if ("error" in event.data) {
        const message = event.data.error || "Input detection failed.";
        settle(() => reject(new Error(message)));
      }
    };
    worker.onerror = event => {
      settle(() => reject(new Error(event.message || "Input detection worker failed.")));
    };
    worker.onmessageerror = () => {
      settle(() => reject(new Error("Input detection worker response could not be read.")));
    };
    try {
      signal?.addEventListener("abort", cancel, { once: true });
      worker.postMessage({ type: "detect", id, content } satisfies ConversionWorkerRequest);
      if (signal?.aborted) cancel();
    } catch (error) {
      settle(() => reject(error));
    }
  });
}
