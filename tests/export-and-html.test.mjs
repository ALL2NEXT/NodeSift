import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ExcelJS from "exceljs";
import { writeOutputTableWorkbook } from "../src/modules/export/data/table-excel.ts";
import { convertText } from "../src/modules/conversion/api.ts";
import { conversionRows } from "../src/modules/conversion/application/results.ts";
import { createOutputExportSnapshot } from "../src/modules/output/ui/export-snapshot.ts";
import { assembleHtml } from "../scripts/html-fragments.mjs";

test("Excel exports the supplied table rows, conversion status, notes and footer", async () => {
  const noBorder = { style: "none", width: "0px", color: "transparent" };
  const cell = (text, note) => ({
    text, note, style: {
      color: "rgb(31, 31, 31)", backgroundColor: "#fee", fontSize: "14px", fontWeight: "600",
      textAlign: "left", borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder },
    },
  });
  const bytes = await writeOutputTableWorkbook({
    headers: [cell("节点名称"), cell("转换状态")],
    rows: [[cell("无法编码的示例"), cell("配置无效", "缺少凭据")]],
    footer: [cell("节点统计"), cell("不可转换 1")],
    columnWidthsPx: [200, 120], rowHeightsPx: [40], headerHeightPx: 36, footerHeightPx: 30,
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet("节点结果");
  assert.equal(sheet.getCell("A2").value, "无法编码的示例");
  assert.equal(sheet.getCell("B2").value, "配置无效");
  assert.equal(sheet.getCell("B2").note, "缺少凭据");
  assert.equal(sheet.getCell("B2").fill.fgColor.argb, "FFFFEEEE");
  assert.equal(sheet.getCell("B3").value, "不可转换 1");
  assert.equal(sheet.autoFilter, "A1:B2");
});

test("HTML assembly preserves control IDs and all seven test buttons", () => {
  const html = assembleHtml(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  assert.doesNotMatch(html, /<!--#include /);
  assert.doesNotMatch(html, /实时预览（示例）|id="rename-preview-button"/);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(ids.length, new Set(ids).size);
  for (const id of ["open-import-button", "import-menu-items", "import-clipboard-button", "import-file-button", "import-qr-button", "task-progress", "progress-track", "task-pause-button", "task-stop-button", "qr-image-input", "output-table", "app-settings-dialog", "progress-bar", "export-run-log-button", "export-lossy-log-button", "batch-rename-button", "rename-preview", "rename-simplify-direct", "link-test-menu-trigger", "ip-test-menu-trigger", "export-menu-trigger"]) {
    assert.ok(ids.includes(id), id);
  }
  assert.doesNotMatch(html, /id="import-dialog"|id="subscription-urls"|id="convert-button"|id="empty-import-|id="output-empty-state"|id="cancel-conversion-button"|暂无节点|选择导入来源/);
  assert.doesNotMatch(html, /id="operation-panel"|class="panel-resizer"|operation-panel-groups/);
  assert.match(html, /role="toolbar"[^>]+aria-label="主要操作"/);
  assert.match(html, /<button class="secondary-button toolbar-menu-trigger import-drop-target" id="open-import-button"[^>]*>[\s\S]*?<\/svg>导入<\/button>/);
  assert.match(html, /<summary class="log-summary"[^>]*>[\s\S]*?运行日志<\/summary>/);
  for (const label of ["入口标签", "出口标签", "整条线路标签", "实时预览", "直连节点命名简化"]) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /批量重命名|IP 分析/);
  assert.ok(html.includes(">IP 地址检测</label>"));
  assert.ok(html.includes("</svg>重命名</button>"));
  assert.ok(html.includes("</svg>重命名规则</h2>"));
  assert.ok(html.includes("<span>重命名规则</span>"));
  assert.deepEqual(ids.filter(id => /^rename-(entry|exit|route)-/.test(id)), [
    "rename-entry-type-title", "rename-entry-type",
    "rename-exit-type-title", "rename-exit-type",
    "rename-route-protocol-title", "rename-route-protocol",
    "rename-route-number-title", "rename-route-number",
  ]);
  assert.deepEqual([...html.matchAll(/\sdata-node-test-kind="([^"]+)"/g)].map(([, name]) => name),
    ["tcping", "loss", "url204", "bandwidth", "entry", "exit"]);
  assert.doesNotMatch(html, /data-node-test-group|data-node-test-selection|<details class="node-test-probes"/);
  assert.throws(() => assembleHtml("<!--#include src/loop.html -->\n", () => "<!--#include src/loop.html -->\n"),
    /HTML include cycle/);
});

test("table export snapshots come directly from rows without staging a DOM table", () => {
  const [entry] = conversionRows(convertText("trojan://secret@edge.example:443#export", "test", { deduplicate: false }));
  const columns = [
    { key: "name", label: "节点名称", width: 200, className: "is-left" },
    { key: "rtt", label: "TCPing 延迟", width: 100, className: "is-right" },
  ];
  const testing = {
    getResult: (_id, kind) => kind === "tcping"
      ? { state: "done", result: { success: true, latencyMs: 42 } }
      : undefined,
    getLinkDetectionSettings: () => ({
      entryIpEnabled: true, entryRegionEnabled: true, entryTypeEnabled: true,
      exitIpEnabled: true, exitRegionEnabled: true, exitTypeEnabled: true,
    }),
    isRunning: () => false,
  };
  const build = createOutputExportSnapshot({
    getEntries: () => [entry],
    getTesting: () => testing,
    getRegions: () => ({ getNodeRegionSummary: () => ({ state: "not-tested", names: [], codes: [] }) }),
    getColumns: () => columns,
    getColumnWidths: selected => selected.map(column => column.width),
  });
  const snapshot = build({ maxCells: 2 });
  assert.equal(snapshot.headers[0].text, "节点名称");
  assert.equal(snapshot.rows[0][0].text, "export");
  assert.equal(snapshot.rows[0][1].text, "42ms");
  assert.equal(snapshot.rows[0][1].note, "TCPing RTT：42ms");
  assert.doesNotMatch(snapshot.rows[0][0].text, /secret/);
  const cancelled = createOutputExportSnapshot({
    getEntries: () => [entry],
    getTesting: () => ({
      ...testing,
      getResult: () => ({ state: "cancelled", error: "测试已终止" }),
    }),
    getRegions: () => ({ getNodeRegionSummary: () => ({ state: "not-tested", names: [], codes: [] }) }),
    getColumns: () => columns,
    getColumnWidths: selected => selected.map(column => column.width),
  })({ maxCells: 2 });
  assert.equal(cancelled.rows[0][1].text, "已终止");
  assert.equal(cancelled.rows[0][1].note, "测试已终止");
  assert.throws(() => build({ maxCells: 1 }), /安全导出上限/);
});
