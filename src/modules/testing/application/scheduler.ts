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

export function createTestScheduler(execute: ExecuteTest) {
  const results = new Map<string, Map<NodeTestKind, NodeTestResultState>>();
  const running = new Set<NodeTestKind>();
  let generation = 0;

  function setResult(id: string, kind: NodeTestKind, value: NodeTestResultState) {
    const states = results.get(id) ?? new Map();
    states.set(kind, Object.freeze(value));
    results.set(id, states);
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
    const kinds = [...new Set(Array.isArray(requestedKinds) ? requestedKinds : [requestedKinds])]
      .filter(kind => testEnabled(kind, settings));
    if (kinds.some(kind => running.has(kind)) || !entries.length || !kinds.length) return;
    for (const kind of kinds) running.add(kind);
    const runGeneration = generation;
    const counts = { succeeded: 0, failed: 0, unavailable: 0 };
    let done = 0;
    try {
      events.onStarted(kinds);
      for (const entry of entries) {
        for (const kind of kinds) setResult(entry.id, kind, { state: "running" });
      }
      events.onProgress(0, undefined, kinds);
      await runWithConcurrency(entries, testGroupConcurrency(kinds, settings, entries.length), async (entry) => {
        if (!results.has(entry.id)) {
          events.onProgress(++done, undefined, kinds);
          return;
        }
        const pending = new Map<NodeTestKind, NodeTestRequest>();
        const nodeStates = new Map<NodeTestKind, NodeTestResultState>();
        for (const kind of kinds) {
          const readiness = assessNodeTestReadiness(kind, entry.node);
          if (!readiness.available) {
            nodeStates.set(kind, {
              state: "unavailable",
              error: readiness.reason ?? "不具备该项测试条件",
            });
            counts.unavailable++;
            continue;
          }
          pending.set(kind, {
            server: entry.server,
            port: entry.port,
            kind,
            core: readiness.profile?.core ?? null,
            outbound: readiness.profile?.outbound ?? null,
            endpoint: readiness.profile?.endpoint ?? null,
            ...testParameters(kind, settings),
          });
        }

        if (pending.size > 0) {
          try {
            const response = await execute({ probes: [...pending.values()] });
            const responses = new Map(response.results.map(item => [item.kind, item.response]));
            for (const kind of pending.keys()) {
              const result = responses.get(kind);
              if (!result) {
                nodeStates.set(kind, { state: "error", error: "原生测试没有返回该探针结果" });
                counts.failed++;
              } else {
                nodeStates.set(kind, resultState(result));
                if (result.success) counts.succeeded++;
                else counts.failed++;
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            for (const kind of pending.keys()) {
              nodeStates.set(kind, { state: "error", error: message });
              counts.failed++;
            }
          }
        }

        if (runGeneration === generation) {
          if (!results.has(entry.id)) {
            events.onProgress(++done, undefined, kinds);
            return;
          }
          for (const kind of kinds) {
            const state = nodeStates.get(kind);
            if (state) setResult(entry.id, kind, state);
          }
          events.onProgress(++done, entry.id, kinds);
        }
      }, () => runGeneration !== generation);
    } finally {
      if (runGeneration === generation) for (const kind of kinds) running.delete(kind);
    }
    return runGeneration === generation ? counts : undefined;
  }

  return {
    run,
    getResult: (id: string, kind: NodeTestKind) => results.get(id)?.get(kind),
    isRunning: (kind?: NodeTestKind) => kind ? running.has(kind) : running.size > 0,
    removeResults(ids: ReadonlySet<string>) {
      for (const id of ids) results.delete(id);
    },
    clearResults() {
      generation++;
      running.clear();
      results.clear();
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
