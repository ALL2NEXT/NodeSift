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

  const runningState: NodeTestResultState = Object.freeze({ state: "running" });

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
          try {
            const response = await execute({ probes });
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
