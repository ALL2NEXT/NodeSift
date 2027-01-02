import { formatSpeed, type NodeTestController, type NodeTestKind } from "../../testing/api.ts";
import {
  latencyCellColor,
  lossCellColor,
  speedCellColor,
  TABLE_CELL_COLORS,
} from "../domain/cell-colors.ts";
import { setTableCellColor } from "./cell-colors.ts";
import { textCell } from "./column.ts";

export type TestCellStateReader = ReturnType<typeof createTestCells>["testCellState"];

export function createTestCells(getNodeTestController: () => NodeTestController | undefined) {
  function testCellState(
    entryId: string,
    kind: NodeTestKind,
  ): {
    state: string;
    title: string;
    result?: NonNullable<ReturnType<NodeTestController["getResult"]>>["result"];
  } {
    const value = getNodeTestController()?.getResult(entryId, kind);
    if (!value) return { state: "idle", title: "尚未测试" };
    if (value.state === "running")
      return { state: "running", title: `${kind === "loss" ? "丢包率" : kind}测试中` };
    if (value.state === "error")
      return { state: "error", title: value.error ?? "测试失败" };
    if (value.state === "cancelled")
      return { state: "cancelled", title: value.error ?? "测试已终止" };
    if (value.state === "unavailable")
      return { state: "unavailable", title: value.error ?? "不具备该项测试条件" };
    const result = value.result;
    if (!result?.success)
      return { state: "error", title: result?.error ?? "测试失败", result };
    return { state: "done", title: "", result };
  }

  function measureCell(
    entryId: string,
    kind: "tcping" | "url204",
    valueKey: "latencyMs",
  ): HTMLTableCellElement {
    const state = testCellState(entryId, kind);
    const cell = textCell("—", `output-table-result-cell is-${state.state}`);
    if (state.title) cell.title = state.title;
    if (state.state === "running") cell.textContent = "测试中";
    else if (state.state === "error") cell.textContent = "失败";
    else if (state.state === "cancelled") cell.textContent = "已终止";
    else if (state.state === "unavailable") cell.textContent = "不具备条件";
    else if (state.result?.[valueKey] !== undefined) {
      const latency = state.result[valueKey]!;
      cell.textContent = `${latency}ms`;
      cell.title = `${kind === "tcping" ? "TCPing RTT" : "204 URL 延迟"}：${latency}ms`;
      setTableCellColor(
        cell,
        latency > 0 ? latencyCellColor(latency) : TABLE_CELL_COLORS.failure,
      );
    } else if (state.state === "done") {
      setTableCellColor(cell, TABLE_CELL_COLORS.neutral);
    }
    return cell;
  }

  function lossCell(entryId: string): HTMLTableCellElement {
    const state = testCellState(entryId, "loss");
    const cell = textCell("—", `output-table-result-cell is-${state.state}`);
    if (state.title) cell.title = state.title;
    if (state.state === "running") cell.textContent = "测试中";
    else if (state.state === "error") cell.textContent = "失败";
    else if (state.state === "cancelled") cell.textContent = "已终止";
    else if (state.state === "unavailable") cell.textContent = "不具备条件";
    else if (typeof state.result?.lossRate === "number" && Number.isFinite(state.result.lossRate)) {
      const rate = Math.max(0, Math.min(100, state.result.lossRate));
      const formattedRate = rate.toFixed(1).replace(/\.0$/, "");
      const attempts = state.result.lossAttempts;
      const successes = state.result.lossSuccesses;
      const sampleSummary = attempts !== undefined && successes !== undefined
        ? `（${successes}/${attempts} 次连接成功）`
        : "";
      cell.textContent = `${formattedRate}%`;
      cell.title = `丢包率：${formattedRate}%${sampleSummary}`;
      setTableCellColor(cell, lossCellColor(rate));
    } else if (state.state === "done") {
      setTableCellColor(cell, TABLE_CELL_COLORS.neutral);
    }
    return cell;
  }

  function speedCell(
    entryId: string,
    valueKey: "downloadMbps" | "downloadMaxMbps",
  ): HTMLTableCellElement {
    const state = testCellState(entryId, "bandwidth");
    const cell = textCell("—", `output-table-result-cell is-${state.state}`);
    if (state.title) cell.title = state.title;
    if (state.state === "running") cell.textContent = "测速中";
    else if (state.state === "error") cell.textContent = "失败";
    else if (state.state === "cancelled") cell.textContent = "已终止";
    else if (state.state === "unavailable") cell.textContent = "不具备条件";
    else if (state.result) {
      const value =
        state.result[valueKey] ??
        (valueKey === "downloadMaxMbps"
          ? state.result.downloadMbps
          : undefined);
      if (value !== undefined) {
        cell.textContent = formatSpeed(value);
        cell.title = `${valueKey === "downloadMbps" ? "平均速度" : "最大速度"}：${formatSpeed(value)}`;
        const hasMeasuredSpeed = (state.result.downloadMbps ?? 0) > 0;
        setTableCellColor(
          cell,
          hasMeasuredSpeed
            ? speedCellColor(value)
            : TABLE_CELL_COLORS.zeroSpeed,
        );
      } else {
        setTableCellColor(cell, TABLE_CELL_COLORS.neutral);
      }
    }
    return cell;
  }

  function speedSamplesCell(entryId: string): HTMLTableCellElement {
    const state = testCellState(entryId, "bandwidth");
    const cell = document.createElement("td");
    cell.className = `output-table-result-cell output-table-spark-cell is-${state.state}`;
    if (state.state === "running") {
      cell.textContent = "测速中";
      return cell;
    }
    if (state.state === "error") {
      cell.textContent = "失败";
      cell.title = state.title;
      return cell;
    }
    if (state.state === "cancelled") {
      cell.textContent = "已终止";
      cell.title = state.title;
      return cell;
    }
    if (state.state === "unavailable") {
      cell.textContent = "不具备条件";
      cell.title = state.title;
      return cell;
    }
    const samples = state.result?.downloadSamples ?? [];
    if (!samples.length) {
      cell.textContent = "—";
      cell.title = state.title || "没有逐秒样本";
      return cell;
    }
    const chart = document.createElement("span");
    chart.className = "speed-sparkline";
    chart.setAttribute("role", "img");
    chart.setAttribute("aria-label", "每秒下载速度趋势");
    const peak = Math.max(...samples.map((sample) => sample.mbps), 0.01);
    for (const sample of samples) {
      const bar = document.createElement("i");
      bar.className = "speed-sparkline-bar";
      bar.style.height = `${Math.max(8, (sample.mbps / peak) * 100)}%`;
      chart.append(bar);
    }
    cell.title = samples
      .map((sample) => `${sample.durationMs}ms：${formatSpeed(sample.mbps)}`)
      .join("\n");
    cell.append(chart);
    return cell;
  }

  return { testCellState, measureCell, lossCell, speedCell, speedSamplesCell };
}
