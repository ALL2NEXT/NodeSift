import { getElement } from "../../shared/ui/element.ts";

export function getStatusElements() {
  return {
    taskProgress: getElement<HTMLDivElement>("task-progress"),
    taskControls: getElement<HTMLDivElement>("task-controls"),
    taskPauseButton: getElement<HTMLButtonElement>("task-pause-button"),
    taskPauseIcon: getElement<HTMLButtonElement>("task-pause-button")
      .querySelector<SVGUseElement>("use")!,
    taskStopButton: getElement<HTMLButtonElement>("task-stop-button"),
    progressCopy: getElement<HTMLDivElement>("progress-copy"),
    progressTrack: getElement<HTMLDivElement>("progress-track"),
    progressBar: getElement<HTMLSpanElement>("progress-bar"),
    processingStatus: getElement<HTMLSpanElement>("processing-status"),
    nodeCount: getElement<HTMLDivElement>("node-count"),
    logPanel: getElement<HTMLDetailsElement>("log-panel"),
    logList: getElement<HTMLDivElement>("log-list"),
    clearLogButton: getElement<HTMLButtonElement>("clear-log-button"),
    toast: getElement<HTMLDivElement>("toast"),
  };
}

export type StatusElements = ReturnType<typeof getStatusElements>;
