import type { FetchedSubscription, SubscriptionRequest } from "../../../shared/model/native-contracts.ts";
import { runWithConcurrency } from "../../../shared/util/pool.ts";
import { ConversionError, failureFrom } from "../../../shared/util/failure.ts";
import { displayUrl, USER_AGENT_PRESETS, type RemoteRequestSettings } from "../domain/policy.ts";

export interface SubscriptionFetcher {
  fetchSubscriptionWithFallback: (
    url: string, settings: RemoteRequestSettings, sourceId: string, requestId: string,
    signal: AbortSignal, maxBytes: number,
  ) => Promise<FetchedSubscription>;
  runBatch: <T>(items: readonly T[], concurrency: number, signal: AbortSignal, work: (item: T, index: number) => Promise<void>) => Promise<void>;
}

export type ProbeSubscriptionContent = (
  content: string,
  sourceId: string,
  sourceName: string,
  signal: AbortSignal,
) => Promise<boolean>;

export function createSubscriptionFetcher({
  request, cancel, shouldRetryContent, appendLog,
}: {
  request: (args: SubscriptionRequest) => Promise<FetchedSubscription>;
  cancel: (requestId: string) => Promise<boolean>;
  shouldRetryContent: ProbeSubscriptionContent;
  appendLog: (message: string) => void;
}): SubscriptionFetcher {
  async function fetchSubscriptionWithFallback(
    url: string,
    settings: RemoteRequestSettings,
    sourceId: string,
    requestId: string,
    signal: AbortSignal,
    maxBytes: number,
  ): Promise<FetchedSubscription> {
    const { userAgent, maxRedirects, timeoutSeconds, skipCertificateVerification } = settings;
    let requestAttempt = 0;
    const fetch = async (agent: string | null) => {
      if (signal.aborted)
        throw new ConversionError("cancelled", "处理已取消。");
      const activeRequestId = `${requestId}:${++requestAttempt}`;
      const cancelRequest = () => {
        void cancel(activeRequestId).catch(() => undefined);
      };
      signal.addEventListener("abort", cancelRequest, { once: true });
      if (signal.aborted) cancelRequest();
      try {
        return await request({
          url,
          userAgent: agent,
          requestId: activeRequestId,
          skipCertificateVerification,
          maxRedirects,
          timeoutSeconds,
          maxBytes,
        });
      } finally {
        signal.removeEventListener("abort", cancelRequest);
      }
    };

    let fetched = await fetch(userAgent);
    if (userAgent !== null) return fetched;
    const sourceName = displayUrl(url);
    if (!(await shouldRetryContent(fetched.content, sourceId, sourceName, signal))) return fetched;

    const tried = new Set([fetched.usedUserAgent]);
    for (const agent of Object.values(USER_AGENT_PRESETS)) {
      if (signal.aborted) return fetched;
      if (tried.has(agent)) continue;
      tried.add(agent);
      appendLog(
        `远程订阅 ${displayUrl(url)}：内容无法识别，改用 ${agent} 重试`,
      );
      try {
        const candidate = await fetch(agent);
        const retry = await shouldRetryContent(
          candidate.content,
          sourceId,
          sourceName,
          signal,
        );
        fetched = candidate;
        if (!retry) return candidate;
      } catch (error) {
        if (failureFrom(error).code === "response_too_large") throw error;
        appendLog(
          `User-Agent ${agent} 重试失败：${failureFrom(error).message}`,
        );
      }
    }
    return fetched;
  }

  return {
    fetchSubscriptionWithFallback,
    runBatch: (items, concurrency, signal, work) => runWithConcurrency(items, concurrency, work, () => signal.aborted),
  };
}
