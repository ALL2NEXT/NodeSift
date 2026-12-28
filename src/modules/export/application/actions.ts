import { invokeNative } from "../../../core/ipc/transport.ts";
import { save } from "../../../core/desktop/dialog.ts";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import type { NodeRow } from "../../node/api.ts";
import { copyText } from "../data/clipboard.ts";
import { buildLossyConversionLog } from "../domain/lossy-log.ts";
import type {
  OutputExportLimits,
  OutputTableSnapshot,
} from "../../../shared/model/table-export.ts";

export interface OutputActionsDependencies {
  getOutputEntries: () => readonly NodeRow[];
  getOutputUris: () => string[];
  getRunLogContent: () => string;
  buildExportSnapshot: (limits?: OutputExportLimits) => OutputTableSnapshot;
  writeWorkbook: (
    snapshot: OutputTableSnapshot,
  ) => Promise<{ contentBase64: string; bytes: number }>;
  setExportInProgress: (inProgress: boolean) => void;
  showToast: (message: string, isError?: boolean) => void;
}

const MAX_XLSX_CELLS = 500_000;
const MAX_PNG_CELLS = 300_000;

export function createOutputActions({
  getOutputEntries,
  getOutputUris,
  getRunLogContent,
  buildExportSnapshot,
  writeWorkbook,
  setExportInProgress,
  showToast,
}: OutputActionsDependencies) {
  function safeFilePart(value: string): string {
    return value.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 48) || "output";
  }

  function defaultSaveName(fileName = "all"): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `NodeSift-${safeFilePart(fileName)}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`;
  }

  function defaultExcelSaveName(fileName = "all"): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `NodeSift-${safeFilePart(fileName)}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.xlsx`;
  }

  function defaultPngSaveName(fileName = "all"): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `NodeSift-table-${safeFilePart(fileName)}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.png`;
  }

  function bytesToBase64(bytes: Uint8Array): string {
    const chunks: string[] = [];
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(
        String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)),
      );
    }
    return btoa(chunks.join(""));
  }

  async function copyUris(uris: string[]) {
    if (!uris.length) return showToast("当前列表没有可导出的节点 URI", true);
    try {
      await copyText(uris.join("\n"));
      showToast(`已复制 ${uris.length} 个节点 URI`);
    } catch {
      showToast("复制失败，请手动选择文本框内容", true);
    }
  }

  async function copyOutput() {
    await copyUris(getOutputUris());
  }

  async function saveUris(uris: string[], fileName: string) {
    if (!uris.length) return showToast("当前列表没有可导出的节点 URI", true);
    try {
      const path = await save({
        defaultPath: defaultSaveName(fileName),
        filters: [{ name: "文本文件", extensions: ["txt"] }],
      });
      if (!path) return;
      await invokeNative("save_text_file", {
        path,
        content: uris.join("\n"),
      });
      showToast(`已保存 ${uris.length} 个节点 URI`);
    } catch (error) {
      showToast(failureFrom(error).message || "保存文件失败", true);
    }
  }

  async function saveOutput() {
    await saveUris(getOutputUris(), "all");
  }

  async function saveRunLog() {
    const content = getRunLogContent();
    if (!content.trim()) return showToast("暂无可导出的运行日志", true);

    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    const timePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    try {
      setExportInProgress(true);
      const path = await save({
        defaultPath: `NodeSift-run-log-${timePart}.txt`,
        filters: [{ name: "文本文件", extensions: ["txt"] }],
      });
      if (!path) return;
      await invokeNative("save_text_file", { path, content });
      showToast(`已导出 ${content.split("\n").filter(Boolean).length} 条运行日志`);
    } catch (error) {
      showToast(failureFrom(error).message || "导出运行日志失败", true);
    } finally {
      setExportInProgress(false);
    }
  }

  async function saveOutputTableAsExcel() {
    if (!getOutputEntries().length) return showToast("当前列表没有可导出的节点，请先导入节点或调整筛选条件", true);

    try {
      const path = await save({
        defaultPath: defaultExcelSaveName("all"),
        filters: [{ name: "Excel 工作簿", extensions: ["xlsx"] }],
      });
      if (!path) return;

      setExportInProgress(true);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const snapshot = buildExportSnapshot({ maxCells: MAX_XLSX_CELLS });
      if (snapshot.rows.length === 0) return;
      const workbook = await writeWorkbook(snapshot);
      if (workbook.bytes > MAX_BATCH_INPUT_BYTES) {
        throw new Error("Excel 文件超过 64 MiB，无法保存");
      }
      await invokeNative("save_xlsx_file", {
        path,
        contentBase64: workbook.contentBase64,
      });
      showToast(`已保存 ${snapshot.rows.length} 个节点的 Excel 表格`);
    } catch (error) {
      showToast(failureFrom(error).message || "导出 Excel 表格失败", true);
    } finally {
      setExportInProgress(false);
    }
  }

  async function saveOutputTableAsPng() {
    if (!getOutputEntries().length) return showToast("当前列表没有可导出的节点，请先导入节点或调整筛选条件", true);

    try {
      const path = await save({
        defaultPath: defaultPngSaveName("all"),
        filters: [{ name: "PNG 图片", extensions: ["png"] }],
      });
      if (!path) return;

      setExportInProgress(true);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const snapshot = buildExportSnapshot({ maxCells: MAX_PNG_CELLS });
      if (snapshot.rows.length === 0) return;
      const { renderOutputTablePng } = await import(
        "../data/table-png.ts"
      );
      const bytes = await renderOutputTablePng(snapshot);
      if (bytes.byteLength > MAX_BATCH_INPUT_BYTES) {
        throw new Error("PNG 图片超过 64 MiB，无法保存");
      }
      await invokeNative("save_png_file", {
        path,
        contentBase64: bytesToBase64(bytes),
      });
      showToast(`已保存 ${snapshot.rows.length} 个节点的 PNG 表格图片`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : failureFrom(error).message;
      showToast(message || "导出 PNG 表格失败", true);
    } finally {
      setExportInProgress(false);
    }
  }

  async function saveLossyConversionLog() {
    const entries = getOutputEntries().filter(
      (entry) => entry.conversionStatus === "lossy",
    );
    if (!entries.length) return showToast("暂无可导出的有损转换日志", true);

    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    const timePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    try {
      const path = await save({
        defaultPath: `NodeSift-lossy-conversion-${timePart}.json`,
        filters: [{ name: "JSON 文件", extensions: ["json"] }],
      });
      if (!path) return;

      setExportInProgress(true);
      const report = buildLossyConversionLog(entries, {
        scope: "all",
      });
      const content = JSON.stringify(report, null, 2);
      if (new TextEncoder().encode(content).byteLength > MAX_BATCH_INPUT_BYTES)
        throw new Error("有损转换日志超过 64 MiB，无法保存");
      await invokeNative("save_diagnostics_file", { path, content });
      showToast(`已导出 ${entries.length} 个有损节点的转换日志`);
    } catch (error) {
      showToast(failureFrom(error).message || "导出有损转换日志失败", true);
    } finally {
      setExportInProgress(false);
    }
  }

  return {
    copyOutput,
    saveOutput,
    saveRunLog,
    saveOutputTableAsExcel,
    saveOutputTableAsPng,
    saveLossyConversionLog,
  };
}
