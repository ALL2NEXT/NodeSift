import { getElement } from "../../shared/ui/element.ts";

export function getStatusElements() {
  return {
    progressCopy: getElement<HTMLDivElement>("progress-copy"),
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
