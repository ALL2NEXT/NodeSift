import type {
  NodeTestGroupRequest,
  NodeTestGroupResponse,
  NodeTestKind,
  NodeTestRequest,
  NodeTestResponse,
} from "../../../shared/model/native-contracts.ts";
import { runWithConcurrency } from "../../../shared/util/pool.ts";
import type { NodeTestEntry, NodeTestResultState } from "../domain/model.ts";
import { testEnabled, testGroupConcurrency, testParameters } from "../domain/plans.ts";
import type { TestSettings } from "../domain/settings.ts";
import { assessNodeTestReadiness } from "./readiness.ts";

export type ExecuteTest = (request: NodeTestGroupRequest) => Promise<NodeTestGroupResponse>;
export type CancelTest = (requestId: string) => Promise<boolean> | boolean | void;

export function createTestScheduler(execute: ExecuteTest, cancel?: CancelTest) {
  const results = new Map<string, Map<NodeTestKind, NodeTestResultState>>();
  const running = new Set<NodeTestKind>();
  const activeRequestIds = new Set<string>();
  const activeRequestByEntry = new Map<string, Set<string>>();
  const pauseWaiters = new Set<() => void>();
  let generation = 0;
  let requestSequence = 0;
  let paused = false;

  const runningState: NodeTestResultState = Object.freeze({ state: "running" });

  function resumeWaitingWorkers() {
    paused = false;
    for (const resume of pauseWaiters) resume();
    pauseWaiters.clear();
  }

  function waitWhilePaused(): Promise<void> {
    if (!paused) return Promise.resolve();
    return new Promise((resolve) => {
      pauseWaiters.add(resolve);
    });
  }

  function cancelActiveRequests() {
    for (const requestId of activeRequestIds) {
      void Promise.resolve(cancel?.(requestId)).catch(() => undefined);
    }
    activeRequestIds.clear();
    activeRequestByEntry.clear();
  }

  async function run(
    requestedKinds: NodeTestKind | readonly NodeTestKind[],
    entries: readonly NodeTestEntry[],
    settings: TestSettings,
    events: {
      onStarted: (kinds: readonly NodeTestKind[]) => void;
      onProgress: (done: number, entryId: string | undefined, kinds: readonly NodeTestKind[]) => void;
    },
  ) {
    const kinds = [...new Set<NodeTestKind>(typeof requestedKinds === "string" ? [requestedKinds] : requestedKinds)]
      .filter(kind => testEnabled(kind, settings));
    if (kinds.some(kind => running.has(kind)) || !entries.length || !kinds.length) return;
    const plan = kinds.map(kind => ({ kind, parameters: testParameters(kind, settings) }));
    for (const kind of kinds) running.add(kind);
    const runGeneration = generation;
    const requestPrefix = `test-${++requestSequence}`;
    const counts = { succeeded: 0, failed: 0, unavailable: 0 };
    let done = 0;
    try {
      events.onStarted(kinds);
      for (const entry of entries) {
        let states = results.get(entry.id);
        if (!states) {
          states = new Map();
          results.set(entry.id, states);
        }
        for (const kind of kinds) states.set(kind, runningState);
      }
      events.onProgress(0, undefined, kinds);
      await runWithConcurrency(entries, testGroupConcurrency(kinds, settings, entries.length), async (entry) => {
        if (paused) await waitWhilePaused();
        if (runGeneration !== generation) return;
        const states = results.get(entry.id);
        if (!states) {
          events.onProgress(++done, undefined, kinds);
          return;
        }
        const probes: NodeTestRequest[] = [];
        const nodeStates: Partial<Record<NodeTestKind, NodeTestResultState>> = {};
        for (const { kind, parameters } of plan) {
          const readiness = assessNodeTestReadiness(kind, entry.node);
          if (!readiness.available) {
            nodeStates[kind] = {
              state: "unavailable",
              error: readiness.reason ?? "不具备该项测试条件",
            };
            counts.unavailable++;
            continue;
          }
          probes.push({
            server: entry.server,
            port: entry.port,
            kind,
            proxy: readiness.profile?.proxy ?? null,
            ...parameters,
          });
        }

        if (probes.length) {
          const requestId = `${requestPrefix}:${entry.id}`;
          activeRequestIds.add(requestId);
          const entryRequests = activeRequestByEntry.get(entry.id) ?? new Set<string>();
          entryRequests.add(requestId);
          activeRequestByEntry.set(entry.id, entryRequests);
          try {
            const response = await execute({ requestId, probes });
            for (const { kind } of probes) {
              const result = response.results.find(item => item.kind === kind)?.response;
              if (!result) {
                nodeStates[kind] = { state: "error", error: "原生测试没有返回该探针结果" };
                counts.failed++;
              } else {
                nodeStates[kind] = resultState(result);
                if (result.success) counts.succeeded++;
                else counts.failed++;
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            for (const { kind } of probes) {
              nodeStates[kind] = { state: "error", error: message };
              counts.failed++;
            }
          } finally {
            activeRequestIds.delete(requestId);
            const remaining = activeRequestByEntry.get(entry.id);
            remaining?.delete(requestId);
            if (remaining?.size === 0) {
              activeRequestByEntry.delete(entry.id);
            }
          }
        }

        if (runGeneration === generation) {
          if (results.get(entry.id) !== states) {
            events.onProgress(++done, undefined, kinds);
            return;
          }
          for (const kind of kinds) {
            const state = nodeStates[kind];
            if (state) states.set(kind, Object.freeze(state));
          }
          events.onProgress(++done, entry.id, kinds);
        }
      }, () => runGeneration !== generation);
    } finally {
      if (runGeneration === generation) {
        for (const kind of kinds) running.delete(kind);
        if (!running.size) resumeWaitingWorkers();
      }
    }
    return runGeneration === generation ? counts : undefined;
  }

  return {
    run,
    pause() {
      if (running.size) paused = true;
    },
    resume() {
      resumeWaitingWorkers();
    },
    isPaused: () => paused,
    stop() {
      if (!running.size) return false;
      const kinds = [...running];
      generation++;
      running.clear();
      resumeWaitingWorkers();
      cancelActiveRequests();
      const cancelledState: NodeTestResultState = Object.freeze({
        state: "cancelled",
        error: "测试已终止",
      });
      for (const states of results.values()) {
        for (const kind of kinds) {
          if (states.get(kind)?.state === "running") states.set(kind, cancelledState);
        }
      }
      return true;
    },
    getResult: (id: string, kind: NodeTestKind) => results.get(id)?.get(kind),
    isRunning: (kind?: NodeTestKind) => kind ? running.has(kind) : running.size > 0,
    removeResults(ids: ReadonlySet<string>) {
      for (const id of ids) {
        results.delete(id);
        const requestIds = activeRequestByEntry.get(id);
        for (const requestId of requestIds ?? []) {
          activeRequestIds.delete(requestId);
          void Promise.resolve(cancel?.(requestId)).catch(() => undefined);
        }
        activeRequestByEntry.delete(id);
      }
    },
    clearResults() {
      generation++;
      running.clear();
      resumeWaitingWorkers();
      results.clear();
      cancelActiveRequests();
    },
  };

  function resultState(result: NodeTestResponse): NodeTestResultState {
    return {
      state: result.success ? "done" : "error",
      result,
      error: result.success ? undefined : result.error ?? "测试失败",
    };
  }
}
