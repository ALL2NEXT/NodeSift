import type { DetectedImportInput } from "../../conversion/api.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { mountQrImport, type DecodeQr } from "./qr.ts";
import type { ImportElements } from "./elements.ts";

type DropEvent = { type: "leave" } | {
  type: "enter" | "over"; position: { x: number; y: number };
} | { type: "drop"; position: { x: number; y: number }; paths: string[] };

export interface ImportOptions {
  isRunning: () => boolean;
  setValidation: (message?: string) => void;
  isValidationVisible: () => boolean;
  showToast: (message: string, isError?: boolean) => void;
  additionalOpenButtons?: readonly HTMLButtonElement[];
  detectInput: (value: string, signal?: AbortSignal) => Promise<DetectedImportInput>;
  onConvert: () => void;
}

export function mountImportController({
  dom, isRunning, setValidation, isValidationVisible, showToast,
  additionalOpenButtons = [], detectInput, onConvert,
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
  async function readImportInput(signal?: AbortSignal): Promise<DetectedImportInput | null> {
    const value = dom.urls.value.trim();
    if (!value) {
      setValidation("请先输入订阅 URL、节点 URI 或配置内容。");
      dom.urls.focus();
      return null;
    }

    const detected = await detectInput(value, signal);
    if (detected.inputTooLarge) {
      setValidation("输入内容超过 64 MiB 上限。");
      return null;
    }
    if (detected.urls.length === 0 && detected.local.length === 0) {
      setValidation("未检测到有效的订阅 URL、节点 URI 或配置内容。");
      dom.urls.focus();
      return null;
    }

    setValidation();
    return detected;
  }

  function openDialog() {
    if (!dom.importDialog.open) dom.importDialog.showModal();
    dom.urls.focus();
  }

  function closeDialog() {
    if (dom.importDialog.open) dom.importDialog.close();
  }

  function replaceInputContent(content: string): boolean {
    if (!content.trim()) return false;
    if (new Blob([content]).size > MAX_BATCH_INPUT_BYTES) {
      showToast("导入内容超过 64 MiB 上限", true);
      return false;
    }
    dom.urls.value = content;
    setValidation();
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
      if (replaceInputContent(content)) showToast("已读取剪贴板内容");
    } catch {
      showToast("读取剪贴板失败，请检查剪贴板权限", true);
    }
  }

  // Android 智能识别窗口一次导入一个文本文件，并用文件内容替换输入框。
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
      if (replaceInputContent(content)) showToast("已读取文件内容");
    } catch (error) {
      showToast(failureFrom(error).message || "读取文件失败", true);
    }
  }

  function setInputDropTarget(active: boolean) {
    const isActive = active && !isRunning();
    dom.inputDropZone.classList.toggle("is-drop-target", isActive);
    dom.inputDropHint.hidden = !isActive;
  }

  function isInputDropPosition(position: { x: number; y: number }): boolean {
    // Tauri 返回物理像素坐标，需换算成 WebView 的 CSS 像素再判断是否落在输入框内。
    const bounds = dom.urls.getBoundingClientRect();
    const scaleFactor = window.devicePixelRatio || 1;
    const x = position.x / scaleFactor;
    const y = position.y / scaleFactor;
    return (
      x >= bounds.left &&
      x <= bounds.right &&
      y >= bounds.top &&
      y <= bounds.bottom
    );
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

      const combinedContent = contents.join("\n");
      if (replaceInputContent(combinedContent)) {
        showToast(
          contents.length === 1
            ? "已读取拖入文件"
            : `已读取 ${contents.length} 个拖入文件`,
        );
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
        // 仅处理释放在输入框上的文件，内容沿用现有文本文件读取与大小校验逻辑。
        if (isOverInput) void importDroppedFiles(payload.paths);
      })
      .catch((error) => {
        console.error("无法监听文件拖放事件", error);
      });
  }


  dom.importClipboardButton.addEventListener("click", () => void importClipboard());
  dom.importFileButton.addEventListener("click", () => void importFile());
  dom.openButton.addEventListener("click", openDialog);
  additionalOpenButtons.forEach((button) => button.addEventListener("click", openDialog));
  dom.importDialogClose.addEventListener("click", closeDialog);
  dom.importDialog.addEventListener("click", (event) => {
    if (event.target === dom.importDialog) closeDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        event.key.toLowerCase() !== "v" || dom.importDialog.open || isRunning()) return;
    const target = event.target;
    if (target instanceof Element && target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
    )) return;
    if (document.querySelector('dialog[open]:not(#import-dialog)')) return;
    event.preventDefault();
    openDialog();
    void importClipboard();
  });
  dom.urls.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      onConvert();
    }
  });
  dom.urls.addEventListener("input", () => { if (isValidationVisible()) setValidation(); });
  bindInputFileDrop();
  mountQrImport({ dom, isRunning, showToast, replaceInputContent, captureScreens, decodeQrFromImage });

  return {
    openDialog,
    closeDialog,
    readImportInput,
    setDisabled(busy: boolean) {
      if (busy) setInputDropTarget(false);
      dom.urls.disabled = busy;
      dom.importClipboardButton.disabled = busy;
      dom.importFileButton.disabled = busy;
      dom.importQrButton.disabled = busy;
    },
  };
}
