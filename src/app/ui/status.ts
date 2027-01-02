import { getStatusElements } from "./status-elements.ts";
import type { ProcessingState } from "../../modules/conversion/api.ts";

interface TaskActions {
  paused: boolean;
  toggle: () => void;
  terminate: () => void;
}

type ProgressSnapshot =
  | { kind: "idle" }
  | { kind: "conversion"; done: number; total: number }
  | { kind: "test"; done: number; total: number; label: string }
  | { kind: "summary"; message: string; state: "done" | "warning" | "error"; percent: number };

export function createStatusUi(
  getIsRunning: () => boolean,
  onLogChanged: () => void = () => {},
) {
  const dom = getStatusElements();
  let toastTimer: number | undefined;
  let followLogTail = true;
  let taskActions: TaskActions | null = null;
  let progressSnapshot: ProgressSnapshot = { kind: "idle" };

  function showToast(message: string, error = false) {
    window.clearTimeout(toastTimer);
    dom.toast.textContent = message;
    dom.toast.classList.toggle("error", error);
    dom.toast.classList.add("visible");
    toastTimer = window.setTimeout(
      () => dom.toast.classList.remove("visible"),
      3200,
    );
  }

  function appendLog(message: string, error = false) {
    const wasAtTail = followLogTail;
    const line = document.createElement("div");
    line.className = error ? "log-line error" : "log-line";
    const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    line.textContent = `[${time}] ${message}`;
    dom.logList.append(line);
    if (dom.logPanel.open && wasAtTail)
      dom.logList.scrollTop = dom.logList.scrollHeight;
    onLogChanged();
  }

  function clearLog() {
    dom.logList.replaceChildren();
    followLogTail = true;
    onLogChanged();
  }

  function setProcessingStatus(label: string, state: ProcessingState) {
    dom.processingStatus.textContent = label;
    dom.processingStatus.dataset.state = state;
    dom.processingStatus.hidden = state === "idle" || !label;
  }

  function renderProgress() {
    let percent = 0;
    let state: "idle" | "running" | "paused" | "done" | "warning" | "error" = "idle";
    let message = "准备就绪";
    let detail = message;
    const paused = taskActions?.paused ?? false;
    if (progressSnapshot.kind === "conversion") {
      const { done, total } = progressSnapshot;
      percent = total === 0 ? 0 : Math.round((done / total) * 100);
      if (getIsRunning() && total === 0) {
        state = paused ? "paused" : "running";
        message = paused ? "已暂停" : "正在识别输入";
        detail = message;
      } else if (getIsRunning()) {
        state = paused ? "paused" : "running";
        message = `${paused ? "已暂停" : "正在处理"} ${done}/${total} ${percent}%`;
        detail = `${paused ? "已暂停 · " : "正在处理 "}${done} / ${total} 个来源 · ${percent}%`;
      } else {
        state = "done";
        message = `已处理 ${done} / ${total} 个来源`;
        detail = message;
      }
    } else if (progressSnapshot.kind === "test") {
      const { done, total, label } = progressSnapshot;
      percent = total === 0 ? 0 : Math.round((done / total) * 100);
      const complete = total > 0 && done >= total;
      if (!complete) {
        state = paused ? "paused" : "running";
        const taskLabel = label.replace(/^正在执行/, "");
        message = paused
          ? `已暂停 ${taskLabel} · ${percent}%`
          : `${taskLabel} ${done}/${total} ${percent}%`;
        detail = paused
          ? `已暂停 · ${taskLabel} · ${done} / ${total} 项测试 · ${percent}%`
          : `${label} · ${done} / ${total} 项测试 · ${percent}%`;
      } else {
        state = "done";
        message = `${label} · ${done} / ${total} 项测试 · ${percent}%`;
        detail = message;
      }
    } else if (progressSnapshot.kind === "summary") {
      percent = progressSnapshot.percent;
      state = progressSnapshot.state;
      message = progressSnapshot.message;
      detail = message;
    }
    dom.taskProgress.dataset.state = state;
    dom.progressCopy.dataset.state = state === "paused" ? "warning" : state;
    if (dom.progressCopy.textContent !== message) dom.progressCopy.textContent = message;
    dom.progressCopy.title = detail;
    dom.progressBar.style.width = `${percent}%`;
    dom.progressTrack.setAttribute("aria-valuenow", `${percent}`);
  }

  function updateProgress(done: number, total: number) {
    progressSnapshot = { kind: "conversion", done, total };
    renderProgress();
  }

  function updateNodeTestProgress(done: number, total: number, label: string) {
    progressSnapshot = { kind: "test", done, total, label };
    renderProgress();
  }

  function resetProgress() {
    progressSnapshot = { kind: "idle" };
    renderProgress();
  }

  function setTaskActions(actions: TaskActions | null) {
    taskActions = actions;
    dom.taskControls.hidden = !actions;
    dom.taskPauseButton.disabled = !actions;
    dom.taskStopButton.disabled = !actions;
    const paused = actions?.paused ?? false;
    dom.taskPauseIcon.setAttribute("href", paused ? "/icons/ui.svg#icon-play" : "/icons/ui.svg#icon-pause");
    dom.taskPauseButton.title = paused ? "继续" : "暂停";
    dom.taskPauseButton.setAttribute("aria-label", paused ? "继续任务" : "暂停任务");
    dom.taskPauseButton.setAttribute("aria-pressed", `${paused}`);
    renderProgress();
  }

  function setProgressSummary(
    message: string,
    state: "done" | "warning" | "error" = "done",
  ) {
    const retainedPercent = progressSnapshot.kind === "conversion"
      ? (progressSnapshot.total === 0 ? 0 : Math.round((progressSnapshot.done / progressSnapshot.total) * 100))
      : progressSnapshot.kind === "test"
        ? (progressSnapshot.total === 0 ? 0 : Math.round((progressSnapshot.done / progressSnapshot.total) * 100))
        : progressSnapshot.kind === "summary"
          ? progressSnapshot.percent
          : 0;
    progressSnapshot = {
      kind: "summary",
      message,
      state,
      percent: state === "done" ? 100 : retainedPercent,
    };
    renderProgress();
  }

  dom.taskPauseButton.addEventListener("click", () => {
    taskActions?.toggle();
  });
  dom.taskStopButton.addEventListener("click", () => {
    if (!taskActions) return;
    dom.taskPauseButton.disabled = true;
    dom.taskStopButton.disabled = true;
    taskActions.terminate();
  });

  dom.logList.addEventListener("scroll", () => {
    if (dom.logList.clientHeight === 0) return;
    followLogTail = dom.logList.scrollTop + dom.logList.clientHeight >=
      dom.logList.scrollHeight - 8;
  }, { passive: true });
  dom.logPanel.addEventListener("toggle", () => {
    if (dom.logPanel.open && followLogTail)
      dom.logList.scrollTop = dom.logList.scrollHeight;
  });

  dom.clearLogButton.addEventListener("click", clearLog);

  return {
    setProgressSummary,
    showToast,
    appendLog,
    clearLog,
    getLogContent: () => Array.from(dom.logList.children)
      .map(line => line.textContent ?? "")
      .join("\n"),
    setNodeCount: (count: number) => { dom.nodeCount.textContent = `${count.toLocaleString("zh-CN")} 个节点`; },
    setProcessingStatus,
    setTaskActions,
    resetProgress,
    updateProgress,
    updateNodeTestProgress,
  };
}
