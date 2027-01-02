import assert from "node:assert/strict";
import test from "node:test";
import { convertSources, convertText, detectSubscriptionInput, encodeProxyNode } from "../src/modules/conversion/api.ts";
import { conversionRows } from "../src/modules/conversion/application/results.ts";
import { createConversionRunner } from "../src/modules/conversion/composition.ts";
import { convertInWorker, detectInputInWorker } from "../src/modules/conversion/data/worker-client.ts";
import { createNodeCollection } from "../src/modules/node/api.ts";
import { cleaningListRowIds, cleaningRulesError, duplicateRowIds, hasFailedTestResult } from "../src/modules/node/domain/maintenance.ts";
import { loadCleaningSettings, loadNodeCleaningRules } from "../src/modules/node/data/settings.ts";
import { RENAME_SETTINGS_SCHEMA_VERSION } from "../src/modules/rename/api.ts";
import { loadRenameSettings } from "../src/modules/rename/data/settings.ts";
import { createTestScheduler } from "../src/modules/testing/application/scheduler.ts";
import { loadSettings as loadTestSettings } from "../src/modules/testing/data/settings.ts";
import { testConcurrency, testEnabled, testGroupConcurrency } from "../src/modules/testing/domain/plans.ts";
import { detectionIps, ipDetectionView, ipFamilyStatusLabel, ipStackOf, normalizeIpAddress } from "../src/modules/testing/domain/presentation.ts";
import { normalizeTestSettings, SETTINGS_SCHEMA_VERSION } from "../src/modules/testing/domain/settings.ts";
import { createRegionLookup } from "../src/modules/location/application/service.ts";
import { loadRegionSettings, migrateRegionSettings } from "../src/modules/location/data/settings.ts";
import { loadOutputColumnVisibility, loadOutputColumnWidths } from "../src/modules/output/data/preferences.ts";
import { OUTPUT_COLUMN_GROUPS, OUTPUT_COLUMN_GROUP_BY_KEY } from "../src/modules/output/domain/columns.ts";
import { createSubscriptionFetcher } from "../src/modules/subscription/application/fetcher.ts";
import { loadSubscriptionSettings } from "../src/modules/subscription/data/settings.ts";
import { displayUrl, resolveFetchConcurrency } from "../src/modules/subscription/api.ts";
import { readPreference } from "../src/core/storage/preferences.ts";

const rawUri = "trojan://test@example.com:443#node";
const rowsFrom = input => conversionRows(convertText(input, "test", { deduplicate: false }));

function preferencesFor(t, entries = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map(Object.entries(entries));
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
  });
  t.after(() => original ? Object.defineProperty(globalThis, "localStorage", original) : delete globalThis.localStorage);
  return values;
}

test("node collection keeps selection-scoped changes and encodes a rename from ProxyNode", () => {
  const rows = rowsFrom(`${rawUri}\n${rawUri}\n${rawUri.replace("example.com", "other.example")}`);
  const nodes = createNodeCollection();
  nodes.replace(rows);
  const initial = nodes.list();
  assert.ok(Object.isFrozen(initial));
  assert.ok(Object.isFrozen(initial[0]));
  assert.deepEqual(duplicateRowIds(initial.slice(1)), []);
  assert.deepEqual(duplicateRowIds(initial), [rows[1].id]);
  assert.equal(nodes.rename(new Map([[rows[1].id, "renamed"]]), node => {
    const { uri, status, diagnostics } = encodeProxyNode(node);
    return { uri, conversionStatus: status, conversionDiagnostics: diagnostics };
  }), 1);
  assert.equal(nodes.list()[1].originalName, "node");
  assert.equal(new URL(nodes.list()[1].uri).hash, "#renamed");
  assert.equal(initial[1].name, "node");
  nodes.remove(duplicateRowIds(nodes.list()));
  assert.deepEqual(nodes.list().map(row => row.id), [rows[0].id, rows[2].id]);
});

test("cleanup distinguishes unavailable tests, failed probes, thresholds and service classification", () => {
  const thresholds = {
    tcpingFailureThresholdMs: 1000,
    lossRateFailureThresholdPercent: 10,
    url204FailureThresholdMs: 1000,
    bandwidthFailureThresholdMbps: 1,
  };
  const enabledRules = {
    failedTcpingEnabled: true,
    failedLossEnabled: true,
    failedUrl204Enabled: true,
    failedBandwidthEnabled: true,
  };
  const caseFor = (kind, state, rules = enabledRules) =>
    hasFailedTestResult("node", (_id, probe) => probe === kind ? state : undefined, thresholds, rules);
  assert.equal(caseFor("url204", { state: "unavailable", error: "unsupported config" }), false);
  assert.equal(caseFor("tcping", { state: "running" }), false);
  assert.equal(caseFor("tcping", { state: "done", result: { success: true, latencyMs: 1000 } }), false);
  assert.equal(caseFor("url204", { state: "done", result: { success: true, latencyMs: 1001 } }), true);
  assert.equal(caseFor("bandwidth", { state: "done", result: { success: true, downloadMbps: 0.99 } }), true);
  assert.equal(caseFor("loss", { state: "done", result: { success: true, lossRate: 10 } }), false);
  assert.equal(caseFor("loss", { state: "done", result: { success: true, lossRate: 10.1 } }), true);
  assert.equal(caseFor("loss", { state: "done", result: { success: true, lossRate: 100 } },
    { ...enabledRules, failedLossEnabled: false }), false);
  assert.equal(caseFor("loss", { state: "done", result: { success: true } }), false);
  assert.equal(caseFor("bandwidth", { state: "done", result: { success: true } }), false);
  assert.equal(hasFailedTestResult("node", (_id, probe) => probe === "exit"
    ? { state: "done", result: { success: true, ipv4: ["1.1.1.1"] } }
    : undefined, thresholds, enabledRules), false);
  assert.equal(caseFor("entry", { state: "error" }), false);
  assert.equal(caseFor("tcping", { state: "error" }, { ...enabledRules, failedTcpingEnabled: false }), false);
});

test("cleaning list rules delete selected protocols and regions and migrate whitelist lists", t => {
  const key = "nodesift.node-cleaning-list-rules.v1";
  const values = preferencesFor(t, {
    [key]: JSON.stringify({ mode: "whitelist", protocolsEnabled: true, protocols: ["trojan"],
      regionsEnabled: true, regions: ["JP"] }),
  });
  const migrated = loadNodeCleaningRules();
  assert.equal("mode" in migrated, false);
  assert.equal(migrated.protocols.includes("trojan"), false);
  assert.equal(migrated.protocols.includes("vless"), true);
  assert.equal(migrated.regions.includes("JP"), false);
  assert.equal(migrated.regions.includes("US"), true);

  values.set(key, JSON.stringify({ mode: "blacklist", protocolsEnabled: true, protocols: ["trojan"],
    regionsEnabled: false, regions: [] }));
  assert.deepEqual(loadNodeCleaningRules().protocols, ["trojan"]);

  const rows = rowsFrom(`${rawUri}\nvless://123e4567-e89b-12d3-a456-426614174000@other.example.com:443#other`);
  const countries = new Map([[rows[0].id, "JP"], [rows[1].id, "US"]]);
  const baseRules = {
    protocolsEnabled: false, protocols: [], regionsEnabled: false, regions: [],
    failedTcpingEnabled: false, failedLossEnabled: false, failedUrl204Enabled: false,
    failedBandwidthEnabled: false, duplicatesEnabled: false,
  };
  const getCountry = id => countries.get(id) ?? null;
  assert.deepEqual(cleaningListRowIds(rows, getCountry, {
    ...baseRules, protocolsEnabled: true, protocols: ["trojan"],
  }), [rows[0].id]);
  assert.deepEqual(cleaningListRowIds(rows, getCountry, {
    ...baseRules, regionsEnabled: true, regions: ["US"],
  }), [rows[1].id]);
  assert.deepEqual(cleaningListRowIds(rows, getCountry, {
    ...baseRules, protocolsEnabled: true, protocols: ["trojan"], regionsEnabled: true, regions: ["US"],
  }), [rows[0].id, rows[1].id]);
  assert.match(cleaningRulesError({ ...baseRules, protocolsEnabled: true }) ?? "", /要删除的协议/);
  assert.match(cleaningRulesError({ ...baseRules, regionsEnabled: true }) ?? "", /要删除的地区/);
});

test("test scheduler refills fixed workers and keeps unavailable separate from failure", { timeout: 3000 }, async () => {
  const rows = rowsFrom(Array.from({ length: 8 }, (_, i) => rawUri.replace("example.com", `example-${i}.test`)).join("\n"));
  const unavailable = { ...rows[0], id: "no-port", node: { ...rows[0].node, port: 0 } };
  let active = 0;
  let peak = 0;
  const firstRequest = Promise.withResolvers();
  const thirdStarted = Promise.withResolvers();
  const scheduler = createTestScheduler(async request => {
    assert.deepEqual(request.probes.map(probe => probe.kind), ["tcping"]);
    assert.equal(request.probes[0].timeoutMs, 2000);
    peak = Math.max(peak, ++active);
    const server = request.probes[0].server;
    if (server === "example-0.test") await firstRequest.promise;
    else {
      if (server === "example-2.test") thirdStarted.resolve();
      await new Promise(resolve => setImmediate(resolve));
    }
    active--;
    const probe = request.probes[0];
    return { results: [{ kind: probe.kind, response: {
      success: server !== "example-7.test", latencyMs: 31,
    } }] };
  });
  const seen = [];
  const run = scheduler.run("tcping", [unavailable, ...rows], normalizeTestSettings({ tcpingConcurrency: 2 }), {
    onStarted() { assert.ok(scheduler.isRunning()); },
    onProgress(done) { seen.push(done); },
  });
  await thirdStarted.promise;
  assert.equal(scheduler.getResult(rows[0].id, "tcping").state, "running");
  firstRequest.resolve();
  const result = await run;
  assert.equal(peak, 2);
  assert.deepEqual(result, { succeeded: 7, failed: 1, unavailable: 1 });
  assert.deepEqual(seen, Array.from({ length: 10 }, (_, i) => i));
  assert.equal(scheduler.getResult("no-port", "tcping").state, "unavailable");
  assert.equal(scheduler.getResult(rows[7].id, "tcping").state, "error");
  assert.equal(scheduler.isRunning(), false);
});

test("clearing test results cancels active native requests by request ID", async () => {
  const [entry] = rowsFrom(rawUri);
  const waiting = Promise.withResolvers();
  const requests = [];
  const canceled = [];
  const scheduler = createTestScheduler(
    request => {
      requests.push(request);
      return waiting.promise;
    },
    requestId => {
      canceled.push(requestId);
      return true;
    },
  );
  const run = scheduler.run("tcping", [entry], normalizeTestSettings(null), {
    onStarted() {},
    onProgress() {},
  });
  assert.match(requests[0].requestId, /^test-1:/);
  scheduler.clearResults();
  assert.deepEqual(canceled, [requests[0].requestId]);
  waiting.resolve({ results: [{ kind: "tcping", response: { success: true, latencyMs: 3 } }] });
  assert.equal(await run, undefined);
  assert.equal(scheduler.getResult(entry.id, "tcping"), undefined);
});

test("aborting a conversion posts cooperative cancel and terminates a stalled worker", async () => {
  const posted = [];
  let terminated = 0;
  const worker = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(message) { posted.push(message); },
    terminate() { terminated++; },
  };
  const controller = new AbortController();
  const conversion = convertInWorker(() => worker, [], { signal: controller.signal });
  controller.abort();
  await assert.rejects(conversion, error => error.code === "cancelled");
  assert.deepEqual(posted.map(message => message.type), ["convert", "cancel"]);
  assert.equal(terminated, 1);
});

test("aborting input detection terminates its worker immediately", async () => {
  let terminated = 0;
  const worker = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage() {},
    terminate() { terminated++; },
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    detectInputInWorker(() => worker, "https://example.test/sub", controller.signal),
    error => error.code === "cancelled",
  );
  assert.equal(terminated, 1);
});

test("conversion runner detects input in a worker and reuses a successful subscription probe", async () => {
  let convertMessages = 0;
  let detectMessages = 0;
  class FakeWorker {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    postMessage(message) {
      if (message.type === "cancel") return;
      queueMicrotask(() => {
        if (message.type === "detect") {
          detectMessages++;
          this.onmessage?.({ data: { id: message.id, input: detectSubscriptionInput(message.content) } });
        } else {
          convertMessages++;
          this.onmessage?.({ data: { id: message.id, result: convertSources(message.sources, message.options) } });
        }
      });
    }
    terminate() {}
  }
  const runner = createConversionRunner(() => new FakeWorker());
  const detected = await runner.detectInput("https://sub.example.test/secret?token=1");
  assert.deepEqual(detected.urls, ["https://sub.example.test/secret?token=1"]);
  assert.equal(detectMessages, 1);

  const content = "trojan://secret@edge.example.test:443#probe";
  const retry = await runner.shouldRetryContent(
    content,
    "remote-1",
    "https://sub.example.test/…",
    new AbortController().signal,
  );
  assert.equal(retry, false);
  const result = await runner.convert(
    [{ sourceId: "remote-1", sourceName: "https://sub.example.test/…", content }],
    { deduplicate: false },
  );
  assert.equal(convertMessages, 1);
  assert.equal(result.nodes[0].sources[0].sourceName, "https://sub.example.test/…");
});

test("quality groups submit one probe batch per node and keep direct IP checks independent", async () => {
  const [entry] = rowsFrom(rawUri);
  const calls = [];
  const scheduler = createTestScheduler(async request => {
    calls.push(request);
    return { results: request.probes.map(probe => ({ kind: probe.kind, response: { success: true } })) };
  });
  const counts = await scheduler.run(["tcping", "loss", "url204", "bandwidth", "entry", "exit"],
    [entry], normalizeTestSettings(null), { onStarted() {}, onProgress() {} });
  assert.deepEqual(calls[0].probes.map(probe => probe.kind), ["tcping", "loss", "url204", "bandwidth", "entry", "exit"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(counts, { succeeded: 6, failed: 0, unavailable: 0 });

  const [unsupported] = rowsFrom("tuic://11111111-1111-1111-1111-111111111111@edge.example:443#unsupported");
  const directCalls = [];
  const directScheduler = createTestScheduler(async request => {
    directCalls.push(request);
    return { results: request.probes.map(probe => ({ kind: probe.kind, response: {
      success: true, ...(probe.kind === "entry" ? { ipv4: ["8.8.8.8"], ipv4Status: "detected" } : { latencyMs: 4 }),
    } })) };
  });
  const result = await directScheduler.run(["tcping", "loss", "entry", "url204", "exit"], [unsupported],
    normalizeTestSettings(null), { onStarted() {}, onProgress() {} });
  assert.deepEqual(directCalls[0].probes.map(probe => probe.kind), ["tcping", "loss", "entry"]);
  assert.equal(directScheduler.getResult(unsupported.id, "entry").state, "done");
  assert.equal(directScheduler.getResult(unsupported.id, "loss").state, "done");
  assert.equal(directScheduler.getResult(unsupported.id, "url204").state, "unavailable");
  assert.deepEqual(result, { succeeded: 3, failed: 0, unavailable: 2 });
});

test("IP detection view normalizes addresses, derives stack and keeps family statuses independent", () => {
  assert.equal(normalizeIpAddress(" 2001:0db8:0:0::1 "), "2001:db8::1");
  assert.equal(normalizeIpAddress("203.0.113.8"), "203.0.113.8");
  assert.equal(normalizeIpAddress("999.0.0.1"), null);
  assert.equal(normalizeIpAddress("not-ip"), null);

  const cases = [
    ["ipv4", { success: true, ipv4: ["1.1.1.1"], ipv4Status: "detected", ipv6Status: "timeout" }, "ipv4", 1],
    ["ipv6", { success: true, ipv6: ["2001:db8::1"], ipv4Status: "failed", ipv6Status: "detected" }, "ipv6", 1],
    ["dual", { success: true, ipv4: ["1.1.1.1"], ipv6: ["2001:0db8::1", "2001:db8::1"], ipv4Status: "detected", ipv6Status: "detected" }, "dual", 2],
    ["unknown", { success: true, ipv4: [], ipv6: [], ipv4Status: "empty", ipv6Status: "timeout" }, "unknown", 0],
  ];
  for (const [label, result, stack, count] of cases) {
    const view = ipDetectionView(result);
    assert.equal(view.stack, stack, label);
    assert.equal(view.count, count, label);
    assert.equal(ipStackOf(result), stack, label);
  }
  const partial = ipDetectionView({
    success: true, ipv4: ["203.0.113.1"], ipv4Status: "detected",
    ipv6Status: "failed", ipv6Error: "IPv6 timeout",
  });
  assert.equal(partial.ipv4Status, "detected");
  assert.equal(partial.ipv6Status, "failed");
  assert.deepEqual(detectionIps({
    success: true, ipv4: ["203.0.113.1"], ipv6: ["2001:db8::1", "2001:0db8::1"],
  }, "entry"), ["203.0.113.1", "2001:db8::1"]);
  assert.equal(ipFamilyStatusLabel("empty"), "无记录");
  assert.equal(ipFamilyStatusLabel("timeout"), "超时");
});

test("batch IP address detection keeps entry and exit concurrency bounded", async () => {
  const entries = rowsFrom(Array.from({ length: 6 }, (_, index) =>
    rawUri.replace("example.com", `ip-${index}.test`)).join("\n"));
  let active = 0;
  let peakEntry = 0;
  let peakExit = 0;
  const scheduler = createTestScheduler(async request => {
    const kind = request.probes[0].kind;
    active++;
    if (kind === "entry") peakEntry = Math.max(peakEntry, active);
    if (kind === "exit") peakExit = Math.max(peakExit, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return { results: request.probes.map(probe => ({
      kind: probe.kind,
      response: {
        success: true, ipv4: ["203.0.113.1"], ipv4Status: "detected",
        ipv6Status: "empty", ipStack: "ipv4", ipCount: 1,
      },
    })) };
  });
  const settings = normalizeTestSettings({ entryConcurrency: 2, exitConcurrency: 1 });
  await scheduler.run("entry", entries, settings, { onStarted() {}, onProgress() {} });
  await scheduler.run("exit", entries, settings, { onStarted() {}, onProgress() {} });
  assert.equal(peakEntry, 2);
  assert.equal(peakExit, 1);
});

test("fixed concurrency respects each probe limit and the number of pending tasks", () => {
  const settings = normalizeTestSettings({
    entryIpFamily: "ipv4", exitIpFamily: "ipv6", exitIpSources: ["ipify_ipv4"], exitIpSourcesCustomOrder: true,
  });
  assert.equal(settings.entryConcurrency, 30);
  assert.equal(settings.entryDnsTimeoutMs, 5000);
  assert.equal(settings.entryDnsRetries, 0);
  assert.equal(settings.exitConcurrency, 30);
  assert.equal(settings.exitIpTimeoutMs, 10000);
  assert.equal(settings.exitIpRetries, 0);
  for (const removed of ["entryIpFamily", "exitIpFamily", "exitIpSources", "exitIpSourcesCustomOrder"])
    assert.equal(removed in settings, false, removed);
  for (const kind of ["tcping", "loss", "url204", "bandwidth", "entry", "exit"]) {
    const defaultCount = kind === "bandwidth" ? 3 : 30;
    assert.equal(testConcurrency(kind, settings, 900), defaultCount);
    assert.equal(testConcurrency(kind, { ...settings, [`${kind}Concurrency`]: 80 }, 900), 80);
    assert.equal(testConcurrency(kind, { ...settings, [`${kind}Concurrency`]: 999 }, 900), 512);
    assert.equal(testConcurrency(kind, settings, 2), 2);
    assert.equal(testConcurrency(kind, settings, 0), 0);
  }
  assert.equal(resolveFetchConcurrency(10, 3), 3);
  assert.equal(resolveFetchConcurrency(45, 100), 45);
  assert.equal(resolveFetchConcurrency(999, 1000), 512);
  assert.equal(resolveFetchConcurrency(10, 0), 0);
  assert.equal(testEnabled("entry", settings), true);
  assert.equal(testEnabled("exit", settings), true);
  assert.equal(testEnabled("entry", normalizeTestSettings({
    entryIpEnabled: false, entryRegionEnabled: false, entryTypeEnabled: false,
  })), false);
  assert.equal(testGroupConcurrency(["tcping", "loss", "url204", "bandwidth"], settings, 90), 3);
  assert.equal(testGroupConcurrency(["entry", "exit"], settings, 90), 30);
  assert.equal(testGroupConcurrency(["tcping", "loss", "url204", "bandwidth"],
    normalizeTestSettings({ bandwidthConcurrency: 1 }), 90), 1);
  assert.equal(testGroupConcurrency(["loss", "url204"],
    normalizeTestSettings({ lossConcurrency: 4, url204Concurrency: 8 }), 90), 4);
});

test("output columns group link measurements and IP results by quality dimension", () => {
  assert.deepEqual(OUTPUT_COLUMN_GROUPS.map(({ id, label }) => [id, label]), [
    ["basic", "节点信息"], ["sourceInfo", "来源信息"], ["linkQuality", "性能测试"], ["ipQuality", "拓扑测试"],
  ]);
  for (const key of ["index", "source", "conversionStatus"])
    assert.equal(OUTPUT_COLUMN_GROUP_BY_KEY.get(key), "sourceInfo");
  for (const key of ["name", "protocol", "securityLayer", "transport", "server", "port"])
    assert.equal(OUTPUT_COLUMN_GROUP_BY_KEY.get(key), "basic");
  for (const key of ["rtt", "loss", "http", "average", "peak", "perSecond"])
    assert.equal(OUTPUT_COLUMN_GROUP_BY_KEY.get(key), "linkQuality");
  for (const key of [
    "entryIp", "entryIpStack", "entryRegion", "entryType",
    "exitIp", "exitIpStack", "exitRegion", "exitType",
  ])
    assert.equal(OUTPUT_COLUMN_GROUP_BY_KEY.get(key), "ipQuality");
});

test("different test kinds run independently and duplicate starts are ignored", async () => {
  const entries = rowsFrom(rawUri);
  const wait = Promise.withResolvers();
  const scheduler = createTestScheduler(async ({ probes: [{ kind }] }) => {
    if (kind === "bandwidth") await wait.promise;
    return { results: [{ kind, response: { success: true } }] };
  });
  const run = kind => scheduler.run(kind, entries, normalizeTestSettings(null), {
    onStarted() {}, onProgress() {},
  });
  const speed = run("bandwidth");
  assert.equal(await run("bandwidth"), undefined);
  assert.equal((await run("tcping")).succeeded, 1);
  assert.equal(scheduler.isRunning("tcping"), false);
  assert.equal(scheduler.isRunning("bandwidth"), true);
  wait.resolve();
  await speed;
  assert.equal(scheduler.isRunning(), false);
});

test("paused test scheduling holds queued entries until resumed", async () => {
  const [entry] = rowsFrom(rawUri);
  const entries = [entry, { ...entry, id: "second", server: "second.example.test" }];
  const firstStarted = Promise.withResolvers();
  const firstResult = Promise.withResolvers();
  const calls = [];
  const scheduler = createTestScheduler(async () => {
    calls.push(1);
    firstStarted.resolve();
    await firstResult.promise;
    return { results: [{ kind: "tcping", response: { success: true, latencyMs: 20 } }] };
  });
  const run = scheduler.run("tcping", entries, normalizeTestSettings({ tcpingConcurrency: 1 }), {
    onStarted() {},
    onProgress() {},
  });
  await firstStarted.promise;
  scheduler.pause();
  firstResult.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(scheduler.isPaused(), true);
  assert.equal(calls.length, 1);
  scheduler.resume();
  await run;
  assert.equal(calls.length, 2);
  assert.equal(scheduler.isRunning(), false);
});

test("paused test scheduling does not leak into the next completed run", async () => {
  const [entry] = rowsFrom(rawUri);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const scheduler = createTestScheduler(async () => {
    started.resolve();
    await pending.promise;
    return { results: [{ kind: "tcping", response: { success: true, latencyMs: 20 } }] };
  });
  const run = scheduler.run("tcping", [entry], normalizeTestSettings({ tcpingConcurrency: 1 }), {
    onStarted() {},
    onProgress() {},
  });
  await started.promise;
  scheduler.pause();
  pending.resolve();
  await run;
  assert.equal(scheduler.isRunning(), false);
  assert.equal(scheduler.isPaused(), false);
});

test("stopping a test run cancels active requests and marks unfinished entries cancelled", async () => {
  const [entry] = rowsFrom(rawUri);
  const entries = [entry, { ...entry, id: "second", server: "second.example.test" }];
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const cancelled = [];
  const scheduler = createTestScheduler(async () => {
    started.resolve();
    return pending.promise;
  }, requestId => {
    cancelled.push(requestId);
  });
  const run = scheduler.run("tcping", entries, normalizeTestSettings({ tcpingConcurrency: 1 }), {
    onStarted() {},
    onProgress() {},
  });
  await started.promise;
  assert.equal(scheduler.stop(), true);
  assert.equal(scheduler.isRunning(), false);
  assert.equal(cancelled.length, 1);
  assert.equal(scheduler.getResult(entry.id, "tcping").state, "cancelled");
  assert.equal(scheduler.getResult("second", "tcping").state, "cancelled");
  pending.resolve({ results: [] });
  assert.equal(await run, undefined);
});

test("cleaning drops pending results and skips removed queued rows", async () => {
  const [entry] = rowsFrom(rawUri);
  const wait = Promise.withResolvers();
  let calls = 0;
  const scheduler = createTestScheduler(async () => {
    calls++;
    await wait.promise;
    return { results: [{ kind: "tcping", response: { success: true } }] };
  });
  const run = scheduler.run("tcping", [entry, { ...entry, id: "queued" }],
    normalizeTestSettings({ tcpingConcurrency: 1 }), { onStarted() {}, onProgress() {} });
  scheduler.removeResults(new Set([entry.id, "queued"]));
  wait.resolve();
  await run;
  assert.equal(calls, 1);
  assert.equal(scheduler.getResult(entry.id, "tcping"), undefined);
  assert.equal(scheduler.getResult("queued", "tcping"), undefined);
});

test("an old run cannot unlock a new test of the same kind after import", async () => {
  const entries = rowsFrom(rawUri);
  const old = Promise.withResolvers();
  const current = Promise.withResolvers();
  const requests = [old, current];
  const scheduler = createTestScheduler(() => requests.shift().promise);
  const start = () => scheduler.run("tcping", entries, normalizeTestSettings(null), {
    onStarted() {}, onProgress() {},
  });
  const first = start();
  scheduler.clearResults();
  const second = start();
  old.resolve({ results: [] });
  assert.equal(await first, undefined);
  assert.equal(scheduler.isRunning("tcping"), true);
  assert.equal(scheduler.getResult(entries[0].id, "tcping").state, "running");
  current.resolve({ results: [{ kind: "tcping", response: { success: true } }] });
  assert.equal((await second).succeeded, 1);
});

test("resetting results during a test suppresses late writes for a reused row ID", async () => {
  const [entry] = rowsFrom(rawUri);
  let finish;
  const scheduler = createTestScheduler(() => new Promise(resolve => { finish = resolve; }));
  const run = scheduler.run("tcping", [entry], normalizeTestSettings(null), {
    onStarted() {}, onProgress() {},
  });
  assert.equal(scheduler.getResult(entry.id, "tcping").state, "running");
  scheduler.clearResults();
  finish({ results: [{ kind: "tcping", response: { success: true, latencyMs: 10 } }] });
  assert.equal(await run, undefined);
  assert.equal(scheduler.getResult(entry.id, "tcping"), undefined);
});

test("settings migrate legacy values and remove obsolete rename tags independently", t => {
  const values = preferencesFor(t, {
    "nodesift.node-test-settings": JSON.stringify({
      tcpingTimeoutMs: 1000, bandwidthAutoDeleteThresholdMbps: 3, entryDnsRetries: 2,
      entryIpFamily: "ipv4", exitIpFamily: "ipv6", exitIpSources: ["ipify_ipv4"], exitIpSourcesCustomOrder: true,
    }),
    "nodesift.batch-rename-settings": JSON.stringify({
      linkType: false, tcping: true, url204: true, averageSpeed: true, peakSpeed: true,
    }),
    "nodesift.region-lookup-methods": JSON.stringify(["NODE_NAME", "REMOTE_API"]),
    "nodesift.detected-ip-region-methods": JSON.stringify(["LOCAL_GEOIP", "REMOTE_API"]),
    "nodesift.detected-ip-region-concurrency": "5",
    "nodesift.output-table-column-widths.v2": JSON.stringify({ name: 318, port: 2, invalid: -1 }),
    "nodesift.output-table-column-visibility.v1": JSON.stringify({ port: false, invalid: 3 }),
  });
  assert.deepEqual(loadCleaningSettings(), {
    tcpingFailureThresholdMs: 1000, lossRateFailureThresholdPercent: 10,
    url204FailureThresholdMs: 1000, bandwidthFailureThresholdMbps: 3,
  });
  const rename = loadRenameSettings();
  assert.equal(rename.entry.type, false);
  assert.equal(rename.exit.type, false);
  assert.equal("region" in rename.exit, false);
  assert.deepEqual(rename.entry, { type: false });
  assert.deepEqual(rename.route, { protocol: true, number: false });
  assert.equal(JSON.parse(values.get("nodesift.batch-rename-settings")).schemaVersion, RENAME_SETTINGS_SCHEMA_VERSION);
  const tests = loadTestSettings();
  assert.equal(tests.tcpingTimeoutMs, 2000);
  assert.equal(tests.lossAttempts, 10);
  assert.equal(tests.lossConcurrency, 30);
  assert.equal(tests.entryDnsRetries, 2);
  assert.equal(tests.entryConcurrency, 30);
  assert.equal(tests.entryDnsTimeoutMs, 5000);
  assert.equal(tests.exitConcurrency, 30);
  assert.equal(tests.exitIpTimeoutMs, 10000);
  assert.equal(tests.exitIpRetries, 0);
  for (const removed of ["entryIpFamily", "exitIpFamily", "exitIpSources", "exitIpSourcesCustomOrder"])
    assert.equal(removed in tests, false, removed);
  assert.equal(JSON.parse(values.get("nodesift.node-test-settings")).schemaVersion, SETTINGS_SCHEMA_VERSION);
  assert.equal(loadCleaningSettings().bandwidthFailureThresholdMbps, 3);
  const location = loadRegionSettings();
  assert.equal(location.entryMethod, "NODE_NAME");
  assert.equal(location.exitMethod, "LOCAL_GEOIP");
  assert.equal(location.entryConcurrency, 5);
  migrateRegionSettings(location);
  assert.deepEqual(loadRegionSettings(), location);
  assert.equal(values.get("nodesift.entry-region-method"), JSON.stringify("NODE_NAME"));
  assert.equal(values.get("nodesift.exit-region-method"), JSON.stringify("LOCAL_GEOIP"));
  assert.deepEqual(loadOutputColumnWidths(), { name: 318, port: 36 });
  assert.deepEqual(loadOutputColumnVisibility(), { port: false });
});

test("test settings migrate remembered or active fixed counts and discard obsolete concurrency fields", t => {
  const values = preferencesFor(t);
  const key = "nodesift.node-test-settings";
  const stored = {
    schemaVersion: 8,
    tcpingTimeoutMs: 735,
    tcpingConcurrencyMode: "percent", tcpingConcurrency: 81,
    url204ConcurrencyMode: "count", url204Concurrency: 9,
    bandwidthConcurrencyMode: "percent", bandwidthConcurrency: 45,
    entryConcurrencyMode: "percent", entryConcurrency: 2,
    exitConcurrencyMode: "count", exitConcurrency: "invalid",
    unlockConcurrencyMode: "count", unlockConcurrency: 41,
    unlockRequestConcurrency: 9, unlockServiceTimeoutMs: 6437, unlockTestIds: ["google_cn"],
    concurrencyValues: {
      tcping: { count: 6, percent: 81 },
      url204: { count: 2, percent: 30 },
      bandwidth: { percent: 45 },
      exit: { count: 11, percent: 50 },
    },
  };
  values.set(key, JSON.stringify(stored));
  const migrated = loadTestSettings();
  assert.deepEqual([
    migrated.tcpingConcurrency, migrated.lossConcurrency, migrated.url204Concurrency, migrated.bandwidthConcurrency,
    migrated.entryConcurrency, migrated.exitConcurrency,
  ], [6, 30, 9, 3, 30, 11]);
  assert.equal(migrated.tcpingTimeoutMs, 735);
  assert.equal(migrated.lossAttempts, 10);
  const saved = JSON.parse(values.get(key));
  assert.equal(saved.schemaVersion, SETTINGS_SCHEMA_VERSION);
  assert.equal(["unlockConcurrency", "unlockRequestConcurrency", "unlockServiceTimeoutMs", "unlockTestIds"]
    .some(field => field in saved), false);
  assert.ok(Object.keys(saved).every(field => !field.endsWith("ConcurrencyMode") && field !== "concurrencyValues"));
  assert.deepEqual(loadTestSettings(), migrated);

  values.set(key, JSON.stringify({ schemaVersion: 1, linkTypeConcurrencyMode: "count", linkTypeConcurrency: 3,
    unlockConcurrencyMode: "count", unlockConcurrency: 3, unlockTestIds: ["netflix"] }));
  const oldLink = loadTestSettings();
  assert.deepEqual([oldLink.entryConcurrency, oldLink.exitConcurrency], [3, 3]);

  values.set(key, JSON.stringify({ concurrency: 7 }));
  const oldGlobal = loadTestSettings();
  assert.deepEqual([
    oldGlobal.tcpingConcurrency, oldGlobal.lossConcurrency, oldGlobal.url204Concurrency, oldGlobal.bandwidthConcurrency,
    oldGlobal.entryConcurrency, oldGlobal.exitConcurrency,
  ], [7, 7, 7, 7, 7, 7]);
});

test("subscription settings migrate the fixed count or default and retain the open numeric range", t => {
  const values = preferencesFor(t);
  const key = "nodesift.subscription-settings";
  const legacy = { enabled: false, userAgentPreset: "custom", customUserAgent: "Fixture/1.0", timeoutSeconds: 75,
    concurrencyMode: "percent", concurrencyValues: { percent: 42, fixed: 2305 } };
  values.set(key, JSON.stringify(legacy));
  const settings = loadSubscriptionSettings();
  assert.equal(settings.concurrency, 512);
  assert.ok(!("enabled" in settings));
  assert.equal(settings.timeoutSeconds, 75);
  assert.equal(settings.customUserAgent, "Fixture/1.0");
  assert.ok(!("enabled" in JSON.parse(values.get(key))));
  assert.ok(!("concurrencyMode" in JSON.parse(values.get(key))));
  assert.ok(!("concurrencyValues" in JSON.parse(values.get(key))));
  assert.deepEqual(loadSubscriptionSettings(), settings);

  values.set(key, JSON.stringify({ ...legacy, concurrencyValues: { percent: 42 } }));
  assert.equal(loadSubscriptionSettings().concurrency, 10);
});

test("region settings keep one method and migrate historical ordered lists", t => {
  const values = preferencesFor(t, {
    "nodesift.entry-region-methods": JSON.stringify(["LOCAL_GEOIP", "REMOTE_API"]),
    "nodesift.exit-region-methods": JSON.stringify(["REMOTE_API", "LOCAL_GEOIP"]),
  });
  const location = loadRegionSettings();
  assert.equal(location.entryMethod, "LOCAL_GEOIP");
  assert.equal(location.exitMethod, "REMOTE_API");
  migrateRegionSettings(location);
  assert.equal(values.get("nodesift.entry-region-method"), JSON.stringify("LOCAL_GEOIP"));
  assert.equal(values.get("nodesift.exit-region-method"), JSON.stringify("REMOTE_API"));

  values.set("nodesift.entry-region-method", JSON.stringify("REMOTE_API"));
  values.set("nodesift.exit-region-method", JSON.stringify("LOCAL_GEOIP"));
  assert.equal(loadRegionSettings().entryMethod, "REMOTE_API");
  assert.equal(loadRegionSettings().exitMethod, "LOCAL_GEOIP");

  values.set("nodesift.entry-region-method", JSON.stringify("INVALID"));
  values.set("nodesift.exit-region-method", JSON.stringify("NODE_NAME"));
  assert.equal(loadRegionSettings().entryMethod, "NODE_NAME");
  assert.equal(loadRegionSettings().exitMethod, "LOCAL_GEOIP");

  for (const key of [...values.keys()]) values.delete(key);
  assert.equal(loadRegionSettings().entryMethod, "NODE_NAME");
  assert.equal(loadRegionSettings().exitMethod, "LOCAL_GEOIP");
});

test("region resolution uses the selected method without falling back to others and sends only IDs and hosts", async () => {
  const nodes = rowsFrom(`${rawUri.replace("#node", "#%E6%97%A5%E6%9C%AC")}\n${rawUri.replace("example.com", "lookup.example")}`);
  const calls = [];
  const lookup = createRegionLookup({
    getOutputEntries: () => nodes,
    getSettings: () => ({
      entryMethod: "LOCAL_GEOIP", exitMethod: "REMOTE_API",
      entryConcurrency: 5, exitConcurrency: 8,
    }),
    testing: { getResult() {}, getLinkDetectionSettings: () => ({}) },
    query: async args => {
      calls.push(args);
      return args.nodes.map(({ id, server }) => ({ id, countryCode: server === "lookup.example" ? "us" : null }));
    },
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });
  await lookup.enrichOutputRegions();
  assert.equal(lookup.getCountryCode(nodes[0].id), null);
  assert.equal(lookup.getCountryCode(nodes[1].id), "US");
  assert.deepEqual(calls.map(call => call.lookupMethod), ["LOCAL_GEOIP"]);
  assert.equal(calls[0].concurrency, 5);
  assert.deepEqual(calls[0].nodes, nodes.map(({ id, server }) => ({ id, server })));
  assert.equal(calls[0].geoIpDatabasePath, null);
  lookup.resetLookupState();
  assert.equal(lookup.getCountryCode(nodes[1].id), null);

  const nameCalls = [];
  const nameLookup = createRegionLookup({
    getOutputEntries: () => nodes,
    getSettings: () => ({
      entryMethod: "NODE_NAME", exitMethod: "REMOTE_API",
      entryConcurrency: 5, exitConcurrency: 8,
    }),
    testing: { getResult() {}, getLinkDetectionSettings: () => ({}) },
    query: async args => {
      nameCalls.push(args);
      return [];
    },
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });
  await nameLookup.enrichOutputRegions();
  assert.equal(nameLookup.getCountryCode(nodes[0].id), "JP");
  assert.equal(nameLookup.getCountryCode(nodes[1].id), null);
  assert.deepEqual(nameCalls, []);
});

test("region summaries reuse the name index and drain large IP queues in bounded batches", async () => {
  const entries = Array.from({ length: 260 }, (_, i) => ({ id: String(i), originalName: "日本" }));
  let reads = 0;
  const batches = [];
  const lookup = createRegionLookup({
    getOutputEntries() { reads++; return entries; },
    getSettings: () => ({
      entryMethod: "NODE_NAME", exitMethod: "LOCAL_GEOIP", entryConcurrency: 4, exitConcurrency: 4,
    }),
    testing: {
      getResult: id => ({
        state: "done",
        result: { success: true, ipv4: [`192.0.${Math.floor(Number(id) / 200)}.${Number(id) % 200 + 1}`] },
      }),
      getLinkDetectionSettings: () => ({ entryRegionEnabled: true, exitRegionEnabled: true }),
    },
    query: async ({ nodes }) => {
      batches.push(nodes.length);
      return nodes.map(({ id }) => ({ id, countryCode: "US" }));
    },
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });
  await lookup.enrichOutputRegions();
  for (const { id } of entries) {
    lookup.queueDetectedIpRegionLookups(id, "exit");
    assert.deepEqual(lookup.getNodeRegionSummary(id, "entry").codes, ["JP"]);
  }
  const deadline = Date.now() + 2_000;
  while (lookup.isLookupRunning() && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(batches, [128, 128, 4]);
  for (const { id } of entries) assert.deepEqual(lookup.getNodeRegionSummary(id, "exit").codes, ["US"]);
  assert.equal(reads, 1);
});

test("region summaries distinguish test states and keep entry and exit regions separate", async () => {
  const row = rowsFrom("trojan://secret@example.test:443#香港")[0];
  let entryState;
  let exitState;
  const testing = {
    getResult(_id, kind) { return kind === "entry" ? entryState : exitState; },
    getLinkDetectionSettings: () => ({ entryRegionEnabled: true, exitRegionEnabled: true }),
  };
  const lookup = createRegionLookup({
    getOutputEntries: () => [row],
    getSettings: () => ({
      entryMethod: "REMOTE_API", exitMethod: "REMOTE_API",
      entryConcurrency: 4, exitConcurrency: 4,
    }),
    testing,
    query: async ({ nodes }) => nodes.map(({ id, server }) => ({
      id,
      countryCode: server === "192.0.2.1" ? "HK" : server === "192.0.2.2" ? "TW" : "US",
    })),
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });

  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "not-tested");
  entryState = { state: "running" };
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "pending");
  entryState = { state: "unavailable" };
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "unavailable");
  entryState = { state: "error" };
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "failed");
  entryState = { state: "done", result: { success: true, ipv4: [], ipv6: [], ipv4Status: "empty", ipv6Status: "empty", ipStack: "unknown", ipCount: 0 } };
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "unrecognized");

  entryState = { state: "done", result: { success: true, ipv4: ["192.0.2.1", "192.0.2.2", "192.0.2.1"], ipv4Status: "detected", ipv6Status: "empty", ipStack: "ipv4", ipCount: 2 } };
  exitState = { state: "done", result: { success: true, ipv4: ["198.51.100.1"], ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1 } };
  lookup.queueDetectedIpRegionLookups();
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "pending");
  const deadline = Date.now() + 1_000;
  while (lookup.isLookupRunning() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(lookup.isLookupRunning(), false);
  assert.deepEqual(lookup.getNodeRegionSummary(row.id, "entry"), {
    state: "detected", names: ["中国香港", "中国台湾"], codes: ["HK", "TW"],
  });
  assert.deepEqual(lookup.getNodeRegionSummary(row.id, "exit"), {
    state: "detected", names: ["美国"], codes: ["US"],
  });
});

test("region query failures remain distinct from successful unknown IP lookups", async () => {
  const row = rowsFrom("trojan://secret@example.test:443#node")[0];
  const state = { current: { state: "done", result: { success: true, ipv4: ["192.0.2.5"], ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1 } } };
  const lookup = createRegionLookup({
    getOutputEntries: () => [row],
    getSettings: () => ({
      entryMethod: "REMOTE_API", exitMethod: "LOCAL_GEOIP",
      entryConcurrency: 4, exitConcurrency: 4,
    }),
    testing: {
      getResult: () => state.current,
      getLinkDetectionSettings: () => ({ entryRegionEnabled: true, exitRegionEnabled: true }),
    },
    query: async () => { throw new Error("lookup failed"); },
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });
  lookup.queueDetectedIpRegionLookups();
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "pending");
  const deadline = Date.now() + 1_000;
  while (lookup.isLookupRunning() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(lookup.getNodeRegionSummary(row.id, "entry").state, "failed");

  const unknownLookup = createRegionLookup({
    getOutputEntries: () => [row],
    getSettings: () => ({
      entryMethod: "REMOTE_API", exitMethod: "LOCAL_GEOIP",
      entryConcurrency: 4, exitConcurrency: 4,
    }),
    testing: {
      getResult: () => state.current,
      getLinkDetectionSettings: () => ({ entryRegionEnabled: true, exitRegionEnabled: true }),
    },
    query: async ({ nodes }) => nodes.map(({ id }) => ({ id, countryCode: null })),
    onNodesChanged() {}, onIpChanged() {}, appendLog() {},
  });
  unknownLookup.queueDetectedIpRegionLookups();
  const unknownDeadline = Date.now() + 1_000;
  while (unknownLookup.isLookupRunning() && Date.now() < unknownDeadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(unknownLookup.getNodeRegionSummary(row.id, "entry").state, "unrecognized");
});

test("subscription fallback uses one active request ID per attempt and aborts through that ID", async () => {
  const calls = [];
  const aborted = [];
  const create = request => createSubscriptionFetcher({
    request: async args => {
      calls.push(args);
      const content = await request(args);
      return { content, finalUrl: args.url, bytes: content.length, usedUserAgent: args.userAgent ?? "NekoBox/Android/1.4.2 (Prefer ClashMeta Format)" };
    },
    cancel: async id => { aborted.push(id); return true; },
    shouldRetryContent: async content => content === "unknown",
    appendLog() {},
  });
  const config = { userAgent: null, concurrency: 10, maxRedirects: 5, timeoutSeconds: 10, skipCertificateVerification: true };
  const fetcher = create(args => args.userAgent ? rawUri : "unknown");
  const controller = new AbortController();
  const result = await fetcher.fetchSubscriptionWithFallback("https://example.com", config, "remote-1", "batch", controller.signal, 1_000);
  assert.equal(result.content, rawUri);
  assert.deepEqual(calls.map(call => call.requestId), ["batch:1", "batch:2"]);
  assert.equal(calls[1].userAgent, "sing-box/1.15.0");
  assert.equal(calls[0].skipCertificateVerification, true);
  assert.equal(calls[0].maxBytes, 1_000);
  assert.ok(!("concurrency" in calls[0]));
  let deliver;
  const waiting = create(() => new Promise(resolve => { deliver = resolve; }));
  const processing = waiting.fetchSubscriptionWithFallback("https://example.com", { ...config, userAgent: "custom" }, "remote-2", "abort", controller.signal, 1_000);
  controller.abort();
  assert.deepEqual(aborted, ["abort:1"]);
  deliver(rawUri);
  await processing;
});

test("subscription display URLs hide path and query secrets", () => {
  assert.equal(
    displayUrl("https://user:pass@sub.example.test/api/v1/client/subscribe/secret-token?token=private"),
    "https://sub.example.test/…?…",
  );
  assert.equal(displayUrl("https://sub.example.test/"), "https://sub.example.test/");
});

test("preference reads fail closed when browser storage is unavailable", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new Error("storage disabled"); },
  });
  t.after(() => original
    ? Object.defineProperty(globalThis, "localStorage", original)
    : delete globalThis.localStorage);
  assert.equal(readPreference("nodesift.missing"), null);
});
