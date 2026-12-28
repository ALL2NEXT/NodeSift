import { createConversionSession, type ConversionSessionOptions } from "./application/session.ts";
import {
  mergeConversionResults,
  shouldRetryAutomaticUserAgent,
} from "./application/results.ts";
import { convertInWorker, detectInputInWorker } from "./data/worker-client.ts";
import type { DetectedImportInput } from "./domain/input/split-input.ts";
import type { ConversionRunner } from "./domain/pipeline.ts";
import { getConversionElements } from "./ui/elements.ts";

export function createConversionRunner(createWorker: () => Worker) {
  const probeCache = new Map<string, { content: string; result: Awaited<ReturnType<ConversionRunner>> }>();
  const convert: ConversionRunner = async (sources, options = {}) => {
    const canReuse = options.deduplicate === false && !options.limits && !options.signal?.aborted;
    let cached = canReuse
      ? sources.map(source => {
          const entry = probeCache.get(source.sourceId);
          return entry?.content === source.content ? entry.result : undefined;
        })
      : [];
    probeCache.clear();
    if (cached.length === sources.length && cached.every((result): result is NonNullable<typeof result> => Boolean(result))) {
      return mergeConversionResults(cached);
    }
    cached = [];
    return convertInWorker(createWorker, sources, options);
  };
  return {
    convert,
    async shouldRetryContent(
      content: string,
      sourceId: string,
      sourceName: string,
      signal: AbortSignal,
    ): Promise<boolean> {
      const result = await convertInWorker(createWorker, [{ sourceId, sourceName, content }],
        { deduplicate: false, signal });
      const retry = shouldRetryAutomaticUserAgent(result);
      if (!retry && !signal.aborted) probeCache.set(sourceId, { content, result });
      return retry;
    },
    detectInput: (content: string, signal?: AbortSignal): Promise<DetectedImportInput> =>
      detectInputInWorker(createWorker, content, signal),
    clearProbeCache: () => probeCache.clear(),
  };
}

export function mountConversion(options: Omit<ConversionSessionOptions, "onCancelling">) {
  const dom = getConversionElements();
  const session = createConversionSession({
    ...options,
    onCancelling() {
      dom.convertButton.disabled = true;
      dom.convertLabel.textContent = "正在取消…";
    },
  });
  dom.convertButton.addEventListener("click", () => {
    if (session.isRunning()) session.cancelConversion();
    else void session.startConversion();
  });
  return {
    ...session,
    refreshButton(busy: boolean) {
      dom.convertButton.disabled = false;
      dom.convertButton.classList.toggle("busy", busy);
      dom.convertLabel.textContent = busy ? "取消处理" : "开始转换";
    },
  };
}
