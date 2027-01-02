import { diagnostic, type Diagnostic } from "../../../shared/model/diagnostic.ts";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import type { NodeRow } from "../../node/api.ts";
import {
  displayUrl, MIN_REMOTE_BATCH_BYTES, resolveFetchConcurrency,
  type RemoteRequestSettings, type SubscriptionFetcher,
} from "../../subscription/api.ts";
import type { DetectedImportInput } from "../domain/input/split-input.ts";
import type { ConversionResult, ConversionRunner, SourceDocument } from "../domain/pipeline.ts";
import { conversionRows } from "./results.ts";

export type ProcessingState = "idle" | "running" | "done" | "warning" | "error";

interface SourceResult {
  sourceId: string;
  kind: "local" | "remote";
  url: string;
  state: "pending" | "success" | "error";
  content?: string;
  diagnostics: Diagnostic[];
}

export interface ConversionSessionOptions {
  readImportInput: (signal: AbortSignal) => Promise<DetectedImportInput | null>;
  readRemoteSettings: () => RemoteRequestSettings;
  fetcher: SubscriptionFetcher;
  convert: ConversionRunner;
  onConversionReset: () => void;
  onConversionResult: (rows: readonly NodeRow[]) => void;
  onConversionFinished: () => void;
  onRunningChange: () => void;
  setBusy: (busy: boolean) => void;
  showToast: (message: string, isError?: boolean) => void;
  appendLog: (message: string, isError?: boolean) => void;
  clearLog: () => void;
  setProcessingStatus: (label: string, state: ProcessingState) => void;
  resetProgress: () => void;
  updateProgress: (done: number, total: number) => void;
  setProgressSummary: (message: string, state?: "done" | "warning" | "error") => void;
}

export function createConversionSession({
  readImportInput, readRemoteSettings, fetcher, convert, onConversionReset,
  onConversionResult, onConversionFinished, onRunningChange, setBusy, showToast, appendLog,
  clearLog, setProcessingStatus, resetProgress, updateProgress, setProgressSummary,
}: ConversionSessionOptions) {
  let sourceResults: SourceResult[] = [];
  let conversionAbort: AbortController | null = null;
  let convertAbort: AbortController | null = null;
  let cancelRequested = false;
  let paused = false;
  let conversionStage: "idle" | "detect" | "fetch" | "convert" | "finalize" = "idle";
  const pauseWaiters = new Set<() => void>();
  let starting = false;
  let running = false;
  let completedSources = 0;
  let fetchRunId = 0;
  let latestSummary = { nodes: 0, complete: 0, lossy: 0, unavailable: 0, exportable: 0 };

  function formatBytes(bytes = 0): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  function appendConversionDiagnostics(result: ConversionResult) {
    const labels = new Map(
      sourceResults.map((source) => [
        source.kind === "local" ? "local" : source.sourceId,
        source.kind === "local" ? "本地内容" : displayUrl(source.url),
      ]),
    );
    const visible = result.diagnostics.slice(0, 40);
    for (const item of visible) {
      const sourceLabel = labels.get(item.sourceId) ?? item.sourceId;
      const location = [item.location, item.nodeId ? `节点 ${item.nodeId}` : ""]
        .filter(Boolean)
        .join(" · ");
      const field = item.field ? ` 字段 ${item.field}` : "";
      appendLog(
        `${sourceLabel} · ${item.stage}/${item.code}${location ? ` · ${location}` : ""}${field}：${item.message}`,
        item.severity === "error",
      );
    }
    if (result.diagnostics.length > visible.length) {
      appendLog(
        `另有 ${result.diagnostics.length - visible.length} 条诊断，已在转换结果中统计。`,
      );
    }
  }

  function releasePausedWork() {
    for (const resume of pauseWaiters) resume();
    pauseWaiters.clear();
  }

  function waitForResume(signal: AbortSignal): Promise<void> {
    if (!paused) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        signal.removeEventListener("abort", finish);
        pauseWaiters.delete(finish);
        resolve();
      };
      pauseWaiters.add(finish);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
  }

  function pauseConversion() {
    if ((!running && !starting) || paused || cancelRequested) return;
    paused = true;
    if (conversionStage === "convert") convertAbort?.abort();
    setProcessingStatus("已暂停", "warning");
    appendLog("已暂停处理");
  }

  function resumeConversion() {
    if (!paused || cancelRequested) return;
    paused = false;
    releasePausedWork();
    setProcessingStatus("继续处理", "running");
    appendLog("继续处理");
  }

  function togglePause() {
    if (paused) resumeConversion();
    else pauseConversion();
  }

  function aggregateResults(result: ConversionResult) {
    const rows = conversionRows(result);
    onConversionResult(rows);
    latestSummary = {
      nodes: rows.length,
      complete: result.stats.complete,
      lossy: result.stats.lossy,
      unavailable: result.stats.invalid + result.stats.unsupported,
      exportable: result.stats.outputNodes,
    };
    const sourcesWithNodes = new Set(result.nodes.flatMap(node => node.sources.map(source => source.sourceId)));
    for (const source of sourceResults) {
      if (source.content !== undefined) {
        source.state = sourcesWithNodes.has(source.sourceId) ? "success" : "error";
      }
    }
    appendConversionDiagnostics(result);
  }

  function cancelConversion() {
    if ((!running && !starting) || cancelRequested) return;
    cancelRequested = true;
    paused = false;
    releasePausedWork();
    conversionAbort?.abort();
    convertAbort?.abort();
    setProcessingStatus("正在终止", "warning");
    appendLog("正在取消后续处理…");
  }

  async function startConversion() {
    if (running || starting) return;

    starting = true;
    cancelRequested = false;
    paused = false;
    conversionStage = "detect";
    const runController = new AbortController();
    conversionAbort = runController;
    fetchRunId++;
    setBusy(true);
    setProcessingStatus("正在识别输入", "running");
    updateProgress(0, 0);
    let input: DetectedImportInput | null;
    try {
      input = await readImportInput(runController.signal);
    } catch (error) {
      starting = false;
      conversionAbort = null;
      paused = false;
      releasePausedWork();
      conversionStage = "idle";
      if (cancelRequested) {
        setProgressSummary("处理已取消", "warning");
        setBusy(false);
        setProcessingStatus("已取消", "warning");
      } else {
        resetProgress();
        setBusy(false);
        setProcessingStatus("", "idle");
        showToast(failureFrom(error).message, true);
      }
      return;
    }
    if (!input) {
      starting = false;
      conversionAbort = null;
      paused = false;
      releasePausedWork();
      conversionStage = "idle";
      if (cancelRequested) {
        setProgressSummary("处理已取消", "warning");
        setBusy(false);
        setProcessingStatus("已取消", "warning");
        return;
      }
      resetProgress();
      setBusy(false);
      setProcessingStatus("", "idle");
      return;
    }
    await waitForResume(runController.signal);
    if (cancelRequested) {
      starting = false;
      conversionAbort = null;
      paused = false;
      releasePausedWork();
      conversionStage = "idle";
      setProgressSummary("处理已取消", "warning");
      setBusy(false);
      setProcessingStatus("已取消", "warning");
      return;
    }
    const remoteUrls = input.urls;

    let remoteSettings: RemoteRequestSettings | null = null;
    if (remoteUrls.length > 0) {
      try {
        remoteSettings = readRemoteSettings();
      } catch (error) {
        starting = false;
        conversionAbort = null;
        paused = false;
        releasePausedWork();
        conversionStage = "idle";
        resetProgress();
        setBusy(false);
        setProcessingStatus("", "idle");
        showToast(failureFrom(error).message, true);
        return;
      }
    }
    const fetchConcurrency = remoteSettings ? resolveFetchConcurrency(remoteSettings.concurrency, remoteUrls.length) : 0;

    // 本地内容与每个远程订阅分别保留来源 ID，统一进入转换管线。
    const hasLocal = input.local.length > 0;
    const localContent = hasLocal ? input.local.join("\n") : undefined;
    const localBytes = hasLocal ? new TextEncoder().encode(localContent).byteLength : 0;
    let accumulatedContentBytes = localBytes;
    const localInputDiagnostics: Diagnostic[] = [];
    if (hasLocal && input.fragmentsTruncated) {
      localInputDiagnostics.push(
        diagnostic(
          { sourceId: "local", stage: "preprocess" },
          "fragment_limit",
          "warning",
          "Input expansion stopped at the configured fragment limit.",
        ),
      );
    }
    if (hasLocal && input.uriLimitReached) {
      localInputDiagnostics.push(
        diagnostic(
          { sourceId: "local", stage: "preprocess" },
          "uri_limit",
          "warning",
          "URI extraction stopped at the 100,000 node limit.",
        ),
      );
    }
    if (hasLocal && input.decodedTooLarge > 0) {
      localInputDiagnostics.push(
        diagnostic(
          { sourceId: "local", stage: "preprocess" },
          "decoded_fragment_too_large",
          "warning",
          `${input.decodedTooLarge} decoded fragment(s) exceeded the 64 MiB limit.`,
        ),
      );
    }
    if (hasLocal && input.depthLimited) {
      localInputDiagnostics.push(
        diagnostic(
          { sourceId: "local", stage: "preprocess" },
          "recursion_limit",
          "warning",
          "Base64 expansion stopped at depth 16.",
        ),
      );
    }
    const remoteOffset = hasLocal ? 1 : 0;
    const totalSources = remoteUrls.length + remoteOffset;
    const remainingBatchBytes = Math.max(0, MAX_BATCH_INPUT_BYTES - localBytes);
    const canFetchRemote =
      remoteUrls.length === 0 || remainingBatchBytes >= MIN_REMOTE_BATCH_BYTES;
    sourceResults = [];
    latestSummary = { nodes: 0, complete: 0, lossy: 0, unavailable: 0, exportable: 0 };
    if (hasLocal) {
      sourceResults.push({
        sourceId: "local",
        kind: "local",
        url: "",
        state: "pending",
        diagnostics: localInputDiagnostics,
        content: localContent,
      });
    }
    sourceResults.push(
      ...remoteUrls.map((url, index) => ({
        sourceId: `remote-${index + 1}`,
        kind: "remote" as const,
        url,
        state: "pending" as const,
        diagnostics: [],
      })),
    );

    clearLog();
    appendLog(`开始处理：${totalSources} 个来源`);
    if (canFetchRemote && remoteSettings) {
      appendLog(
        `远程请求并发：固定 ${remoteSettings.concurrency} 个，本次实际并发 ${fetchConcurrency} 个`,
      );
    }
    if (
      !hasLocal &&
      (input.fragmentsTruncated ||
        input.uriLimitReached ||
        input.decodedTooLarge > 0 ||
        input.depthLimited)
    ) {
      appendLog("输入展开或 URI 提取触及资源上限，部分内容已跳过。", true);
    }
    if (hasLocal) {
      appendLog("本地内容：已加入统一转换队列");
    }
    if (remoteUrls.length > 0 && !canFetchRemote) {
      for (const source of sourceResults.slice(remoteOffset)) {
        source.state = "error";
      }
      appendLog("本地输入已达到 64 MiB 上限，远程订阅未发起请求。", true);
    }

    onConversionReset();
    completedSources = sourceResults.filter(
      (source) => source.state === "error",
    ).length;

    starting = false;
    running = true;
    setBusy(true);
    onRunningChange();
    conversionStage = "fetch";
    updateProgress(completedSources, totalSources);

    try {
      if (remoteSettings && canFetchRemote) await fetcher.runBatch(
        remoteUrls,
        fetchConcurrency,
        runController.signal,
        async (url, index) => {
          await waitForResume(runController.signal);
          if (cancelRequested) return;
          const sourceIndex = remoteOffset + index;
          const source = sourceResults[sourceIndex];
          appendLog(`远程订阅 ${displayUrl(url)}：开始拉取`);
          try {
            const maxBytes = Math.max(0, MAX_BATCH_INPUT_BYTES - accumulatedContentBytes);
            if (maxBytes < MIN_REMOTE_BATCH_BYTES) {
              sourceResults[sourceIndex] = {
                ...source,
                state: "error",
              };
              appendLog(
                `远程订阅 ${displayUrl(url)}：剩余批次空间不足 1 MiB，未发起请求`,
                true,
              );
              return;
            }
            const fetched = await fetcher.fetchSubscriptionWithFallback(
              url,
              remoteSettings,
              source.sourceId,
              `${fetchRunId}:${source.sourceId}`,
              runController.signal,
              maxBytes,
            );
            if (cancelRequested) {
              sourceResults[sourceIndex] = {
                ...source,
                state: "error",
              };
            } else if (
              fetched.bytes > maxBytes ||
              accumulatedContentBytes + fetched.bytes >
              MAX_BATCH_INPUT_BYTES
            ) {
              sourceResults[sourceIndex] = {
                ...source,
                state: "error",
              };
              appendLog(
                `远程订阅 ${displayUrl(url)}：内容未加入转换，合并输入超过 64 MiB 上限`,
                true,
              );
            } else {
              accumulatedContentBytes += fetched.bytes;
              sourceResults[sourceIndex] = {
                ...source,
                state: "pending",
                content: fetched.content,
              };
              appendLog(
                `远程订阅 ${displayUrl(url)}：已获取 ${formatBytes(fetched.bytes)}，开始统一解析`,
              );
            }
          } catch (error) {
            const failure = failureFrom(error);
            sourceResults[sourceIndex] = {
              ...source,
              state: "error",
            };
            appendLog(
              `远程订阅 ${displayUrl(url)}：失败，${failure.message}`,
              true,
            );
          } finally {
            if (!cancelRequested) {
              completedSources++;
              updateProgress(completedSources, totalSources);
            }
          }
        },
      );

      for (const source of sourceResults) {
        if (source.state === "pending" && cancelRequested) {
          source.state = "error";
          completedSources++;
        }
      }
      await waitForResume(runController.signal);

      const sourceDocuments: SourceDocument[] = sourceResults
        .filter(
          (source) => source.content !== undefined && source.state === "pending",
        )
        .map((source) => ({
          sourceId: source.sourceId,
          sourceName:
            source.kind === "local" ? "本地内容" : displayUrl(source.url),
          content: source.content as string,
          ...(source.diagnostics.length
            ? { diagnostics: source.diagnostics }
            : {}),
        }));

      if (sourceDocuments.length > 0 && !cancelRequested) {
        conversionStage = "convert";
        while (!cancelRequested) {
          await waitForResume(runController.signal);
          if (cancelRequested) break;
          const controller = new AbortController();
          convertAbort = controller;
          try {
            const result = await convert(sourceDocuments, {
              deduplicate: false,
              signal: controller.signal,
            });
            if (result.cancelled && paused && controller.signal.aborted) continue;
            aggregateResults(result);
            if (result.cancelled) cancelRequested = true;
            break;
          } catch (error) {
            if (paused && controller.signal.aborted) continue;
            if (!cancelRequested) {
              appendLog(`统一转换失败：${failureFrom(error).message}`, true);
            }
            break;
          } finally {
            if (convertAbort === controller) convertAbort = null;
          }
        }
      }
    } catch (error) {
      appendLog(failureFrom(error).message, true);
    } finally {
      conversionAbort = null;
      convertAbort = null;
      paused = false;
      releasePausedWork();
      conversionStage = "idle";
      running = false;
      setBusy(false);
      onConversionFinished();
    }
    if (!cancelRequested) {
      completedSources = totalSources;
      updateProgress(totalSources, totalSources);
    }

    const successful = sourceResults.filter(
      (source) => source.state === "success",
    ).length;
    if (cancelRequested) setProcessingStatus("已取消", "warning");
    else if (successful === totalSources)
      setProcessingStatus("全部完成", "done");
    else if (successful > 0) setProcessingStatus("部分完成", "warning");
    else setProcessingStatus("处理失败", "error");

    if (latestSummary.nodes > 0) {
      const { complete, lossy, unavailable, nodes, exportable } = latestSummary;
      setProgressSummary(`转换完成 · ${successful} 个来源 · 节点 ${nodes} 个 · 可导出 URI ${exportable} 条`);
      appendLog(
        `处理完成：成功 ${successful}/${totalSources} 个来源；节点 ${nodes} 个（完整 ${complete}、有损 ${lossy}、不可转换 ${unavailable}），可导出 URI ${exportable} 条`,
      );
      showToast(`已解析 ${nodes} 个节点，可导出 URI ${exportable} 条`);
    } else {
      setProgressSummary(cancelRequested
        ? "处理已取消"
        : "转换结束，没有解析出受支持的节点",
        cancelRequested ? "warning" : "error");
      appendLog(
        `处理结束：成功 ${successful}/${totalSources} 个来源，没有解析出受支持的节点`,
        true,
      );
      showToast("没有解析出受支持的节点，请查看日志中的解析诊断", true);
    }
    cancelRequested = false;
  }


  return {
    cancelConversion,
    pauseConversion,
    resumeConversion,
    togglePause,
    isPaused: () => paused,
    isRunning: () => running || starting,
    startConversion,
  };
}
