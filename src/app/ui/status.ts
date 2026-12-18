import { getStatusElements } from "./status-elements.ts";
import type { ProcessingState } from "../../modules/conversion/api.ts";

export function createStatusUi(
  getIsRunning: () => boolean,
  onLogChanged: () => void = () => {},
) {
  const dom = getStatusElements();
  let toastTimer: number | undefined;
  let followLogTail = true;

  function setValidation(message = "", warning = false) {
    dom.validation.textContent = message;
    dom.validation.hidden = !message;
    dom.validation.classList.toggle("warning", warning);
  }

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

  function updateProgress(done: number, total: number) {
    const percent = total === 0 ? 0 : Math.round((done / total) * 100);
    dom.progressBar.style.width = `${percent}%`;
    dom.progressCopy.dataset.state = getIsRunning() ? "running" : "done";
    dom.progressCopy.textContent = getIsRunning()
      ? `正在处理 ${done} / ${total} 个来源 · ${percent}%`
      : `已处理 ${done} / ${total} 个来源`;
  }

  function updateNodeTestProgress(done: number, total: number, label: string) {
    const percent = total === 0 ? 0 : Math.round((done / total) * 100);
    dom.progressBar.style.width = `${percent}%`;
    dom.progressCopy.dataset.state = done < total ? "running" : "done";
    dom.progressCopy.textContent = `${label} · ${done} / ${total} 项测试 · ${percent}%`;
  }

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
    isValidationVisible: () => !dom.validation.hidden,
    setProgressSummary: (message: string) => {
      dom.progressCopy.dataset.state = "done";
      dom.progressCopy.textContent = message;
    },
    setValidation,
    showToast,
    appendLog,
    clearLog,
    getLogContent: () => Array.from(dom.logList.children)
      .map(line => line.textContent ?? "")
      .join("\n"),
    setNodeCount: (count: number) => { dom.nodeCount.textContent = `${count.toLocaleString("zh-CN")} 个节点`; },
    setProcessingStatus,
    updateProgress,
    updateNodeTestProgress,
  };
}
