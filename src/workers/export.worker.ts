import { writeWorkbookBytes } from "../modules/export/api.ts";
import type {
  ExportWorkerRequest,
  ExportWorkerResponse,
} from "../modules/export/api.ts";
import { MAX_BATCH_INPUT_BYTES } from "../shared/model/limits.ts";

interface WorkerScope {
  onmessage: ((event: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage(value: ExportWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(""));
}

scope.onmessage = async (event) => {
  const request = event.data;
  try {
    const bytes = await writeWorkbookBytes(request.snapshot);
    if (bytes.byteLength > MAX_BATCH_INPUT_BYTES) {
      throw new Error("Excel 文件超过 64 MiB，无法保存");
    }
    scope.postMessage({
      id: request.id,
      contentBase64: bytesToBase64(bytes),
      bytes: bytes.byteLength,
    });
  } catch (error) {
    scope.postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
