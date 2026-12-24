import type { NodeRow } from "../../node/api.ts";
import type { NodeTestController } from "../../testing/api.ts";
import type { RegionView } from "../../location/api.ts";
import { OUTPUT_COLUMN_DEFAULT_WIDTHS, OUTPUT_PROTOCOLS } from "../domain/columns.ts";
import { getProtocolLayers } from "../domain/protocol-layers.ts";
import { textCell, type OutputTableColumn } from "./column.ts";
import { createRegionCells } from "./region-cells.ts";
import { createTestCells } from "./test-cells.ts";

export function createColumnProjection(
  getNodeTestController: () => NodeTestController | undefined,
  getRegionController: () => RegionView,
) {
  const { testCellState, measureCell, lossCell, speedCell, speedSamplesCell } = createTestCells(getNodeTestController);
  const { detectionIpCell, detectionIpStackCell, detectionIpCountCell, detectionRegionCell, detectionTypeCell } = createRegionCells(getNodeTestController, getRegionController, testCellState);
  const getProtocolLabel = (protocol: NodeRow["protocol"]) =>
    OUTPUT_PROTOCOLS.find(item => item.value === protocol)?.label ?? protocol.toUpperCase();

  function makeColumn(
    key: string,
    label: string,
    width: number,
    renderCell: OutputTableColumn["renderCell"],
    className = "",
  ): OutputTableColumn {
    return { key, label, width, className, renderCell };
  }

  function outputTableColumns(): OutputTableColumn[] {
    const common: OutputTableColumn[] = [
      makeColumn(
        "index",
        "序号",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.index,
        (_entry, index) => textCell(`${index + 1}`, "output-table-index-cell"),
        "is-centered",
      ),
      makeColumn(
        "source",
        "来源",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.source,
        (entry) => {
          const cell = document.createElement("td");
          const label = document.createElement("span");
          const names = [...new Set(entry.node.sources.map((source) =>
            source.sourceName?.trim() || (source.sourceId === "local" ? "本地内容" : source.sourceId || "未知"),
          ))];
          const details = entry.node.sources.map((source) => {
            const name = source.sourceName?.trim() || (source.sourceId === "local" ? "本地内容" : source.sourceId || "未知");
            const meta = [source.sourceId, source.format, source.location].filter(Boolean).join(" · ");
            return meta ? `${name}（${meta}）` : name;
          });
          label.className = "output-table-truncate";
          label.textContent = names.join("、") || "未知";
          label.title = details.join("\n") || "未知";
          cell.append(label);
          return cell;
        },
        "is-left",
      ),
      makeColumn(
        "name",
        "节点名称",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.name,
        (entry) => {
          const cell = document.createElement("td");
          const name = document.createElement("strong");
          name.className = "output-table-primary output-table-truncate";
          name.textContent = entry.name.trim() || "未命名节点";
          name.title = name.textContent;
          cell.append(name);
          return cell;
        },
        "is-left",
      ),
      makeColumn(
        "protocol",
        "协议",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.protocol,
        (entry) =>
          textCell(
            getProtocolLabel(entry.protocol),
            "output-table-protocol-cell",
          ),
        "is-centered",
      ),
      makeColumn(
        "securityLayer",
        "安全层",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.securityLayer,
        (entry) => textCell(getProtocolLayers(entry.node).security ?? "—", "is-centered"),
        "is-centered",
      ),
      makeColumn(
        "transport",
        "传输方式",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.transport,
        (entry) => textCell(getProtocolLayers(entry.node).transport ?? "—", "is-centered"),
        "is-centered",
      ),
      makeColumn(
        "conversionStatus",
        "转换状态",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.conversionStatus,
        (entry) => {
          const labels = {
            complete: "完整",
            lossy: "有损",
            invalid: "配置无效",
            unsupported: "暂不支持编码",
          } as const;
          const diagnosticDetails = entry.conversionDiagnostics
            .map((item) => `${item.field ? `${item.field}：` : ""}${item.message}`)
          const details = diagnosticDetails.slice(0, 8);
          if (diagnosticDetails.length > details.length)
            details.push(`另有 ${diagnosticDetails.length - details.length} 条诊断，请查看转换日志`);
          const title = [
            `${labels[entry.conversionStatus]} · ${entry.uri ? "可导出 URI" : "无可导出 URI"}`,
            ...details,
          ].join("\n");
          return textCell(
            labels[entry.conversionStatus],
            `output-table-conversion-status is-${entry.conversionStatus}`,
            title,
          );
        },
        "is-centered",
      ),
    ];

    const measurements = [
      makeColumn(
        "rtt",
        "TCPing 延迟",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.rtt,
        (entry) => measureCell(entry.id, "tcping", "latencyMs"),
        "is-right",
      ),
      makeColumn(
        "loss",
        "丢包率",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.loss,
        (entry) => lossCell(entry.id),
        "is-right",
      ),
      makeColumn(
        "http",
        "204 URL 延迟",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.http,
        (entry) => measureCell(entry.id, "url204", "latencyMs"),
        "is-right",
      ),
    ];

    return [
      ...common,
      makeColumn(
        "server",
        "地址",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.server,
        (entry) => textCell(entry.server || "—", "output-table-ip"),
        "is-left",
      ),
      makeColumn(
        "port",
        "端口",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.port,
        (entry) => textCell(`${entry.port}`, "output-table-port"),
        "is-right",
      ),
      ...measurements,
      makeColumn(
        "average",
        "平均速度",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.average,
        (entry) => speedCell(entry.id, "downloadMbps"),
        "is-right",
      ),
      makeColumn(
        "peak",
        "最大速度",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.peak,
        (entry) => speedCell(entry.id, "downloadMaxMbps"),
        "is-right",
      ),
      makeColumn(
        "perSecond",
        "每秒速度",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.perSecond,
        (entry) => speedSamplesCell(entry.id),
        "is-right",
      ),
      makeColumn(
        "entryIp",
        "入口IP",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.entryIp,
        (entry) => detectionIpCell(entry, "entry"),
        "is-left",
      ),
      makeColumn(
        "entryIpStack",
        "入口 IP 栈",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.entryIpStack,
        (entry) => detectionIpStackCell(entry, "entry"),
        "is-centered",
      ),
      makeColumn(
        "entryIpCount",
        "入口 IP 数量",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.entryIpCount,
        (entry) => detectionIpCountCell(entry, "entry"),
        "is-right",
      ),
      makeColumn(
        "entryRegion",
        "入口地区",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.entryRegion,
        (entry) => detectionRegionCell(entry, "entry"),
        "is-centered",
      ),
      makeColumn(
        "entryType",
        "入口类型",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.entryType,
        (entry) => detectionTypeCell(entry, "entry"),
        "is-centered",
      ),
      makeColumn(
        "exitIp",
        "出口IP",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.exitIp,
        (entry) => detectionIpCell(entry, "exit"),
        "is-left",
      ),
      makeColumn(
        "exitIpStack",
        "出口 IP 栈",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.exitIpStack,
        (entry) => detectionIpStackCell(entry, "exit"),
        "is-centered",
      ),
      makeColumn(
        "exitIpCount",
        "出口 IP 数量",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.exitIpCount,
        (entry) => detectionIpCountCell(entry, "exit"),
        "is-right",
      ),
      makeColumn(
        "exitRegion",
        "出口地区",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.exitRegion,
        (entry) => detectionRegionCell(entry, "exit"),
        "is-centered",
      ),
      makeColumn(
        "exitType",
        "出口类型",
        OUTPUT_COLUMN_DEFAULT_WIDTHS.exitType,
        (entry) => detectionTypeCell(entry, "exit"),
        "is-centered",
      ),
    ];
  }

  return outputTableColumns;
}
