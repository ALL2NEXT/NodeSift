import type { OutputTableSnapshot } from "../../../shared/model/table-export.ts";
import type {
  ExportWorkerRequest,
  ExportWorkerResponse,
} from "../domain/worker-messages.ts";

export function writeWorkbookInWorker(
  createWorker: () => Worker,
  snapshot: OutputTableSnapshot,
): Promise<{ contentBase64: string; bytes: number }> {
  const worker = createWorker();
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => worker.terminate();
    const settle = (complete: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      complete();
    };
    worker.onmessage = (event: MessageEvent<ExportWorkerResponse>) => {
      if (event.data.id !== id) return;
      if ("contentBase64" in event.data) {
        const contentBase64 = event.data.contentBase64;
        const bytes = event.data.bytes;
        settle(() =>
          resolve({
            contentBase64,
            bytes,
          }),
        );
      } else {
        const message = event.data.error || "Excel worker returned an error.";
        settle(() => reject(new Error(message)));
      }
    };
    worker.onerror = event => {
      settle(() => reject(new Error(event.message || "Excel worker failed.")));
    };
    worker.onmessageerror = () => {
      settle(() => reject(new Error("Excel worker response could not be read.")));
    };
    try {
      worker.postMessage({ type: "xlsx", id, snapshot } satisfies ExportWorkerRequest);
    } catch (error) {
      settle(() => reject(error));
    }
  });
}
