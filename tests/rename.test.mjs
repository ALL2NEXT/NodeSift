import assert from "node:assert/strict";
import test from "node:test";
import { convertText, encodeProxyNode } from "../src/modules/conversion/api.ts";
import { conversionRows } from "../src/modules/conversion/application/results.ts";
import { createNodeCollection, semanticFingerprint } from "../src/modules/node/api.ts";
import { buildRenameName, DEFAULT_RENAME_SETTINGS, renameNodes } from "../src/modules/rename/api.ts";
import { normalizeRenameSettings } from "../src/modules/rename/domain/preferences.ts";
import { loadRenameSettings, saveRenameSettings } from "../src/modules/rename/data/settings.ts";
import { mountRenameController } from "../src/modules/rename/ui/controller.ts";

const disabledTags = {
  simplifyDirectNodes: false,
  entry: { type: false },
  exit: { type: false },
  route: { protocol: false, number: false },
};

function rowFrom(uri) {
  return conversionRows(convertText(uri, "rename-test", { deduplicate: false }))[0];
}

function encodeRow(node) {
  const { uri, status, diagnostics } = encodeProxyNode(node);
  return { uri, conversionStatus: status, conversionDiagnostics: diagnostics };
}

function renameSettings(overrides = {}) {
  return {
    simplifyDirectNodes: overrides.simplifyDirectNodes ?? DEFAULT_RENAME_SETTINGS.simplifyDirectNodes,
    entry: { ...DEFAULT_RENAME_SETTINGS.entry, ...overrides.entry },
    exit: { ...DEFAULT_RENAME_SETTINGS.exit, ...overrides.exit },
    route: { ...DEFAULT_RENAME_SETTINGS.route, ...overrides.route },
  };
}

function readers(results = new Map(), summaries = {}) {
  return {
    testing: { getResult: (_id, kind) => results.get(kind), isRunning: () => false },
    regions: {
      getNodeRegionSummary: (_id, kind) => summaries[kind] ?? { state: "not-tested", names: [], codes: [] },
      isNodeLookupRunning: () => false,
    },
  };
}

test("builds the three route segments from successful, side-specific results", () => {
  const row = rowFrom("vless://12345678-1234-1234-1234-123456789abc@example.test:443?encryption=none#原始节点");
  const results = new Map([
    ["entry", { state: "done", result: { success: true, ipv4: ["1.2.3.4", "5.6.7.8", "1.2.3.4"], ipv4Status: "detected", ipv6Status: "empty", ipStack: "ipv4", ipCount: 2, cdnTypeDetected: true, cdnProvider: "Cloudflare" } }],
    ["exit", { state: "done", result: { success: true, ipv4: ["9.10.11.12"], ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1, cdnTypeDetected: true, cdnProvider: "Cloudflare" } }],
    ["tcping", { state: "done", result: { success: true, latencyMs: 30 } }],
    ["url204", { state: "done", result: { success: true, latencyMs: 150 } }],
    ["bandwidth", { state: "done", result: { success: true, downloadMbps: 25, downloadMaxMbps: 40 } }],
  ]);
  const { testing, regions } = readers(results, {
    entry: { state: "detected", names: ["中国香港"], codes: ["HK"] },
    exit: { state: "detected", names: ["美国"], codes: ["US"] },
  });
  const settings = renameSettings({ route: { number: true } });

  assert.equal(
    buildRenameName(row, settings, testing, regions, 7),
    "香港 CF → 美国 CF | VLESS #7",
  );
});

test("does not invent failure, CDN, region, or bandwidth labels from test results", () => {
  const row = rowFrom("trojan://secret@example.test:443#node");
  const results = new Map([
    ["entry", { state: "done", result: { success: true, ipv4: ["203.0.113.1"], ipv4Status: "detected", ipv6Status: "failed", ipStack: "ipv4", ipCount: 1, cdnTypeDetected: false, cdnProvider: "Cloudflare" } }],
    ["exit", { state: "running" }],
    ["bandwidth", { state: "done", result: { success: true, downloadMbps: 3.5 } }],
  ]);
  const { testing, regions } = readers(results, {
    entry: { state: "unrecognized", names: [], codes: [] },
    exit: { state: "failed", names: [], codes: [] },
  });
  const settings = renameSettings({
    exit: { type: true },
  });

  assert.equal(buildRenameName(row, settings, testing, regions, 1), "未知入口 → 未知出口 | TROJAN");
});

test("keeps both regions and the arrow when every optional tag is disabled", () => {
  const row = rowFrom("trojan://secret@example.test:443#name");
  const { testing, regions } = readers(new Map(), {
    entry: { state: "detected", names: ["中国香港"], codes: ["HK"] },
    exit: { state: "detected", names: ["美国"], codes: ["US"] },
  });
  assert.equal(buildRenameName(row, disabledTags, testing, regions, 1), "香港 → 美国");
});

test("substitutes missing region names on the correct side", () => {
  const row = rowFrom("trojan://secret@example.test:443#name");
  const cases = [
    [{}, "未知入口 → 未知出口"],
    [{ entry: { state: "detected", names: ["中国香港"], codes: ["HK"] } }, "香港 → 未知出口"],
    [{ entry: { state: "detected", names: ["中国台湾"], codes: ["TW"] } }, "台湾 → 未知出口"],
    [{ entry: { state: "detected", names: ["中国澳门"], codes: ["MO"] } }, "澳门 → 未知出口"],
    [{ entry: { state: "detected", names: ["中国大陆"], codes: ["CN"] } }, "大陆 → 未知出口"],
    [{ entry: { state: "detected", names: ["中国"], codes: [] } }, "大陆 → 未知出口"],
    [{ exit: { state: "detected", names: ["美国"], codes: ["US"] } }, "未知入口 → 美国"],
    [{
      entry: { state: "detected", names: [" ", ""], codes: [] },
      exit: { state: "pending", names: ["美国"], codes: ["US"] },
    }, "未知入口 → 未知出口"],
  ];
  for (const [summaries, expected] of cases) {
    const { testing, regions } = readers(new Map(), summaries);
    assert.equal(buildRenameName(row, disabledTags, testing, regions, 1), expected);
  }
});

test("the direct naming option keeps the matched-IP simplification and enabled labels without IP tags", () => {
  const row = rowFrom("trojan://secret@example.test:443#name");
  const results = new Map([
    ["entry", { state: "done", result: { success: true, ipv6: ["2001:db8::1", "2001:db8::2"], ipv4Status: "empty", ipv6Status: "detected", ipStack: "ipv6", ipCount: 2 } }],
    ["exit", { state: "done", result: { success: true, ipv6: ["2001:db8::2"], ipv4Status: "failed", ipv6Status: "detected", ipStack: "ipv6", ipCount: 1, cdnTypeDetected: true } }],
  ]);
  const { testing, regions } = readers(results, {
    entry: { state: "detected", names: ["中国香港"], codes: ["HK"] },
    exit: { state: "detected", names: ["美国"], codes: ["US"] },
  });
  const settings = renameSettings({ simplifyDirectNodes: true });
  assert.equal(
    buildRenameName(row, settings, testing, regions, 1),
    "美国 | TROJAN",
  );
  assert.equal(
    buildRenameName(row, { ...settings, simplifyDirectNodes: false }, testing, regions, 1),
    "香港 → 美国 | TROJAN",
  );
  assert.equal(
    buildRenameName(row, { ...disabledTags, simplifyDirectNodes: true }, testing, regions, 1),
    "美国",
  );
});

test("direct naming requires nonempty matching IPs from successful entry and exit tests", () => {
  const row = rowFrom("trojan://secret@203.0.113.14:443#name");
  const settings = { ...disabledTags, simplifyDirectNodes: true };
  const entry = { state: "done", result: { success: true, ipv4: ["203.0.113.14"], ipv4Status: "detected", ipv6Status: "empty", ipStack: "ipv4", ipCount: 1 } };
  const exit = { state: "done", result: { success: true, ipv4: ["203.0.113.14"], ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1 } };
  const cases = [
    [entry, { ...exit, result: { ...exit.result, ipv4: ["203.0.113.15"], ipv6: ["2001:db8::1"] } }],
    [undefined, exit],
    [entry, undefined],
    [{ ...entry, state: "running" }, exit],
    [entry, { ...exit, result: { ...exit.result, success: false } }],
    [{ ...entry, result: { ...entry.result, ipv4: [" "] } }, { ...exit, result: { ...exit.result, ipv4: [" "] } }],
  ];
  for (const [entryResult, exitResult] of cases) {
    const { testing, regions } = readers(new Map([["entry", entryResult], ["exit", exitResult]]));
    assert.equal(buildRenameName(row, settings, testing, regions, 1), "未知入口 → 未知出口");
  }
});

test("migrates old preferences and drops removed IP, latency, speed, unlock and original-name options", () => {
  const migrated = normalizeRenameSettings({
    region: false, linkType: false, tcping: false, url204: false,
    averageSpeed: false, peakSpeed: true, unlockSummary: true, keepOriginalName: false,
  });
  assert.deepEqual(migrated, {
    simplifyDirectNodes: false,
    entry: { type: false },
    exit: { type: false },
    route: { protocol: true, number: false },
  });
  const priorSchema = normalizeRenameSettings({
    schemaVersion: 3,
    entry: { ip: true },
    exit: { ip: true },
    route: { originalName: true },
  });
  assert.deepEqual(priorSchema, renameSettings());
  const previousCurrentSchema = normalizeRenameSettings({
    schemaVersion: 5,
    simplifyDirectNodes: true,
    entry: { type: false, tcping: true },
    exit: { type: false, unlockSummary: true },
    route: { protocol: false, url204: true, averageSpeed: true, peakSpeed: true, number: true },
  });
  assert.deepEqual(previousCurrentSchema, {
    simplifyDirectNodes: true,
    entry: { type: false },
    exit: { type: false },
    route: { protocol: false, number: true },
  });
  assert.deepEqual(normalizeRenameSettings(null), DEFAULT_RENAME_SETTINGS);
});

function stubPreferences(t, values) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
  });
  t.after(() => original
    ? Object.defineProperty(globalThis, "localStorage", original)
    : delete globalThis.localStorage);
}

test("loads old settings once and persists the migrated schema without latency or speed tags", t => {
  const key = "nodesift.batch-rename-settings";
  const values = new Map([[key, JSON.stringify({ linkType: false, tcping: false, url204: false, averageSpeed: true, peakSpeed: true })]]);
  stubPreferences(t, values);

  const settings = loadRenameSettings();
  assert.equal(settings.entry.type, false);
  assert.equal(settings.exit.type, false);
  assert.equal("tcping" in settings.entry, false);
  assert.equal("url204" in settings.route, false);
  assert.equal("averageSpeed" in settings.route, false);
  assert.equal("peakSpeed" in settings.route, false);
  assert.equal(JSON.parse(values.get(key)).schemaVersion, 6);

  const enabled = { ...settings, simplifyDirectNodes: true };
  saveRenameSettings(enabled);
  assert.deepEqual(loadRenameSettings(), enabled);
});

test("migrates the historical linkType stored with node test preferences", t => {
  const values = new Map([["nodesift.node-test-settings", JSON.stringify({ linkType: false })]]);
  stubPreferences(t, values);

  const settings = loadRenameSettings();
  assert.equal(settings.entry.type, false);
  assert.equal(settings.exit.type, false);
  assert.equal(JSON.parse(values.get("nodesift.batch-rename-settings")).schemaVersion, 6);
});

test("rewrites schema 2 settings without removed IP, latency, speed and original-name fields", t => {
  const key = "nodesift.batch-rename-settings";
  const optionalTags = renameSettings({
    entry: { type: false },
    exit: { type: false },
    route: { protocol: false, number: true },
  });
  const values = new Map([[key, JSON.stringify({
    schemaVersion: 2,
    entry: { ...optionalTags.entry, ip: true, region: false, tcping: true },
    exit: { ...optionalTags.exit, ip: true, region: true },
    route: { ...optionalTags.route, originalName: true, url204: true, averageSpeed: true, peakSpeed: true },
  })]]);
  stubPreferences(t, values);

  assert.deepEqual(loadRenameSettings(), optionalTags);
  assert.deepEqual(JSON.parse(values.get(key)), { schemaVersion: 6, ...optionalTags });
  assert.deepEqual(loadRenameSettings(), optionalTags);
});

test("the fixed preview updates without nodes and the toolbar encodes the provided output nodes", () => {
  const inputs = Object.fromEntries([
    "entryType", "exitType", "routeProtocol", "routeNumber",
  ].map(field => [field, new EventTarget()]));
  const preview = { textContent: "" };
  const button = new EventTarget();
  const simplifyDirectNodes = new EventTarget();
  simplifyDirectNodes.getAttribute = () => null;
  const nodes = createNodeCollection();
  const saved = [];
  let renders = 0;
  const results = new Map([
    ["entry", { state: "done", result: { success: true, ipv4: ["198.51.100.7"], ipv4Status: "detected", ipv6Status: "empty", ipStack: "ipv4", ipCount: 1 } }],
    ["exit", { state: "done", result: { success: true, ipv4: ["198.51.100.7"], ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1 } }],
  ]);
  const controller = mountRenameController({
    dom: { ...inputs, preview, button, simplifyDirectNodes },
    settings: disabledTags,
    saveSettings: settings => saved.push(settings),
    nodes,
    ...readers(results, { entry: { state: "detected", names: ["日本"], codes: ["JP"] } }),
    encode: encodeRow,
    isConversionRunning: () => false,
    getOutputEntries: () => nodes.list().slice(0, 1),
    renderOutput: () => { renders += 1; },
    showToast() {},
  });

  assert.equal(preview.textContent, "香港 → 美国");
  assert.equal(button.disabled, false);
  button.dispatchEvent(new Event("click"));
  assert.equal(renders, 0);
  assert.equal(simplifyDirectNodes.checked, false);
  for (const input of Object.values(inputs)) assert.equal(input.checked, false);

  function toggleTags(checked) {
    for (const [field, input] of Object.entries(inputs)) {
      const previousName = preview.textContent;
      input.checked = checked;
      input.dispatchEvent(new Event("change"));
      assert.notEqual(preview.textContent, previousName, field);
    }
  }

  toggleTags(true);
  const fullPreview = "香港 CF → 美国 CF | VLESS #1";
  assert.equal(preview.textContent, fullPreview);

  nodes.replace([
    rowFrom("trojan://secret@example.test:443#真实节点"),
    rowFrom("trojan://secret@other.test:443#其他节点"),
  ]);
  const otherNode = nodes.list()[1];
  controller.refresh();
  assert.equal(preview.textContent, fullPreview);

  toggleTags(false);
  assert.equal(preview.textContent, "香港 → 美国");
  assert.deepEqual(saved.at(-1), disabledTags);
  assert.equal(button.disabled, false);

  button.dispatchEvent(new Event("click"));
  const [renamed, unchanged] = nodes.list();
  assert.equal(renamed.name, "日本 → 未知出口");
  assert.equal(renamed.originalName, "真实节点");
  assert.equal(rowFrom(renamed.uri).name, renamed.name);
  assert.equal(unchanged, otherNode);
  assert.equal(renders, 1);

  simplifyDirectNodes.checked = true;
  simplifyDirectNodes.dispatchEvent(new Event("change"));
  assert.equal(saved.at(-1).simplifyDirectNodes, true);
  assert.equal(preview.textContent, "香港 → 美国");

  button.dispatchEvent(new Event("click"));
  const [directNode, stillUnchanged] = nodes.list();
  assert.equal(directNode.name, "未知出口");
  assert.equal(rowFrom(directNode.uri).name, directNode.name);
  assert.equal(stillUnchanged, otherNode);
  assert.equal(renders, 2);
});

test("renames are repeatable, preserve identity and diagnostics, and encode Unicode in the URI", () => {
  const initial = rowFrom("trojan://secret@example.test:443#%E5%8E%9F%E5%A7%8B%20%E2%86%92%20%E8%8A%82%E7%82%B9%20%7C%20%E4%B8%AD%E6%96%87");
  const parseDiagnostic = {
    sourceId: "fixture", nodeId: initial.node.id, stage: "parse", code: "original_parse_note",
    severity: "warning", message: "Keep this source parse note",
  };
  const row = { ...initial, conversionDiagnostics: [...initial.conversionDiagnostics, parseDiagnostic] };
  const nodes = createNodeCollection();
  nodes.replace([row]);
  const beforeFingerprint = semanticFingerprint(row.node);
  const beforeSettings = structuredClone(row.node.settings);
  const { testing, regions } = readers();
  const settings = {
    ...disabledTags,
    route: { ...disabledTags.route, protocol: true, number: true },
  };
  const options = { settings, nodes, testing, regions, encode: encodeRow, isConversionRunning: () => false };

  assert.equal(renameNodes({ ...options, entries: nodes.list() }), 1);
  const renamed = nodes.list()[0];
  assert.equal(renamed.name, "未知入口 → 未知出口 | TROJAN #1");
  assert.equal(renamed.originalName, "原始 → 节点 | 中文");
  assert.equal(renamed.node.name, renamed.name);
  assert.equal(decodeURIComponent(new URL(renamed.uri).hash.slice(1)), renamed.name);
  assert.equal(rowFrom(renamed.uri).name, renamed.name);
  assert.equal(renamed.id, row.id);
  assert.equal(semanticFingerprint(renamed.node), beforeFingerprint);
  assert.deepEqual(renamed.node.settings, beforeSettings);
  assert.ok(renamed.conversionDiagnostics.some(item => item.code === "original_parse_note"));

  assert.equal(renameNodes({ ...options, entries: nodes.list() }), 0);
  assert.equal(nodes.list()[0].name, renamed.name);
});

test("the rename operation allows background tests while guarding conversion and node region lookup", () => {
  const row = rowFrom("trojan://secret@example.test:443#node");
  const idle = readers();

  for (const busy of ["conversion", "testing", "regions"]) {
    const nodes = createNodeCollection();
    nodes.replace([row]);
    let encoded = false;
    const result = renameNodes({
      entries: nodes.list(), settings: disabledTags, nodes,
      testing: { ...idle.testing, isRunning: () => busy === "testing" },
      regions: { ...idle.regions, isNodeLookupRunning: () => busy === "regions" },
      encode: node => {
        encoded = true;
        return encodeRow(node);
      },
      isConversionRunning: () => busy === "conversion",
    });
    if (busy === "testing") {
      assert.equal(result, 1);
      assert.equal(encoded, true);
      continue;
    }
    assert.equal(result, 0, busy);
    assert.equal(encoded, false, busy);
    assert.equal(nodes.list()[0].name, "node", busy);
  }
});
