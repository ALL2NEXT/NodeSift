import type { NodeRow } from "../../node/api.ts";
import {
  ipDetectionView,
  ipFamilyStatusLabel,
  ipStackLabel,
  type IpDetectionView,
  type NodeTestController,
} from "../../testing/api.ts";
import type { RegionView } from "../../location/api.ts";
import { textCell } from "./column.ts";
import type { TestCellStateReader } from "./test-cells.ts";

type TestCellState = ReturnType<TestCellStateReader>;

export function createRegionCells(
  getNodeTestController: () => NodeTestController | undefined,
  getRegionController: () => RegionView,
  testCellState: TestCellStateReader,
) {
  function isLinkDetectionEnabled(
    kind: "entry" | "exit",
    category: "ip" | "region" | "type",
  ): boolean {
    const settings = getNodeTestController()?.getLinkDetectionSettings();
    if (!settings) return true;
    if (kind === "entry") {
      if (category === "ip") return settings.entryIpEnabled;
      if (category === "region") return settings.entryRegionEnabled;
      return settings.entryTypeEnabled;
    }
    if (category === "ip") return settings.exitIpEnabled;
    if (category === "region") return settings.exitRegionEnabled;
    return settings.exitTypeEnabled;
  }

  function ipFailureLabel(view: IpDetectionView): string {
    const statuses = [view.ipv4Status, view.ipv6Status];
    if (statuses.every(status => status === "timeout")) return "超时";
    return "失败";
  }

  function ipCellTitle(view: IpDetectionView, state: TestCellState): string {
    const lines: string[] = [];
    if (view.ipv4.length) lines.push(`IPv4：${view.ipv4.join(", ")}`);
    else if (view.ipv4Status !== "not-tested") lines.push(`IPv4：${ipFamilyStatusLabel(view.ipv4Status)}`);
    if (view.ipv6.length) lines.push(`IPv6：${view.ipv6.join(", ")}`);
    else if (view.ipv6Status !== "not-tested") lines.push(`IPv6：${ipFamilyStatusLabel(view.ipv6Status)}`);
    if (state.result?.ipv4Error) lines.push(`IPv4 错误：${state.result.ipv4Error}`);
    if (state.result?.ipv6Error) lines.push(`IPv6 错误：${state.result.ipv6Error}`);
    if (state.result?.detectionTimeMs !== undefined) lines.push(`检测耗时：${state.result.detectionTimeMs}ms`);
    if (view.count > 0) lines.push(`共 ${view.count} 个地址`);
    return lines.join("\n") || state.title;
  }

  function detectionIpCell(
    entry: NodeRow,
    kind: "entry" | "exit",
  ): HTMLTableCellElement {
    if (!isLinkDetectionEnabled(kind, "ip"))
      return textCell("—", "output-table-ip is-left", "未启用 IP 地址检测");
    const state = testCellState(entry.id, kind);
    if (state.state === "running")
      return textCell(
        "检测中",
        "output-table-ip is-left output-table-result-cell is-running",
        state.title,
      );
    if (state.state === "unavailable")
      return textCell(
        "不具备条件",
        "output-table-ip is-left output-table-result-cell is-unavailable",
        state.title,
      );
    if (state.state === "idle" || !state.result)
      return textCell("—", "output-table-ip is-left", state.title);
    const view = ipDetectionView(state.result);
    const title = ipCellTitle(view, state);
    if (state.state === "error")
      return textCell(
        ipFailureLabel(view),
        "output-table-ip is-left output-table-result-cell is-error",
        title,
      );
    if (!view.addresses.length) {
      const label = view.ipv4Status === "empty" || view.ipv6Status === "empty"
        ? "无记录"
        : "未知";
      return textCell(label, "output-table-ip is-left output-table-result-cell is-done", title);
    }
    return textCell(view.addresses.join(", "), "output-table-ip is-left", title);
  }

  function detectionIpStackCell(
    entry: NodeRow,
    kind: "entry" | "exit",
  ): HTMLTableCellElement {
    if (!isLinkDetectionEnabled(kind, "ip"))
      return textCell("—", "output-table-result-cell state-idle", "未启用 IP 地址检测");
    const state = testCellState(entry.id, kind);
    if (state.state === "running")
      return textCell("检测中", "output-table-result-cell is-running", state.title);
    if (state.state === "unavailable")
      return textCell("不具备条件", "output-table-result-cell is-unavailable", state.title);
    if (state.state === "idle" || !state.result)
      return textCell("—", "output-table-result-cell state-idle", state.title);
    const view = ipDetectionView(state.result);
    const title = `IP 栈：${ipStackLabel(view.stack)}`;
    if (state.state === "error")
      return textCell(ipFailureLabel(view), "output-table-result-cell is-error", ipCellTitle(view, state));
    if (view.stack === "unknown")
      return textCell("—", "output-table-result-cell is-done output-table-ip-stack-cell", title);
    const cell = document.createElement("td");
    cell.className = "output-table-result-cell is-done output-table-ip-stack-cell";
    cell.title = title;
    const badges = document.createElement("span");
    badges.className = "ip-stack-badges";
    const families = view.stack === "dual" ? ["4", "6"] : view.stack === "ipv4" ? ["4"] : ["6"];
    for (const family of families) {
      const badge = document.createElement("span");
      badge.className = `ip-stack-badge is-ipv${family}`;
      badge.textContent = family;
      badges.append(badge);
    }
    cell.append(badges);
    return cell;
  }

  function detectionIpCountCell(
    entry: NodeRow,
    kind: "entry" | "exit",
  ): HTMLTableCellElement {
    if (!isLinkDetectionEnabled(kind, "ip"))
      return textCell("—", "output-table-result-cell state-idle", "未启用 IP 地址检测");
    const state = testCellState(entry.id, kind);
    if (state.state === "running")
      return textCell("检测中", "output-table-result-cell is-running", state.title);
    if (state.state === "unavailable")
      return textCell("不具备条件", "output-table-result-cell is-unavailable", state.title);
    if (state.state === "idle" || !state.result)
      return textCell("—", "output-table-result-cell state-idle", state.title);
    const view = ipDetectionView(state.result);
    if (state.state === "error")
      return textCell(ipFailureLabel(view), "output-table-result-cell is-error", ipCellTitle(view, state));
    const title = `观测到 ${view.count} 个 IP 地址（IPv4 ${view.ipv4.length} 个 · IPv6 ${view.ipv6.length} 个）`;
    return textCell(
      `${view.count}`,
      `output-table-result-cell is-done output-table-ip-count-cell${view.count === 0 ? " is-zero" : ""}`,
      title,
    );
  }

  function detectionRegionCell(
    entry: NodeRow,
    kind: "entry" | "exit",
  ): HTMLTableCellElement {
    if (!isLinkDetectionEnabled(kind, "region"))
      return textCell("—", "output-table-text-cell", "未启用地区分析");
    const summary = getRegionController().getNodeRegionSummary(entry.id, kind);
    const label = summary.state === "detected"
      ? summary.names.join("、") || "未知"
      : summary.state === "pending"
        ? summary.names.length ? `${summary.names.join("、")}（查询中）` : "查询中"
        : summary.state === "failed"
          ? "失败"
          : summary.state === "unavailable"
            ? "不具备条件"
            : summary.state === "unrecognized"
              ? "未知"
              : "—";
    const title = summary.state === "detected"
      ? `识别地区：${summary.names.join("、")}`
      : summary.state === "pending"
        ? "地区查询中"
        : summary.state === "failed"
          ? "地区查询失败"
          : summary.state === "unrecognized"
            ? "检测已完成，但没有识别到地区"
            : summary.state === "unavailable"
              ? "不具备地区检测条件"
              : "尚未检测地区";
    return textCell(label, `output-table-result-cell is-${summary.state}`, title);
  }

  // 当前网段检测只判断 Cloudflare，因此类型列只标记 CF 或非 CF。
  function detectionTypeCell(
    entry: NodeRow,
    kind: "entry" | "exit",
  ): HTMLTableCellElement {
    if (!isLinkDetectionEnabled(kind, "type"))
      return textCell("—", "output-table-result-cell state-idle", "未启用类型分析");
    const state = testCellState(entry.id, kind);
    let label = "—";
    let title = state.title;
    if (state.state === "running") label = "检测中";
    else if (state.state === "error") label = "失败";
    else if (state.state === "unavailable") label = "不具备条件";
    else if (state.state === "done") {
      if (state.result?.cdnTypeDetected !== true) {
        label = "未检测";
        title = "此结果没有执行 CDN 类型检测";
      } else {
        const isCloudflare = state.result.cdnProvider === "Cloudflare";
        label = isCloudflare ? "CF" : "非CF";
        title = isCloudflare ? "Cloudflare" : "已检测，未识别到 Cloudflare";
      }
    }
    return textCell(label, `output-table-result-cell is-${state.state}`, title);
  }

  return { detectionIpCell, detectionIpStackCell, detectionIpCountCell, detectionRegionCell, detectionTypeCell };
}
