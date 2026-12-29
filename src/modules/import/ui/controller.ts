import type { DetectedImportInput } from "../../conversion/api.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { mountDropdownMenu } from "../../../shared/ui/menu.ts";
import { mountQrImport, type DecodeQr } from "./qr.ts";
import type { ImportElements } from "./elements.ts";

type DropEvent = { type: "leave" } | {
  type: "enter" | "over"; position: { x: number; y: number };
} | { type: "drop"; position: { x: number; y: number }; paths: string[] };

export interface ImportOptions {
  isRunning: () => boolean;
  showToast: (message: string, isError?: boolean) => void;
  detectInput: (value: string, signal?: AbortSignal) => Promise<DetectedImportInput>;
  onConvert: () => void;
}

export function mountImportController({
  dom, isRunning, showToast, detectInput, onConvert,
  readText, pickFile, readFile, listenForDrops, captureScreens, decodeQrFromImage,
}: ImportOptions & {
  dom: ImportElements;
  readText: () => Promise<string>;
  pickFile: () => Promise<string | null>;
  readFile: (path: string) => Promise<string>;
  listenForDrops: (handler: (event: DropEvent) => void) => Promise<() => void>;
  captureScreens: () => Promise<string[]>;
  decodeQrFromImage: DecodeQr;
}) {
  const menu = mountDropdownMenu(dom.importMenu);
  let pendingContent: string | null = null;

  async function readImportInput(signal?: AbortSignal): Promise<DetectedImportInput | null> {
    const value = pendingContent?.trim() ?? "";
    pendingContent = null;
    if (!value) return null;
    if (new Blob([value]).size > MAX_BATCH_INPUT_BYTES) {
      showToast("导入内容超过 64 MiB 上限", true);
      return null;
    }

    let detected: DetectedImportInput;
    try {
      detected = await detectInput(value, signal);
    } catch (error) {
      const failure = failureFrom(error);
      if (failure.code !== "cancelled") showToast(failure.message, true);
      return null;
    }
    if (detected.inputTooLarge) {
      showToast("输入内容超过 64 MiB 上限", true);
      return null;
    }
    if (detected.urls.length === 0 && detected.local.length === 0) {
      showToast("未检测到有效的订阅 URL、节点 URI 或配置内容", true);
      return null;
    }
    return detected;
  }

  function acceptImportedContent(content: string): boolean {
    if (isRunning()) return false;
    const value = content.trim();
    if (!value) {
      showToast("导入内容为空", true);
      return false;
    }
    if (new Blob([value]).size > MAX_BATCH_INPUT_BYTES) {
      showToast("导入内容超过 64 MiB 上限", true);
      return false;
    }
    pendingContent = value;
    onConvert();
    return true;
  }

  async function importClipboard() {
    if (isRunning()) return;
    try {
      const content = (await readText()).trim();
      if (!content) {
        showToast("剪贴板为空", true);
        return;
      }
      if (acceptImportedContent(content)) showToast("已读取剪贴板");
    } catch {
      showToast("读取剪贴板失败，请检查剪贴板权限", true);
    }
  }

  async function importFile() {
    if (isRunning()) return;
    try {
      const selected = await pickFile();
      if (typeof selected !== "string") return;
      const content = await readFile(selected);
      if (!content.trim()) {
        showToast("文件内容为空", true);
        return;
      }
      if (acceptImportedContent(content)) showToast("已读取文件");
    } catch (error) {
      showToast(failureFrom(error).message || "读取文件失败", true);
    }
  }

  function setInputDropTarget(active: boolean) {
    const isActive = active && !isRunning();
    dom.openButton.classList.toggle("is-drop-target", isActive);
    dom.emptyImportActions.classList.toggle("is-drop-target", isActive);
  }

  function isInputDropPosition(position: { x: number; y: number }): boolean {
    const scaleFactor = window.devicePixelRatio || 1;
    const x = position.x / scaleFactor;
    const y = position.y / scaleFactor;
    return [dom.openButton, dom.emptyImportActions].some((target) => {
      const bounds = target.getBoundingClientRect();
      if (bounds.width === 0 || bounds.height === 0) return false;
      return x >= bounds.left && x <= bounds.right &&
        y >= bounds.top && y <= bounds.bottom;
    });
  }

  async function importDroppedFiles(paths: string[]) {
    if (isRunning() || paths.length === 0) return;

    try {
      const contents: string[] = [];
      let totalBytes = 0;
      for (const path of new Set(paths)) {
        const content = await readFile(path);
        if (content.trim()) {
          totalBytes += new Blob([content]).size;
          if (totalBytes > MAX_BATCH_INPUT_BYTES) {
            showToast("导入内容超过 64 MiB 上限", true);
            return;
          }
          contents.push(content);
        }
      }
      if (contents.length === 0) {
        showToast("拖入的文件内容为空", true);
        return;
      }
      if (acceptImportedContent(contents.join("\n"))) {
        showToast(contents.length === 1 ? "已读取拖入文件" : `已读取 ${contents.length} 个拖入文件`);
      }
    } catch (error) {
      showToast(failureFrom(error).message || "读取拖入文件失败", true);
    }
  }

  function bindInputFileDrop() {
    void listenForDrops((payload) => {
      if (payload.type === "leave") {
        setInputDropTarget(false);
        return;
      }
      const isOverInput = isInputDropPosition(payload.position);
      setInputDropTarget(isOverInput);
      if (payload.type !== "drop") return;
      setInputDropTarget(false);
      if (isOverInput) void importDroppedFiles(payload.paths);
    }).catch((error) => {
      console.error("无法监听文件拖放事件", error);
    });
  }

  dom.importActions.clipboard.addEventListener("click", () => void importClipboard());
  dom.importActions.file.addEventListener("click", () => void importFile());
  dom.emptyImportClipboardButton.addEventListener("click", () => void importClipboard());
  dom.emptyImportFileButton.addEventListener("click", () => void importFile());

  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        event.key.toLowerCase() !== "v" || isRunning()) return;
    const target = event.target;
    if (target instanceof Element && target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
    )) return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    void importClipboard();
  });
  bindInputFileDrop();
  mountQrImport({
    dom,
    isRunning,
    showToast,
    replaceInputContent: acceptImportedContent,
    captureScreens,
    decodeQrFromImage,
  });

  return {
    readImportInput,
    setDisabled(busy: boolean) {
      if (busy) {
        setInputDropTarget(false);
        menu.close();
      }
      dom.openButton.disabled = busy;
      for (const button of [
        dom.importActions.clipboard,
        dom.importActions.file,
        dom.importActions.qr,
        dom.emptyImportClipboardButton,
        dom.emptyImportFileButton,
        dom.emptyImportQrButton,
      ]) {
        button.disabled = busy;
      }
    },
  };
}
