import { convertSourcesAsync, detectSubscriptionInput } from "../modules/conversion/api.ts";
import type { ConversionWorkerRequest, ConversionWorkerResponse } from "../modules/conversion/api.ts";

interface WorkerScope {
  onmessage: ((event: MessageEvent<ConversionWorkerRequest>) => void) | null;
  postMessage(value: ConversionWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;
const controllers = new Map<string, AbortController>();

scope.onmessage = async (event) => {
  const request = event.data;
  if (request.type === "cancel") {
    controllers.get(request.id)?.abort();
    return;
  }
  if (request.type === "detect") {
    try {
      scope.postMessage({ id: request.id, input: detectSubscriptionInput(request.content) });
    } catch (error) {
      scope.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  const controller = new AbortController();
  controllers.set(request.id, controller);
  try {
    const result = await convertSourcesAsync(request.sources, { ...request.options, signal: controller.signal });
    scope.postMessage({ id: request.id, result });
  } catch (error) {
    scope.postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    controllers.delete(request.id);
  }
};
