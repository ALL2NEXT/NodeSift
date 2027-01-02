import type { NodeRow } from "../../node/api.ts";
import type {
  NodeTestController,
  NodeTestKind,
  NodeTestResponse,
} from "../../testing/api.ts";
import {
  formatSpeed,
  ipDetectionView,
  ipFamilyStatusLabel,
  ipStackLabel,
} from "../../testing/api.ts";
import type { RegionSummary, RegionView } from "../../location/api.ts";
import type {
  OutputExportLimits,
  OutputTableCellSnapshot,
  OutputTableCellStyleSnapshot,
  OutputTableSnapshot,
} from "../../../shared/model/table-export.ts";
import {
  latencyCellColor,
  lossCellColor,
  speedCellColor,
  TABLE_CELL_COLORS,
  tableCellColors,
  type RGBColor,
} from "../domain/cell-colors.ts";
import { OUTPUT_PROTOCOLS, OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE } from "../domain/columns.ts";
import { getProtocolLayers } from "../domain/protocol-layers.ts";

export interface OutputExportColumn {
  key: string;
  label: string;
  width: number;
  className?: string;
}

interface OutputExportDependencies {
  getEntries: () => readonly NodeRow[];
  getTesting: () => NodeTestController | undefined;
  getRegions: () => RegionView;
  getColumns: () => OutputExportColumn[];
  getColumnWidths: (columns: readonly OutputExportColumn[]) => number[];
}

interface CellContent {
  text: string;
  note?: string;
  colors?: { backgroundColor: string; color: string };
  primary?: boolean;
  sparklineDataUrl?: string;
}

interface TestCell {
  state: string;
  title: string;
  result?: NodeTestResponse;
}

const FONT_FAMILY = '"Segoe UI", "Microsoft YaHei UI", sans-serif';
const MONO_FONT = '"Cascadia Code", Consolas, monospace';
const NO_BORDER = { color: "transparent", style: "none", width: "0px" };
const GRID_BORDER = { color: "#dde3ea", style: "solid", width: "1px" };
const styleCache = new Map<string, OutputTableCellStyleSnapshot>();

const CONVERSION_COLORS = {
  complete: { backgroundColor: "#f0fdf4", color: "#166534" },
  lossy: { backgroundColor: "#fffbeb", color: "#92400e" },
  invalid: { backgroundColor: "#fef2f2", color: "#991b1b" },
  unsupported: { backgroundColor: "#f8fafc", color: "#475569" },
} as const;

const RESULT_COLORS = {
  idle: { backgroundColor: "#f1f5f9", color: "#64748b" },
  running: { backgroundColor: "#fef3c7", color: "#92400e" },
  error: { backgroundColor: "#fee2e2", color: "#b91c1c" },
  cancelled: { backgroundColor: "#ffedd5", color: "#9a3412" },
  unavailable: { backgroundColor: "#f8fafc", color: "#64748b" },
} as const;

function alignment(column?: OutputExportColumn): "left" | "center" | "right" {
  if (column?.className?.includes("is-left")) return "left";
  if (column?.className?.includes("is-right")) return "right";
  return "center";
}

function styleFor(options: {
  align?: "left" | "center" | "right";
  backgroundColor?: string;
  color?: string;
  fontWeight?: string;
  fontSize?: string;
  fontFamily?: string;
  primary?: boolean;
  header?: boolean;
}): OutputTableCellStyleSnapshot {
  const align = options.align ?? "center";
  const backgroundColor = options.backgroundColor ?? "#ffffff";
  const color = options.color ?? "#263449";
  const fontWeight = options.fontWeight ?? "400";
  const fontSize = options.fontSize ?? "12px";
  const fontFamily = options.fontFamily ?? FONT_FAMILY;
  const key = [align, backgroundColor, color, fontWeight, fontSize, fontFamily, options.primary, options.header].join("|");
  const cached = styleCache.get(key);
  if (cached) return cached;
  const style: OutputTableCellStyleSnapshot = {
    color,
    backgroundColor,
    fontFamily,
    fontSize,
    fontWeight,
    fontStyle: "normal",
    textAlign: align,
    verticalAlign: "middle",
    padding: { top: "3px", right: "8px", bottom: "3px", left: "8px" },
    ...(options.primary ? {
      textColor: "#172033",
      textFontFamily: fontFamily,
      textFontSize: "13px",
      textFontWeight: "600",
      textFontStyle: "normal",
    } : {}),
    borders: options.header
      ? {
          top: NO_BORDER,
          right: GRID_BORDER,
          bottom: { color: "#cbd5e1", style: "solid", width: "1px" },
          left: NO_BORDER,
        }
      : {
          top: NO_BORDER,
          right: GRID_BORDER,
          bottom: GRID_BORDER,
          left: NO_BORDER,
        },
  };
  styleCache.set(key, style);
  return style;
}

function headerStyle(column: OutputExportColumn): OutputTableCellStyleSnapshot {
  return styleFor({
    align: alignment(column),
    backgroundColor: "#edf2f7",
    color: "#334155",
    fontWeight: "650",
    header: true,
  });
}

function testState(
  testing: NodeTestController | undefined,
  entryId: string,
  kind: NodeTestKind,
): TestCell {
  const value = testing?.getResult(entryId, kind);
  if (!value) return { state: "idle", title: "尚未测试" };
  if (value.state === "running") return { state: "running", title: "测试中" };
  if (value.state === "cancelled") {
    return { state: "cancelled", title: value.error ?? "测试已终止" };
  }
  if (value.state === "unavailable") {
    return { state: "unavailable", title: value.error ?? "不具备该项测试条件" };
  }
  if (value.state === "error") {
    return { state: "error", title: value.error ?? "测试失败", result: value.result };
  }
  if (!value.result?.success) {
    return { state: "error", title: value.result?.error ?? "测试失败", result: value.result };
  }
  return { state: "done", title: "", result: value.result };
}

function failedStateText(state: string): string | null {
  if (state === "running") return "测试中";
  if (state === "error") return "失败";
  if (state === "cancelled") return "已终止";
  if (state === "unavailable") return "不具备条件";
  return null;
}

function colored(colors: RGBColor) {
  return tableCellColors(colors);
}

function measureCell(
  testing: NodeTestController | undefined,
  entryId: string,
  kind: "tcping" | "url204",
): CellContent {
  const state = testState(testing, entryId, kind);
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done") return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  const latency = state.result?.latencyMs;
  if (latency === undefined) return { text: "—", note: state.title };
  return {
    text: `${latency}ms`,
    note: `${kind === "tcping" ? "TCPing RTT" : "204 URL 延迟"}：${latency}ms`,
    colors: colored(latency > 0 ? latencyCellColor(latency) : TABLE_CELL_COLORS.failure),
  };
}

function lossCell(testing: NodeTestController | undefined, entryId: string): CellContent {
  const state = testState(testing, entryId, "loss");
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done") return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  const raw = state.result?.lossRate;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return { text: "—", note: state.title };
  const rate = Math.max(0, Math.min(100, raw));
  const formatted = rate.toFixed(1).replace(/\.0$/, "");
  const attempts = state.result?.lossAttempts;
  const successes = state.result?.lossSuccesses;
  const samples = attempts !== undefined && successes !== undefined
    ? `（${successes}/${attempts} 次连接成功）`
    : "";
  return {
    text: `${formatted}%`,
    note: `丢包率：${formatted}%${samples}`,
    colors: colored(lossCellColor(rate)),
  };
}

function speedCell(
  testing: NodeTestController | undefined,
  entryId: string,
  key: "downloadMbps" | "downloadMaxMbps",
): CellContent {
  const state = testState(testing, entryId, "bandwidth");
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done") return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  const value = state.result?.[key] ??
    (key === "downloadMaxMbps" ? state.result?.downloadMbps : undefined);
  if (value === undefined) return { text: "—", note: state.title };
  const measured = (state.result?.downloadMbps ?? 0) > 0;
  return {
    text: formatSpeed(value),
    note: `${key === "downloadMbps" ? "平均速度" : "最大速度"}：${formatSpeed(value)}`,
    colors: colored(measured ? speedCellColor(value) : TABLE_CELL_COLORS.zeroSpeed),
  };
}

function sparklineDataUrl(samples: readonly { mbps: number }[]): string | undefined {
  if (!samples.length || typeof document === "undefined") return undefined;
  const width = 112;
  const height = 24;
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.scale(2, 2);
  const peak = Math.max(...samples.map(sample => sample.mbps), 0.01);
  const gap = 2;
  const barWidth = Math.max(2, (width - gap * (samples.length - 1)) / samples.length);
  context.fillStyle = "#2fb8d6";
  samples.forEach((sample, index) => {
    const barHeight = Math.max(2, (sample.mbps / peak) * (height - 2));
    context.fillRect(index * (barWidth + gap), height - 1 - barHeight, barWidth, barHeight);
  });
  context.fillStyle = "#b9d4f0";
  context.fillRect(0, height - 1, width, 1);
  return canvas.toDataURL("image/png");
}

function speedSamplesCell(testing: NodeTestController | undefined, entryId: string): CellContent {
  const state = testState(testing, entryId, "bandwidth");
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  const samples = state.result?.downloadSamples ?? [];
  if (!samples.length) return { text: "—", note: state.title || "没有逐秒样本" };
  return {
    text: "",
    note: samples.map(sample => `${sample.durationMs}ms：${formatSpeed(sample.mbps)}`).join("\n"),
    sparklineDataUrl: sparklineDataUrl(samples),
  };
}

function detectionEnabled(
  testing: NodeTestController | undefined,
  kind: "entry" | "exit",
  category: "ip" | "region" | "type",
): boolean {
  const settings = testing?.getLinkDetectionSettings();
  if (!settings) return true;
  if (kind === "entry") {
    return category === "ip" ? settings.entryIpEnabled
      : category === "region" ? settings.entryRegionEnabled : settings.entryTypeEnabled;
  }
  return category === "ip" ? settings.exitIpEnabled
    : category === "region" ? settings.exitRegionEnabled : settings.exitTypeEnabled;
}

function ipDetails(result: NodeTestResponse): string {
  const view = ipDetectionView(result);
  const lines: string[] = [];
  if (view.ipv4.length) lines.push(`IPv4：${view.ipv4.join(", ")}`);
  else if (view.ipv4Status !== "not-tested") lines.push(`IPv4：${ipFamilyStatusLabel(view.ipv4Status)}`);
  if (view.ipv6.length) lines.push(`IPv6：${view.ipv6.join(", ")}`);
  else if (view.ipv6Status !== "not-tested") lines.push(`IPv6：${ipFamilyStatusLabel(view.ipv6Status)}`);
  if (result.ipv4Error) lines.push(`IPv4 错误：${result.ipv4Error}`);
  if (result.ipv6Error) lines.push(`IPv6 错误：${result.ipv6Error}`);
  if (result.detectionTimeMs !== undefined) lines.push(`检测耗时：${result.detectionTimeMs}ms`);
  if (view.count > 0) lines.push(`共 ${view.count} 个地址`);
  return lines.join("\n") || "尚未测试";
}

function ipCell(
  testing: NodeTestController | undefined,
  entryId: string,
  kind: "entry" | "exit",
): CellContent {
  if (!detectionEnabled(testing, kind, "ip")) {
    return { text: "—", note: "未启用 IP 地址检测" };
  }
  const state = testState(testing, entryId, kind);
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done" || !state.result) return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  const view = ipDetectionView(state.result);
  if (!view.addresses.length) {
    return {
      text: view.ipv4Status === "empty" || view.ipv6Status === "empty" ? "无记录" : "未知",
      note: ipDetails(state.result),
    };
  }
  return {
    text: `${view.addresses[0]}${view.addresses.length > 1 ? ` +${view.addresses.length - 1}` : ""}`,
    note: ipDetails(state.result),
  };
}

function stackCell(
  testing: NodeTestController | undefined,
  entryId: string,
  kind: "entry" | "exit",
): CellContent {
  if (!detectionEnabled(testing, kind, "ip")) return { text: "—", note: "未启用 IP 地址检测" };
  const state = testState(testing, entryId, kind);
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done" || !state.result) return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  const view = ipDetectionView(state.result);
  if (view.stack === "unknown") return { text: "—", note: "IP 栈：未知" };
  return { text: ipStackLabel(view.stack), note: `IP 栈：${ipStackLabel(view.stack)}` };
}

function regionCell(
  testing: NodeTestController | undefined,
  regions: RegionView,
  entryId: string,
  kind: "entry" | "exit",
): CellContent {
  if (!detectionEnabled(testing, kind, "region")) {
    return { text: "—", note: "未启用地区分析" };
  }
  const summary: RegionSummary = regions.getNodeRegionSummary(entryId, kind);
  if (summary.state === "detected") {
    const names = summary.names.join("、") || "未知";
    return { text: names, note: `识别地区：${names}` };
  }
  if (summary.state === "pending") {
    return {
      text: summary.names.length ? `${summary.names.join("、")}（查询中）` : "查询中",
      note: "地区查询中",
      colors: RESULT_COLORS.running,
    };
  }
  if (summary.state === "failed") {
    return { text: "失败", note: "地区查询失败", colors: RESULT_COLORS.error };
  }
  if (summary.state === "unavailable") {
    return { text: "不具备条件", note: "不具备地区检测条件", colors: RESULT_COLORS.unavailable };
  }
  if (summary.state === "unrecognized") {
    return { text: "未知", note: "检测已完成，但没有识别到地区" };
  }
  return { text: "—", note: "尚未检测地区", colors: RESULT_COLORS.idle };
}

function typeCell(
  testing: NodeTestController | undefined,
  entryId: string,
  kind: "entry" | "exit",
): CellContent {
  if (!detectionEnabled(testing, kind, "type")) return { text: "—", note: "未启用类型分析" };
  const state = testState(testing, entryId, kind);
  const failed = failedStateText(state.state);
  if (failed) return { text: failed, note: state.title, colors: RESULT_COLORS[state.state as keyof typeof RESULT_COLORS] };
  if (state.state !== "done" || !state.result) return { text: "—", note: state.title, colors: RESULT_COLORS.idle };
  if (state.result.cdnTypeDetected !== true) {
    return { text: "未检测", note: "此结果没有执行 CDN 类型检测" };
  }
  const isCloudflare = state.result.cdnProvider === "Cloudflare";
  return {
    text: isCloudflare ? "CF" : "非CF",
    note: isCloudflare ? "Cloudflare" : "已检测，未识别到 Cloudflare",
  };
}

function cellContent(
  key: string,
  entry: NodeRow,
  index: number,
  testing: NodeTestController | undefined,
  regions: RegionView,
): CellContent {
  switch (key) {
    case "index":
      return { text: `${index + 1}` };
    case "source": {
      const names = [...new Set(entry.node.sources.map(source =>
        source.sourceName?.trim() || (source.sourceId === "local" ? "本地内容" : source.sourceId || "未知"),
      ))];
      const details = entry.node.sources.map(source => {
        const name = source.sourceName?.trim() || (source.sourceId === "local" ? "本地内容" : source.sourceId || "未知");
        const meta = [source.sourceId, source.format, source.location].filter(Boolean).join(" · ");
        return meta ? `${name} (${meta})` : name;
      });
      return { text: names.join("、") || "未知", note: details.join("\n") || "未知" };
    }
    case "name":
      return { text: entry.name.trim() || "未命名节点", note: entry.name.trim() || "未命名节点", primary: true };
    case "protocol":
      return { text: OUTPUT_PROTOCOLS.find(item => item.value === entry.protocol)?.label ?? entry.protocol.toUpperCase() };
    case "securityLayer":
      return { text: getProtocolLayers(entry.node).security ?? "—" };
    case "transport":
      return { text: getProtocolLayers(entry.node).transport ?? "—" };
    case "conversionStatus": {
      const labels = {
        complete: "完整",
        lossy: "有损",
        invalid: "配置无效",
        unsupported: "暂不支持编码",
      } as const;
      const details = entry.conversionDiagnostics.map(item => `${item.field ? `${item.field}: ` : ""}${item.message}`);
      const visible = details.slice(0, 8);
      if (details.length > visible.length) visible.push(`另有 ${details.length - visible.length} 条诊断，请查看转换日志`);
      return {
        text: labels[entry.conversionStatus],
        note: [
          `${labels[entry.conversionStatus]} · ${entry.uri ? "可导出 URI" : "无可导出 URI"}`,
          ...visible,
        ].join("\n"),
        colors: CONVERSION_COLORS[entry.conversionStatus],
      };
    }
    case "server":
      return { text: entry.server || "—" };
    case "port":
      return { text: `${entry.port}` };
    case "rtt":
      return measureCell(testing, entry.id, "tcping");
    case "loss":
      return lossCell(testing, entry.id);
    case "http":
      return measureCell(testing, entry.id, "url204");
    case "average":
      return speedCell(testing, entry.id, "downloadMbps");
    case "peak":
      return speedCell(testing, entry.id, "downloadMaxMbps");
    case "perSecond":
      return speedSamplesCell(testing, entry.id);
    case "entryIp":
      return ipCell(testing, entry.id, "entry");
    case "entryIpStack":
      return stackCell(testing, entry.id, "entry");
    case "entryRegion":
      return regionCell(testing, regions, entry.id, "entry");
    case "entryType":
      return typeCell(testing, entry.id, "entry");
    case "exitIp":
      return ipCell(testing, entry.id, "exit");
    case "exitIpStack":
      return stackCell(testing, entry.id, "exit");
    case "exitRegion":
      return regionCell(testing, regions, entry.id, "exit");
    case "exitType":
      return typeCell(testing, entry.id, "exit");
    default:
      return { text: "—" };
  }
}

function snapshotCell(
  column: OutputExportColumn,
  entry: NodeRow,
  index: number,
  testing: NodeTestController | undefined,
  regions: RegionView,
): OutputTableCellSnapshot {
  const content = cellContent(column.key, entry, index, testing, regions);
  const alternate = index % 2 === 1 && !content.colors;
  return {
    text: content.text,
    ...(content.note ? { note: content.note } : {}),
    ...(content.sparklineDataUrl ? { sparklineDataUrl: content.sparklineDataUrl } : {}),
    style: styleFor({
      align: alignment(column),
      backgroundColor: content.colors?.backgroundColor ?? (alternate ? "#fbfcfe" : "#ffffff"),
      color: content.colors?.color ?? "#263449",
      fontWeight: column.key === "protocol" || column.key === "conversionStatus" ? "600" : "400",
      fontFamily: column.key === "server" || column.key === "port" || column.key.endsWith("Ip") ? MONO_FONT : FONT_FAMILY,
      primary: content.primary,
    }),
  };
}

export function createOutputExportSnapshot({
  getEntries,
  getTesting,
  getRegions,
  getColumns,
  getColumnWidths,
}: OutputExportDependencies) {
  return (limits: OutputExportLimits = {}): OutputTableSnapshot => {
    const entries = getEntries();
    const columns = getColumns();
    styleCache.clear();
    if (columns.length === 0) {
      throw new Error("当前没有显示任何表格列，无法导出表格。");
    }
    const cellCount = entries.length * columns.length;
    if (limits.maxCells && cellCount > limits.maxCells) {
      throw new Error(
        `表格包含 ${cellCount.toLocaleString("zh-CN")} 个单元格，超过 ${limits.maxCells.toLocaleString("zh-CN")} 的安全导出上限。请改用 URI/TXT 导出或缩小节点列表。`,
      );
    }
    const testing = getTesting();
    const regions = getRegions();
    const rows = entries.map((entry, rowIndex) =>
      columns.map(column => snapshotCell(column, entry, rowIndex, testing, regions)),
    );
    return {
      headers: columns.map(column => ({
        text: column.label,
        style: headerStyle(column),
      })),
      rows,
      footer: null,
      columnWidthsPx: getColumnWidths(columns),
      headerHeightPx: OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE,
      rowHeightsPx: rows.map(() => OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE),
      footerHeightPx: 0,
    };
  };
}
