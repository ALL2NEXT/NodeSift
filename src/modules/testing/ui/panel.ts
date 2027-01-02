import type { NodeTestKind } from "../../../shared/model/native-contracts.ts";
import { getElement } from "../../../shared/ui/element.ts";
import { mountDropdownMenu } from "../../../shared/ui/menu.ts";
import {
  createTestScheduler,
  type CancelTest,
  type ExecuteTest,
} from "../application/scheduler.ts";
import type { NodeTestEntry } from "../domain/model.ts";
import { kindLabel } from "../domain/presentation.ts";
import { testEnabled } from "../domain/plans.ts";
import type { TestSettings } from "../domain/settings.ts";
import { bindTestSettings } from "./settings.ts";

export interface NodeTestUiOptions {
  showToast: (message: string, isError?: boolean) => void;
  getEntries: () => readonly NodeTestEntry[];
  onResultsChanged: (entryId?: string, kinds?: readonly NodeTestKind[]) => void;
  onTestStarted: (label: string) => void;
  onTestProgress: (done: number, total: number, label: string) => void;
  onTestCancelled: (label: string) => void;
  onTaskStateChanged: () => void;
}

export function initNodeTestUi(
  options: NodeTestUiOptions,
  initial: TestSettings,
  saveSettings: (settings: TestSettings) => void,
  execute: ExecuteTest,
  cancel?: CancelTest,
) {
  const kindButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-node-test-kind]"));
  mountDropdownMenu(getElement<HTMLElement>("link-test-menu"));
  mountDropdownMenu(getElement<HTMLElement>("ip-test-menu"));
  const status = getElement<HTMLSpanElement>("node-test-status");
  const scheduler = createTestScheduler(execute, cancel);
  const setStatus = (text: string) => { status.textContent = text; };
  const progress = new Map<NodeTestKind, { done: number; total: number }>();
  const activeRuns = new Map<NodeTestKind, symbol>();
  let progressFrame: number | null = null;
  function cancelProgressFrame() {
    if (progressFrame !== null) cancelAnimationFrame(progressFrame);
    progressFrame = null;
  }
  function reportProgress() {
    progressFrame = null;
    let done = 0;
    let total = 0;
    for (const task of progress.values()) {
      done += task.done;
      total += task.total;
    }
    options.onTestProgress(done, total, "正在执行" + [...progress.keys()].map(kindLabel).join("、"));
  }
  let settings = initial;
  bindTestSettings(initial, next => {
    settings = next;
    saveSettings(settings);
    refreshButtons();
    options.onResultsChanged();
  });

  function refreshButtons(): void {
    for (const button of kindButtons) {
      const kind = button.dataset.nodeTestKind as NodeTestKind | undefined;
      button.disabled = !kind || scheduler.isRunning(kind) || !testEnabled(kind, settings);
    }
  }

  async function run(kind: NodeTestKind): Promise<void> {
    const entries = options.getEntries();
    if (!entries.length) {
      options.showToast("当前列表没有可测试的节点，请先导入节点或调整筛选条件", true);
      return;
    }
    const label = kindLabel(kind);
    const runToken = Symbol(kind);
    activeRuns.set(kind, runToken);
    const result = await scheduler.run([kind], entries, settings, {
      onStarted() {
        options.onTestStarted(label);
        refreshButtons();
        setStatus("");
        options.onTaskStateChanged();
      },
      onProgress(done, entryId, completedKinds) {
        if (activeRuns.get(kind) !== runToken) return;
        progress.set(kind, { done, total: entries.length });
        if (progressFrame === null) progressFrame = requestAnimationFrame(reportProgress);
        if (entryId !== undefined) options.onResultsChanged(entryId, completedKinds);
      },
    });
    if (activeRuns.get(kind) !== runToken) return;
    activeRuns.delete(kind);
    if (!result) {
      progress.delete(kind);
      if (progress.size) reportProgress();
      options.onTaskStateChanged();
      return;
    }
    refreshButtons();
    cancelProgressFrame();
    progress.delete(kind);
    if (progress.size) reportProgress();
    else options.onTestProgress(entries.length, entries.length, `${label}完成`);
    setStatus(`${label}完成：成功 ${result.succeeded}，失败 ${result.failed}，不具备条件 ${result.unavailable}`);
    options.onResultsChanged();
    options.onTaskStateChanged();
  }

  for (const button of kindButtons) {
    const kind = button.dataset.nodeTestKind as NodeTestKind | undefined;
    if (kind) button.addEventListener("click", () => void run(kind));
  }
  refreshButtons();

  return {
    getResult: scheduler.getResult,
    isRunning: scheduler.isRunning,
    isPaused: scheduler.isPaused,
    pause() {
      scheduler.pause();
      options.onTaskStateChanged();
    },
    resume() {
      scheduler.resume();
      options.onTaskStateChanged();
    },
    terminate() {
      if (!scheduler.stop()) return false;
      activeRuns.clear();
      cancelProgressFrame();
      progress.clear();
      setStatus("测试已终止");
      refreshButtons();
      options.onTestCancelled("测试");
      options.onResultsChanged();
      options.onTaskStateChanged();
      return true;
    },
    removeResults: scheduler.removeResults,
    clearResults() {
      scheduler.clearResults();
      activeRuns.clear();
      cancelProgressFrame();
      progress.clear();
      setStatus("");
      refreshButtons();
      options.onTaskStateChanged();
    },
    refreshButtons,
    getLinkDetectionSettings: () => {
      const { entryIpEnabled, entryRegionEnabled, entryTypeEnabled, exitIpEnabled, exitRegionEnabled, exitTypeEnabled } = settings;
      return { entryIpEnabled, entryRegionEnabled, entryTypeEnabled, exitIpEnabled, exitRegionEnabled, exitTypeEnabled };
    },
  };
}
