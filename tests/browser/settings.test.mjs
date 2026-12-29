
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const appVersion = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const testKey = "nodesift.node-test-settings";
const subscriptionKey = "nodesift.subscription-settings";
const rows = "#output-table-body tr[data-node-id]";
const node = "trojan://fixture@first.example.test:443#测试节点";
let server, browser, url;

before(async () => {
  server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  url = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({
    channel: process.env.NODESIFT_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chrome"),
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function app(t, seed = {}, pageOptions = {}) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 }, ...pageOptions });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(6_000);
  await page.addInitScript(({ seed, node }) => {
    for (const [key, value] of Object.entries(seed)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }
    window.settingWrites = [];
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      window.settingWrites.push(key);
      return set.call(this, key, value);
    };
    window.nativeCalls = [];
    window.clipboardText = node;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWebview: { label: "main" }, currentWindow: { label: "main" } },
      transformCallback: () => 0,
      async invoke(command, args) {
        window.nativeCalls.push({ command, args });
        if (command === "plugin:event|listen") return 0;
        if (command === "plugin:clipboard-manager|read_text") return window.clipboardText;
        const ipFields = (kind) => kind === "entry"
          ? {
              ipv4: ["203.0.113.8", "203.0.113.9"], ipv6: ["2001:db8::8"],
              ipv4Status: "detected", ipv6Status: "detected", ipStack: "dual", ipCount: 3, detectionTimeMs: 12,
            }
          : kind === "exit"
            ? {
                ipv4: ["198.51.100.8"], ipv6: [],
                ipv4Status: "detected", ipv6Status: "timeout", ipStack: "ipv4", ipCount: 1,
                detectionTimeMs: 35, ipv6Error: "IPv6 出口查询超时",
              }
            : {};
        if (command === "run_node_test") {
          return {
            success: true, latencyMs: 1500, downloadMbps: 42, ...ipFields(args.request.kind),
            cdnTypeDetected: args.request.detectCdnType,
          };
        }
        if (command === "run_node_test_group") {
          return { results: args.request.probes.map(probe => ({
            kind: probe.kind,
            response: {
              success: true, latencyMs: 1500, downloadMbps: 42, ...ipFields(probe.kind),
              cdnTypeDetected: probe.detectCdnType,
              ...(probe.kind === "loss" ? {
                lossRate: 10, lossAttempts: probe.lossAttempts ?? 10, lossSuccesses: 9,
              } : {}),
            },
          })) };
        }
        if (command === "cancel_node_tests") return true;
        if (command === "lookup_node_regions") {
          return args.nodes.map(({ id, server }) => ({ id, countryCode: server.startsWith("second") ? "JP" : "US" }));
        }
        if (command === "fetch_subscription") {
          return { content: node, bytes: new TextEncoder().encode(node).length, finalUrl: args.url, usedUserAgent: args.userAgent };
        }
        if (command === "plugin:dialog|open") return "D:/fixtures/custom-geoip.dat";
        throw new Error(`Unexpected native command: ${command}`);
      },
    };
  }, { seed, node });
  await page.goto(url);
  return page;
}

async function openSettings(page, category, subsection) {
  await closeEditor(page);
  if (!await page.locator("#app-settings-dialog").isVisible()) await page.locator("#settings-button").click();
  await page.locator(`#settings-tab-${category}`).click();
  if (subsection) await linkTab(page, subsection);
}

async function openEditor(page, key) {
  const dialog = page.locator("#settings-editor-dialog");
  if (await dialog.evaluate((element) => element.open)) {
    const active = await dialog.locator("[data-settings-editor-panel]").getAttribute("data-settings-editor-panel");
    if (active === key) return;
    await page.locator("#settings-editor-close").click();
  }
  await page.locator(`[data-settings-open-editor="${key}"]`).click();
}

async function closeEditor(page) {
  const dialog = page.locator("#settings-editor-dialog");
  if (await dialog.evaluate((element) => element.open)) await page.locator("#settings-editor-close").click();
}

async function linkTab(page, name) {
  const editors = {
    "入口分析": "entry-ip",
    "入口地区": "entry-region",
    "出口分析": "exit-ip",
    "出口地区": "exit-region",
  };
  const key = editors[name];
  assert.ok(key, `unknown settings editor: ${name}`);
  await openEditor(page, key);
}

function closeSettings(page) {
  return closeEditor(page).then(() => page.getByRole("button", { name: "关闭设置" }).click());
}

async function ensurePanelVisible(page, selector) {
  const control = page.locator(selector);
  if (await control.isVisible()) return;
  const key = await control.evaluate((element) => element.closest("[data-settings-editor-panel]")?.dataset.settingsEditorPanel);
  if (key) await openEditor(page, key);
}

async function edit(page, id, value) {
  const input = page.locator(`#${id}`);
  await ensurePanelVisible(page, `#${id}`);
  await input.fill(String(value));
  await input.press("Enter");
}

function number(page, id, value) {
  return edit(page, `${id}-number`, value);
}

async function assertFixedConcurrency(page, id, value, inputMax) {
  const row = page.locator(`#${id}`);
  await ensurePanelVisible(page, `#${id}`);
  const input = row.getByRole("spinbutton");
  assert.equal(await row.getByRole("radiogroup").count(), 0);
  assert.equal(await row.locator('input[type="range"]').count(), 0);
  assert.equal(await input.inputValue(), String(value));
  assert.equal(await input.getAttribute("min"), "1");
  assert.equal(await input.getAttribute("max"), inputMax === null ? null : String(inputMax));
  assert.equal(await input.getAttribute("step"), "1");
}

function read(page, key) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
}

function nativeCalls(page, command) {
  return page.evaluate((command) => window.nativeCalls.filter((entry) => entry.command === command).map((entry) => entry.args), command);
}

async function convert(page, input, count) {
  await page.evaluate((value) => { window.clipboardText = value; }, input);
  if (await page.locator("#output-empty-state").isVisible()) {
    await page.locator("#empty-import-clipboard-button").click();
  } else {
    await page.locator("#open-import-button").click();
    await page.locator("#import-clipboard-button").click();
  }
  await page.locator("#cancel-conversion-button").waitFor({ state: "visible" });
  await page.waitForFunction(({ rows, count }) => document.querySelectorAll(rows).length === count &&
    document.querySelector("#cancel-conversion-button").hidden &&
    ["done", "warning"].includes(document.querySelector("#processing-status").dataset.state), { rows, count });
}

async function probe(page, kind) {
  const button = page.locator(`[data-node-test-kind="${kind}"]`);
  const menuId = ["tcping", "loss", "url204", "bandwidth"].includes(kind)
    ? "link-test-menu-trigger"
    : "ip-test-menu-trigger";
  await page.locator(`#${menuId}`).click();
  const previousCallCount = (await nativeCalls(page, "run_node_test_group")).length;
  await button.click();
  await page.waitForFunction(({ kind, previousCallCount }) =>
    window.nativeCalls.filter(({ command }) => command === "run_node_test_group").length > previousCallCount &&
    /完成：成功 [1-9]\d*，失败 0，不具备条件 0$/.test(document.querySelector("#node-test-status").textContent) &&
    !document.querySelector(`[data-node-test-kind="${kind}"]`).disabled, { kind, previousCallCount });
  if (kind === "loss") {
    const column = page.locator('col[data-column-key="loss"]');
    const columnIndex = await column.evaluate((element) => Array.from(element.parentElement.children).indexOf(element));
    await page.waitForFunction(({ rows, columnIndex }) =>
      document.querySelector(`${rows} td:nth-child(${columnIndex + 1})`)?.textContent !== "—", { rows, columnIndex });
  }
  return (await nativeCalls(page, "run_node_test_group"))
    .findLast(({ request }) => request.probes.some(probe => probe.kind === kind))
    .request.probes.find(probe => probe.kind === kind);
}

test("the toolbar menus show and run only individual probe buttons", async (t) => {
  const page = await app(t);
  await convert(page, node, 1);
  assert.deepEqual(await page.locator(".toolbar-menu [data-node-test-kind]")
    .evaluateAll(buttons => buttons.map(button => button.dataset.nodeTestKind)), [
    "tcping", "loss", "url204", "bandwidth", "entry", "exit",
  ]);
  assert.equal(await page.locator(".toolbar-menu [data-node-test-group]").count(), 0);
  assert.equal(await page.locator(".toolbar-menu [data-node-test-selection]").count(), 0);

  const selectedProbe = await probe(page, "loss");
  assert.equal(selectedProbe.kind, "loss");
  const calls = await nativeCalls(page, "run_node_test_group");
  assert.deepEqual(calls.at(-1).request.probes.map(probe => probe.kind), ["loss"]);
  assert.match(await page.locator("#node-test-status").textContent(), /成功 1/);
  const lossColumn = page.locator('col[data-column-key="loss"]');
  assert.equal(await lossColumn.count(), 1);
  const lossColumnIndex = await lossColumn.evaluate(column =>
    Array.from(column.parentElement.children).indexOf(column));
  const lossCell = page.locator(rows).first().locator("td").nth(lossColumnIndex);
  assert.equal(await lossCell.textContent(), "10%");
  assert.match(await lossCell.getAttribute("title"), /9\/10 次连接成功/);
});

test("link quality settings migrate saved counts and feed the link probes", async (t) => {
  const page = await app(t, { [testKey]: JSON.stringify({
    schemaVersion: 8, tcpingTimeoutMs: 735, tcpingConcurrencyMode: "percent", tcpingConcurrency: 29,
    concurrencyValues: { tcping: { count: 6, percent: 29 } },
  }) });
  await openSettings(page, "speed-test");
  await openEditor(page, "tcping");
  const timeout = page.locator("#node-test-tcping-timeout-number");
  assert.equal(await page.getByRole("slider").count(), 0);
  assert.equal(await timeout.inputValue(), "0.735");
  assert.equal(await timeout.getAttribute("type"), "number");
  assert.equal(await timeout.getAttribute("min"), "0.5");
  assert.equal(await timeout.getAttribute("max"), "120");
  assert.equal(await timeout.getAttribute("step"), "1");
  await number(page, "node-test-tcping-timeout", 5);
  assert.equal(await timeout.inputValue(), "5");
  await page.evaluate(() => { window.settingWrites = []; });
  await number(page, "node-test-tcping-timeout", 108.356);
  assert.equal(await timeout.inputValue(), "108.356");
  assert.deepEqual(await page.evaluate(() => window.settingWrites), [testKey]);
  await number(page, "node-test-tcping-timeout", 0.753);
  assert.equal(await timeout.inputValue(), "0.753");

  const tcpingConcurrency = "node-test-tcping-concurrency";
  await assertFixedConcurrency(page, tcpingConcurrency, 6, 512);
  await number(page, tcpingConcurrency, 999);
  assert.equal(await page.locator(`#${tcpingConcurrency}-number`).inputValue(), "512");
  await number(page, tcpingConcurrency, 9);

  assert.equal(await page.locator("#node-test-loss-attempts-number").inputValue(), "10");
  await number(page, "node-test-loss-attempts", 12);
  await assertFixedConcurrency(page, "node-test-loss-concurrency", 30, 512);
  await number(page, "node-test-loss-concurrency", 14);

  await openEditor(page, "url204");
  assert.ok(await page.locator("#node-test-url204-settings").isVisible());
  await assertFixedConcurrency(page, "node-test-url204-concurrency", 30, 512);
  await edit(page, "node-test-url204", "https://first.example.test/204");
  await number(page, "node-test-url204-timeout", 2.75);
  await number(page, "node-test-url204-concurrency", 12);

  await openEditor(page, "bandwidth");
  assert.ok(await page.locator("#node-test-bandwidth-settings").isVisible());
  await edit(page, "node-test-bandwidth-url", "https://first.example.test/download");
  await number(page, "node-test-bandwidth-duration", 4.125);
  await number(page, "node-test-bandwidth-streams", 8);
  await assertFixedConcurrency(page, "node-test-bandwidth-concurrency", 3, 512);
  await number(page, "node-test-bandwidth-concurrency", 2);

  await page.reload();
  await openSettings(page, "speed-test");
  await openEditor(page, "tcping");
  assert.equal(await timeout.inputValue(), "0.753");
  assert.equal(await page.locator(`#${tcpingConcurrency}-number`).inputValue(), "9");
  await openEditor(page, "loss");
  assert.equal(await page.locator("#node-test-loss-attempts-number").inputValue(), "12");
  assert.equal(await page.locator("#node-test-loss-concurrency-number").inputValue(), "14");
  await closeSettings(page);
  await convert(page, node, 1);
  assert.equal((await probe(page, "tcping")).timeoutMs, 753);
  assert.equal((await probe(page, "loss")).lossAttempts, 12);
  const url204 = await probe(page, "url204");
  assert.equal(url204.url, "https://first.example.test/204");
  assert.equal(url204.timeoutMs, 2750);
  const bandwidth = await probe(page, "bandwidth");
  assert.equal(bandwidth.url, "https://first.example.test/download");
  assert.equal(bandwidth.durationMs, 4125);
  assert.equal(bandwidth.bandwidthStreams, 8);
  const settings = await read(page, testKey);
  assert.ok(!("tcpingConcurrencyMode" in settings));
  assert.ok(!("concurrencyValues" in settings));
  assert.equal(settings.url204Concurrency, 12);
  assert.equal(settings.bandwidthConcurrency, 2);
});

test("link switches preserve dependent values and selected region methods and simplified IP detection parameters affect requests", async (t) => {
  const page = await app(t);
  await openSettings(page, "ip-link-test", "入口分析");
  assert.equal(await page.locator("#node-test-entry-ip-family").count(), 0);
  assert.equal(await page.locator("#node-test-exit-ip-family").count(), 0);
  assert.equal(await page.locator("#node-test-exit-ip-sources").count(), 0);
  assert.equal(await page.locator("#node-test-entry-summary").textContent(), "并发 30 · 超时 5 秒 · 重试 0 次");
  assert.equal(await page.locator("#node-test-exit-summary").textContent(), "并发 30 · 超时 10 秒 · 重试 0 次");
  await page.getByRole("combobox", { name: "DNS 查询方式" }).selectOption("custom");
  await edit(page, "node-test-entry-dns-url", "https://first.example.test/dns-query");
  await number(page, "node-test-entry-dns-timeout", 4.5);
  await number(page, "node-test-entry-dns-retries", 5);
  await closeEditor(page);
  const entryGroup = page.getByRole("region", { name: "入口分析" });
  await entryGroup.getByRole("switch", { name: "IP 地址检测", exact: true }).press("Space");
  await openEditor(page, "entry-ip");
  assert.ok(await page.locator("#node-test-entry-dns-url").isDisabled());
  assert.ok(await page.locator("#node-test-entry-dns-url").isHidden());
  assert.equal(await page.locator("#node-test-entry-dns-url").inputValue(), "https://first.example.test/dns-query");
  await closeEditor(page);
  await entryGroup.getByRole("switch", { name: "IP 地址检测", exact: true }).press("Space");
  await openEditor(page, "entry-ip");
  assert.ok(await page.locator("#node-test-entry-dns-url").isEnabled());

  await linkTab(page, "入口地区");
  const entryMethod = page.locator("#entry-region-method");
  assert.equal(await page.locator("[id*='geoip-database']").count(), 0);
  assert.equal((await page.locator("#entry-region-options").textContent()).includes("内置 geoip.dat"), false);
  assert.ok(await entryMethod.getByRole("radio", { name: "节点名称匹配地区" }).isChecked());
  assert.ok(await page.locator("#entry-region-concurrency-number").isDisabled());
  await entryMethod.getByText("本地 GeoIP 数据库", { exact: true }).click();
  assert.equal(await read(page, "nodesift.entry-region-method"), "LOCAL_GEOIP");
  await number(page, "entry-region-concurrency", 999);
  assert.equal(await page.locator("#entry-region-concurrency-number").inputValue(), "512");
  await entryMethod.getByText("远程 API", { exact: true }).click();
  assert.ok(await page.locator("#entry-region-concurrency-number").isEnabled());
  await entryMethod.getByText("本地 GeoIP 数据库", { exact: true }).click();
  assert.equal(await read(page, "nodesift.entry-region-method"), "LOCAL_GEOIP");
  await closeEditor(page);
  await entryGroup.getByRole("switch", { name: "地区分析", exact: true }).press("Space");
  await linkTab(page, "入口地区");
  assert.ok(await page.locator("#entry-region-concurrency-number").isDisabled());
  await closeEditor(page);
  await entryGroup.getByRole("switch", { name: "地区分析", exact: true }).press("Space");
  await linkTab(page, "入口地区");
  await closeEditor(page);
  await entryGroup.getByRole("switch", { name: /类型分析/ }).press("Space");
  await openEditor(page, "entry-ip");
  await assertFixedConcurrency(page, "node-test-entry-concurrency", 30, 512);
  await number(page, "node-test-entry-concurrency", 7);

  await linkTab(page, "出口分析");
  await number(page, "node-test-exit-ip-timeout", 3.25);
  await number(page, "node-test-exit-ip-retries", 5);
  await linkTab(page, "出口地区");
  const exitMethod = page.locator("#exit-region-method");
  assert.equal(await exitMethod.getByRole("radio").count(), 2);
  assert.ok(await exitMethod.getByRole("radio", { name: "本地 GeoIP 数据库" }).isChecked());
  await exitMethod.getByText("远程 API", { exact: true }).click();
  assert.equal(await read(page, "nodesift.exit-region-method"), "REMOTE_API");
  await exitMethod.getByText("本地 GeoIP 数据库", { exact: true }).click();
  await number(page, "exit-region-concurrency", 105);
  const exitRegion = page.getByRole("region", { name: "出口分析" }).getByRole("switch", { name: "地区分析", exact: true });
  await closeEditor(page);
  await exitRegion.press("Space");
  await linkTab(page, "出口地区");
  assert.ok(await page.locator("#exit-region-concurrency-number").isDisabled());
  await closeEditor(page);
  await exitRegion.press("Space");
  await linkTab(page, "出口地区");
  assert.equal(await page.locator("#exit-region-concurrency-number").inputValue(), "105");
  await linkTab(page, "出口分析");
  await assertFixedConcurrency(page, "node-test-exit-concurrency", 30, 512);
  await number(page, "node-test-exit-concurrency", 5);

  await page.reload();
  await openSettings(page, "ip-link-test", "入口分析");
  await linkTab(page, "入口地区");
  assert.equal(await page.locator("#entry-region-concurrency-number").inputValue(), "512");
  assert.equal(await page.locator("[id*='geoip-database']").count(), 0);
  assert.ok(await page.locator("#entry-region-method").getByRole("radio", { name: "本地 GeoIP 数据库" }).isChecked());
  await linkTab(page, "入口分析");
  assert.equal(await page.locator("#node-test-entry-concurrency-number").inputValue(), "7");
  await linkTab(page, "出口分析");
  assert.equal(await page.locator("#node-test-exit-ip-timeout").count(), 1);
  assert.equal(await page.locator("#node-test-exit-concurrency-number").inputValue(), "5");
  const storedTests = await read(page, testKey);
  for (const removed of ["entryIpFamily", "exitIpFamily", "exitIpSources", "exitIpSourcesCustomOrder"])
    assert.equal(removed in storedTests, false, removed);
  await linkTab(page, "出口地区");
  assert.equal(await page.locator("#exit-region-concurrency-number").inputValue(), "105");
  assert.ok(await page.locator("#exit-region-method").getByRole("radio", { name: "本地 GeoIP 数据库" }).isChecked());
  await closeSettings(page);
  await convert(page, node, 1);
  const region = (await nativeCalls(page, "lookup_node_regions"))[0];
  assert.equal(region.lookupMethod, "LOCAL_GEOIP");
  assert.equal(region.concurrency, 512);
  assert.equal(region.geoIpDatabasePath, null);
  const entry = await probe(page, "entry");
  assert.equal(entry.entryDnsUrl, "https://first.example.test/dns-query");
  assert.equal("entryIpFamily" in entry, false);
  assert.equal(entry.timeoutMs, 4500);
  assert.equal(entry.entryDnsRetries, 5);
  assert.equal(entry.detectCdnType, false);
  const exit = await probe(page, "exit");
  assert.equal("exitIpSources" in exit, false);
  assert.equal("exitIpFamily" in exit, false);
  assert.equal(exit.timeoutMs, 3250);
  assert.equal(exit.exitIpRetries, 5);
});

test("IP address detection columns show multi-address results, stacks and full details", async (t) => {
  const page = await app(t);
  await convert(page, node, 1);
  await probe(page, "entry");
  await probe(page, "exit");
  for (const key of ["entryIpStack", "exitIpStack"])
    assert.equal(await page.locator(`col[data-column-key="${key}"]`).count(), 1, key);
  for (const key of ["entryIpCount", "exitIpCount"])
    assert.equal(await page.locator(`col[data-column-key="${key}"]`).count(), 0, key);
  const row = page.locator(rows).first();
  const cell = key => row.locator(`td[data-column-key="${key}"]`);
  assert.equal(await cell("entryIp").textContent(), "203.0.113.8 +2");
  assert.equal(await cell("entryIp").locator(".output-table-ip-more").textContent(), " +2");
  const entryTitle = await cell("entryIp").getAttribute("title");
  assert.match(entryTitle, /IPv4：203\.0\.113\.8, 203\.0\.113\.9/);
  assert.match(entryTitle, /IPv6：2001:db8::8/);
  assert.match(entryTitle, /检测耗时：12ms/);
  assert.deepEqual(await cell("entryIpStack").locator(".ip-stack-badge").allTextContents(), ["4", "6"]);
  assert.match(await cell("entryIpStack").getAttribute("title"), /双栈/);
  assert.equal(await cell("exitIp").textContent(), "198.51.100.8");
  assert.equal(await cell("exitIp").locator(".output-table-ip-more").count(), 0);
  const exitTitle = await cell("exitIp").getAttribute("title");
  assert.match(exitTitle, /IPv6：超时/);
  assert.match(exitTitle, /IPv6 错误：IPv6 出口查询超时/);
  assert.deepEqual(await cell("exitIpStack").locator(".ip-stack-badge").allTextContents(), ["4"]);

  await openSettings(page, "list");
  await openEditor(page, "output-columns-ipQuality");
  const group = page.locator('[data-output-column-group="ipQuality"]');
  const entryStackToggle = group.getByRole("checkbox", { name: "显示入口 IP 栈列" });
  assert.ok(await entryStackToggle.isChecked());
  await entryStackToggle.uncheck();
  assert.equal(await page.locator('col[data-column-key="entryIpStack"]').count(), 0);
  await entryStackToggle.check();
  assert.equal(await page.locator('col[data-column-key="entryIpStack"]').count(), 1);
});

test("subscription settings migrate the saved fixed count and retain custom text and bounded numbers", async (t) => {
  const page = await app(t, { [subscriptionKey]: JSON.stringify({
    enabled: false,
    concurrencyMode: "percent", concurrencyValues: { percent: 81, fixed: 23 },
  }) });
  await openSettings(page, "remote-fetch");
  assert.equal(await page.getByRole("switch", { name: "远程订阅拉取" }).count(), 0);
  assert.equal(await page.locator('[data-settings-open-editor="remote-fetch"]').count(), 0);
  assert.ok(await page.locator("#remote-fetch-options").isVisible());
  await page.getByRole("combobox", { name: "User-Agent" }).selectOption("custom");
  await edit(page, "custom-user-agent", "UI-Test/1.0");
  await page.getByRole("switch", { name: "跳过证书验证" }).press("Space");
  await number(page, "remote-timeout-seconds", 540);
  await number(page, "max-redirects", 123);
  await assertFixedConcurrency(page, "fetch-concurrency", 23, 512);
  await number(page, "fetch-concurrency", 2305);
  await assertFixedConcurrency(page, "fetch-concurrency", 512, 512);
  await closeSettings(page);

  await page.reload();
  await openSettings(page, "remote-fetch");
  assert.equal(await page.locator("#custom-user-agent").inputValue(), "UI-Test/1.0");
  assert.equal(await page.locator("#fetch-concurrency-number").inputValue(), "512");
  const settings = await read(page, subscriptionKey);
  assert.equal(settings.concurrency, 512);
  assert.ok(!("enabled" in settings));
  assert.ok(!("concurrencyMode" in settings));
  assert.ok(!("concurrencyValues" in settings));
  await closeSettings(page);
  const remote = "https://first.example.test/sub";
  await convert(page, remote, 1);
  const sourceColumn = page.locator('col[data-column-key="source"]');
  const sourceColumnIndex = await sourceColumn.evaluate((column) =>
    Array.from(column.parentElement.children).indexOf(column));
  const sourceCell = page.locator(rows).first().locator("td").nth(sourceColumnIndex);
  assert.equal(await sourceCell.textContent(), "https://first.example.test/…");
  assert.match(await sourceCell.locator(".output-table-truncate").getAttribute("title"), /remote-1/);
  const [request] = await nativeCalls(page, "fetch_subscription");
  assert.equal(request.userAgent, "UI-Test/1.0");
  assert.equal(request.maxRedirects, 123);
  assert.equal(request.timeoutSeconds, 540);
  assert.equal(request.skipCertificateVerification, false);
  assert.equal(request.maxBytes, 64 * 1024 * 1024);
});

test("column visibility, naming and cleaning affect the output and restore their settings", async (t) => {
  const page = await app(t);
  const other = "vless://123e4567-e89b-12d3-a456-426614174000@second.example.test:443#其他节点";
  await convert(page, `${node}\n${other}`, 2);
  await openSettings(page, "list");
  assert.equal(await page.locator('[data-settings-open-editor^="output-columns-"]').count(), 4);
  const columnSummary = page.locator("#output-column-summary-basic");
  const initialColumnSummary = await columnSummary.textContent();
  assert.match(initialColumnSummary, /^已启用 \d+\/\d+ 列$/);
  assert.match(await page.locator("#output-column-summary-source-info").textContent(), /^已启用 \d+\/\d+ 列$/);
  assert.match(await page.locator("#output-column-summary-link-quality").textContent(), /^已启用 \d+\/\d+ 列$/);
  assert.match(await page.locator("#output-column-summary-ip-quality").textContent(), /^已启用 \d+\/\d+ 列$/);
  await openEditor(page, "output-columns-basic");
  const group = page.locator('[data-output-column-group="basic"]');
  assert.equal(await group.getByRole("checkbox", { name: /显示全部/ }).count(), 0);
  assert.equal(await group.getByRole("checkbox", { name: "显示转换状态列" }).count(), 0);
  assert.equal(await group.getByRole("checkbox", { name: "显示序号列" }).count(), 0);
  const type = group.getByRole("checkbox", { name: "显示协议列" });
  await type.uncheck();
  assert.notEqual(await columnSummary.textContent(), initialColumnSummary);
  assert.equal(await page.locator('col[data-column-key="protocol"]').count(), 0);
  await type.check();
  assert.equal(await columnSummary.textContent(), initialColumnSummary);
  assert.equal(await page.locator('col[data-column-key="protocol"]').count(), 1);
  await type.uncheck();
  await closeEditor(page);
  await openEditor(page, "output-columns-sourceInfo");
  const sourceGroup = page.locator('[data-output-column-group="sourceInfo"]');
  const sourceSummary = page.locator("#output-column-summary-source-info");
  const beforeSourceSummary = await sourceSummary.textContent();
  assert.ok(await sourceGroup.getByRole("checkbox", { name: "显示序号列" }).isChecked());
  assert.ok(await sourceGroup.getByRole("checkbox", { name: "显示来源列" }).isChecked());
  const conversionStatus = sourceGroup.getByRole("checkbox", { name: "显示转换状态列" });
  assert.ok(await conversionStatus.isChecked());
  assert.ok(await conversionStatus.isEnabled());
  await conversionStatus.uncheck();
  assert.equal(await page.locator('col[data-column-key="conversionStatus"]').count(), 0);
  assert.notEqual(await sourceSummary.textContent(), beforeSourceSummary);
  await conversionStatus.check();
  assert.equal(await page.locator('col[data-column-key="conversionStatus"]').count(), 1);
  assert.equal(await sourceSummary.textContent(), beforeSourceSummary);
  await closeEditor(page);

  await openSettings(page, "rename");
  const preview = page.locator("#rename-preview");
  const oldPreview = await preview.textContent();
  await page.getByRole("switch", { name: "自动编号" }).check();
  assert.notEqual(await preview.textContent(), oldPreview);
  await page.getByRole("switch", { name: "直连节点命名简化" }).press("Space");
  await closeSettings(page);
  await page.locator("#batch-rename-button").click();
  assert.match(await page.locator(rows).first().textContent(), /#1/);
  await probe(page, "tcping");

  await openSettings(page, "cleaning");
  await number(page, "clean-tcping-threshold", 12);
  assert.equal(await page.locator("#clean-tcping-threshold-number").getAttribute("min"), "1");
  await number(page, "clean-tcping-threshold", 1200);
  await number(page, "clean-loss-threshold", 12);
  await number(page, "clean-url204-threshold", 980);
  await number(page, "clean-bandwidth-threshold", 6);
  await closeEditor(page);
  await page.locator('[data-settings-open-editor="clean-batch"]').click();
  await page.getByRole("checkbox", { name: "删除重复节点" }).check();
  assert.equal(await page.locator("#clean-batch-summary").textContent(), "已选 1 项");
  await closeEditor(page);
  await closeSettings(page);
  await page.locator("#clean-nodes-button").click();
  await page.locator("#clean-configured").click();
  assert.equal(await page.locator(rows).count(), 2);
  await openSettings(page, "cleaning");
  await page.locator('[data-settings-open-editor="clean-batch"]').click();
  await page.getByRole("checkbox", { name: "删除高 TCPing 延迟节点" }).check();
  assert.equal(await page.locator("#clean-batch-summary").textContent(), "已选 2 项");
  await closeEditor(page);
  await closeSettings(page);
  await page.locator("#clean-nodes-button").click();
  await page.locator("#clean-configured").click();
  assert.equal(await page.locator(rows).count(), 0);

  await page.reload();
  await convert(page, "trojan://fixture@reloaded.example.test:443#reloaded", 1);
  assert.equal(await page.locator('col[data-column-key="protocol"]').count(), 0);
  await openSettings(page, "list");
  assert.notEqual(await page.locator("#output-column-summary-basic").textContent(), initialColumnSummary);
  await openEditor(page, "output-columns-basic");
  assert.equal(await type.isChecked(), false);
  assert.equal(await page.getByRole("checkbox", { name: /显示全部/ }).count(), 0);
  await closeEditor(page);
  await openSettings(page, "cleaning");
  assert.equal(await page.locator("#clean-tcping-threshold-number").inputValue(), "1200");
  assert.equal(await page.locator("#clean-loss-threshold-number").inputValue(), "12");
  assert.equal(await page.locator("#clean-url204-threshold-number").inputValue(), "980");
  assert.equal(await page.locator("#clean-bandwidth-threshold-number").inputValue(), "6");
  await page.locator('[data-settings-open-editor="clean-batch"]').click();
  assert.ok(await page.getByRole("checkbox", { name: "删除高 TCPing 延迟节点" }).isChecked());
  assert.ok(await page.getByRole("checkbox", { name: "删除重复节点" }).isChecked());
  assert.equal(await page.getByRole("checkbox", { name: "删除高丢包率节点" }).isChecked(), false);
  assert.equal(await page.getByRole("checkbox", { name: "删除高 204 URL 延迟节点" }).isChecked(), false);
  assert.equal(await page.getByRole("checkbox", { name: "删除低带宽节点" }).isChecked(), false);
  await closeEditor(page);
  await openSettings(page, "rename");
  assert.ok(await page.getByRole("switch", { name: "自动编号" }).isChecked());
  assert.ok(await page.getByRole("switch", { name: "直连节点命名简化" }).isChecked());
});

test("settings navigation and control groups fit the desktop and narrow layouts", async (t) => {
  const page = await app(t);
  for (const width of [1180, 880, 390]) {
    await page.setViewportSize({ width, height: 780 });
    await page.locator("#settings-button").click();
    const categories = page.getByRole("navigation", { name: "设置分类" }).getByRole("button");
    assert.equal(await categories.count(), 7);
    for (const category of ["remote-fetch", "speed-test", "ip-link-test", "cleaning", "list", "rename", "about"]) {
      await openSettings(page, category);
      assert.equal(await page.locator(".settings-nav-button[aria-current=page]:visible").count(), 1);
      assert.ok(await page.locator("#settings-content").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), `${category} at ${width}px`);
    }
    await openSettings(page, "ip-link-test");
    for (const group of ["settings-entry-detection-title", "settings-exit-detection-title"]) {
      assert.ok(await page.locator(`#${group}`).isVisible(), `${group} at ${width}px`);
    }
    assert.ok(await page.locator("#settings-content").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), `ip-link-test at ${width}px`);
    const sidebar = await page.locator(".settings-sidebar").boundingBox();
    const close = await page.locator("#settings-dialog-close").boundingBox();
    await page.locator("#settings-content").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    assert.deepEqual(await page.locator(".settings-sidebar").boundingBox(), sidebar);
    assert.deepEqual(await page.locator("#settings-dialog-close").boundingBox(), close);
    await page.keyboard.press("Escape");
    assert.ok(!await page.locator("#app-settings-dialog").isVisible());
  }
});

test("secondary dialogs adapt to content and keep headers visible while scrolling", async (t) => {
  const page = await app(t, {}, { deviceScaleFactor: 2 });
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 2);
  await page.locator("#settings-button").click();
  await page.locator("#settings-tab-speed-test").click();

  const settingsDialog = page.locator("#app-settings-dialog");
  assert.equal(Math.round((await settingsDialog.boundingBox()).height), 640);
  await page.locator('[data-settings-open-editor="tcping"]').click();
  const editor = page.locator("#settings-editor-dialog");
  const editorContent = page.locator("#settings-editor-content");
  const shortSize = await editor.evaluate((dialog) => dialog.getBoundingClientRect().height);
  assert.equal(Math.round((await editor.boundingBox()).width), 820);
  assert.equal(Math.round((await page.locator("#node-test-tcping-timeout-number").boundingBox()).width), 60);
  assert.equal(await page.locator("#node-test-tcping-timeout-number").getAttribute("type"), "number");
  assert.ok(shortSize < 240, `single-setting editor should shrink to content, received ${shortSize}px`);
  assert.ok(await editorContent.evaluate((content) => content.scrollHeight <= content.clientHeight + 1));

  await page.setViewportSize({ width: 390, height: 420 });
  const expandedPanel = page.locator('[data-settings-editor-panel="tcping"]');
  await expandedPanel.evaluate((panel) => {
    for (let index = 0; index < 12; index += 1) {
      const row = document.createElement("div");
      row.className = "settings-row";
      row.dataset.layoutTestRow = "true";
      row.textContent = `动态设置项 ${index + 1}`;
      panel.append(row);
    }
  });

  const expandedSize = await editor.evaluate((dialog) => {
    const rect = dialog.getBoundingClientRect();
    return { height: rect.height, top: rect.top, left: rect.left, width: rect.width };
  });
  assert.equal(expandedSize.width, 354);
  assert.ok(expandedSize.height <= 384, `editor should stay within the short viewport, received ${expandedSize.height}px`);
  assert.ok(Math.abs(expandedSize.top + expandedSize.height / 2 - 210) <= 1);
  assert.ok(Math.abs(expandedSize.left + expandedSize.width / 2 - 195) <= 1);
  assert.ok(await editorContent.evaluate((content) => content.scrollHeight > content.clientHeight));
  assert.ok(await editorContent.evaluate((content) => content.scrollWidth <= content.clientWidth + 1));
  const titlebar = await editor.locator(".settings-titlebar").boundingBox();
  await editorContent.evaluate((content) => { content.scrollTop = content.scrollHeight; });
  assert.deepEqual(await editor.locator(".settings-titlebar").boundingBox(), titlebar);

  await expandedPanel.locator("[data-layout-test-row]").evaluateAll((rows) => rows.forEach((row) => { row.hidden = true; }));
  const collapsedSize = await editor.evaluate((dialog) => dialog.getBoundingClientRect().height);
  assert.ok(collapsedSize < expandedSize.height);
  assert.ok(await editorContent.evaluate((content) => content.scrollHeight <= content.clientHeight + 1));
  await page.locator("#settings-editor-close").click();
  const editorOpener = page.locator('[data-settings-open-editor="tcping"]');
  assert.ok(await editorOpener.evaluate((button) => button === document.activeElement));
  await editorOpener.click();
  await page.keyboard.press("Escape");
  assert.equal(await editor.evaluate((dialog) => dialog.open), false);
  assert.ok(await editorOpener.evaluate((button) => button === document.activeElement));
  await page.locator("#settings-dialog-close").click();

  await page.setViewportSize({ width: 390, height: 240 });
  await page.locator("#open-import-button").click();
  await page.locator("#import-qr-button").click();
  const qrDialog = page.locator("#qr-scanner-dialog");
  const qrBody = page.locator(".qr-scanner-body");
  const qrSize = await qrDialog.evaluate((dialog) => {
    const rect = dialog.getBoundingClientRect();
    return { height: rect.height, top: rect.top, close: dialog.querySelector("#qr-scanner-close").getBoundingClientRect().toJSON() };
  });
  assert.ok(qrSize.height <= 208, `QR dialog should stay within the short viewport, received ${qrSize.height}px`);
  assert.ok(qrSize.top >= 0 && qrSize.close.top >= 0 && qrSize.close.bottom <= 240);
  assert.ok(await qrBody.evaluate((body) => body.scrollHeight > body.clientHeight));
  assert.ok(await qrBody.evaluate((body) => body.scrollWidth <= body.clientWidth + 1));
  const qrHeader = await qrDialog.locator(".qr-scanner-header").boundingBox();
  await qrBody.evaluate((body) => { body.scrollTop = body.scrollHeight; });
  assert.deepEqual(await qrDialog.locator(".qr-scanner-header").boundingBox(), qrHeader);
  await page.locator("#qr-scanner-cancel").click();
});

test("settings rows stay aligned and live summaries adapt across categories", async (t) => {
  const page = await app(t, {}, { deviceScaleFactor: 2 });
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 2);
  await page.locator("#settings-button").click();
  const dialog = page.locator("#app-settings-dialog");
  const expectedSize = await dialog.boundingBox();
  assert.equal(Math.round(expectedSize.width), 920);
  assert.equal(Math.round(expectedSize.height), 640);

  const categories = ["list", "remote-fetch", "speed-test", "ip-link-test", "cleaning", "rename", "about"];
  const summaries = {
    list: ["output-column-summary-basic", "output-column-summary-source-info", "output-column-summary-link-quality", "output-column-summary-ip-quality"],
    "speed-test": ["node-test-tcping-summary", "node-test-loss-summary", "node-test-url204-summary", "node-test-bandwidth-summary"],
    "ip-link-test": ["node-test-entry-summary", "entry-region-summary", "node-test-exit-summary", "exit-region-summary"],
    cleaning: ["clean-batch-summary", "clean-protocols-summary", "clean-regions-summary"],
  };
  for (const category of categories) {
    await page.locator(`#settings-tab-${category}`).click();
    assert.ok(await page.locator("#settings-content").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), category);
    assert.deepEqual(await dialog.boundingBox(), expectedSize);
    for (const summaryId of summaries[category] ?? [])
      assert.ok((await page.locator(`#${summaryId}`).textContent())?.trim(), `${summaryId} is populated`);
    const columns = await page.locator(`#settings-pane-${category} .settings-setting-row`).evaluateAll((rows) => rows.map((row) => {
      const control = row.querySelector(".settings-setting-control, .settings-setting-placeholder");
      const action = row.querySelector(".settings-setting-action-button, .settings-setting-placeholder:last-child");
      return [control?.getBoundingClientRect().left, action?.getBoundingClientRect().left];
    }));
    const controlColumns = columns.map(([left]) => left).filter((left) => left !== undefined);
    const actionColumns = columns.map(([, left]) => left).filter((left) => left !== undefined);
    assert.ok(controlColumns.every((left) => Math.abs(left - controlColumns[0]) < 1), `${category} switch column`);
    assert.ok(actionColumns.every((left) => Math.abs(left - actionColumns[0]) < 1), `${category} action column`);
  }

  await page.locator("#settings-tab-list").click();
  const columnSummary = page.locator("#output-column-summary-basic");
  const beforeColumnSummary = await columnSummary.textContent();
  assert.equal(await page.locator("#settings-editor-dialog").evaluate((dialog) => dialog.open), false);
  await openEditor(page, "output-columns-basic");
  const firstColumn = page.locator('[data-output-column-group="basic"] input[type="checkbox"]:not(:disabled)').first();
  const beforeColumn = await firstColumn.isChecked();
  await firstColumn.click();
  assert.notEqual(await firstColumn.isChecked(), beforeColumn);
  assert.notEqual(await columnSummary.textContent(), beforeColumnSummary);
  await closeEditor(page);

  await page.locator("#settings-tab-speed-test").click();
  const tcpingSummary = page.locator("#node-test-tcping-summary");
  const beforeTcping = await tcpingSummary.textContent();
  await page.locator('[data-settings-open-editor="tcping"]').click();
  await number(page, "node-test-tcping-timeout", 4);
  assert.notEqual(await tcpingSummary.textContent(), beforeTcping);
  await page.locator("#settings-editor-close").click();

  await page.locator("#settings-tab-remote-fetch").click();
  const remoteTimeout = page.locator("#remote-timeout-seconds-number");
  assert.equal(await remoteTimeout.inputValue(), "10");
  await number(page, "remote-timeout-seconds", 37);
  assert.equal(await remoteTimeout.inputValue(), "37");

  await page.locator("#settings-tab-cleaning").click();
  const tcpingThreshold = page.locator("#clean-tcping-threshold-number");
  assert.equal(await tcpingThreshold.inputValue(), "1000");
  assert.equal(await tcpingThreshold.getAttribute("step"), "100");
  assert.equal(await page.locator("#clean-url204-threshold-number").getAttribute("step"), "100");
  assert.equal(await page.locator("#clean-loss-threshold-number").getAttribute("step"), "1");
  assert.equal(await page.locator("#clean-bandwidth-threshold-number").getAttribute("step"), "1");
  const stepper = page.locator("#clean-tcping-threshold .settings-number-stepper");
  assert.deepEqual(await stepper.evaluate((element) => [...element.children].map((child) =>
    child instanceof HTMLInputElement ? "input" : child.getAttribute("data-step-direction"))), ["decrease", "input", "increase"]);
  const stepBoxes = await stepper.evaluate((element) => {
    const [decrease, input, increase] = [...element.children].map((child) => child.getBoundingClientRect());
    return { decreaseRight: decrease.right, inputLeft: input.left, inputRight: input.right, increaseLeft: increase.left };
  });
  assert.ok(stepBoxes.decreaseRight <= stepBoxes.inputLeft + 1);
  assert.ok(stepBoxes.increaseLeft >= stepBoxes.inputRight - 1);
  await page.getByRole("button", { name: "增加 TCPing 延迟阈值" }).click();
  assert.equal(await tcpingThreshold.inputValue(), "1100");
  await page.getByRole("button", { name: "减少 TCPing 延迟阈值" }).click();
  assert.equal(await tcpingThreshold.inputValue(), "1000");
  await number(page, "clean-tcping-threshold", 1750);
  assert.equal(await tcpingThreshold.inputValue(), "1750");
  assert.equal(await page.locator("#settings-editor-dialog").evaluate((dialog) => dialog.open), false);
  assert.equal(await page.locator('[data-settings-open-editor="clean-tcping-threshold"]').count(), 0);
  assert.equal(await page.locator("#settings-pane-cleaning [role=switch]").count(), 0);
  await page.locator('[data-settings-open-editor="clean-batch"]').click();
  assert.equal(await page.locator("#clean-batch-options input[type=checkbox]").count(), 7);
  await page.getByRole("checkbox", { name: "按协议删除" }).check();
  assert.equal(await page.locator("#clean-batch-summary").textContent(), "已选 1 项");
  await page.locator("#settings-editor-close").click();
  assert.equal(await page.locator("#clean-list-mode").count(), 0);
  const protocolSummary = page.locator("#clean-protocols-summary");
  const previousProtocols = await protocolSummary.textContent();
  await page.locator('[data-settings-open-editor="clean-protocols"]').click();
  const protocolOptions = page.locator("#clean-protocol-options input[type=checkbox]");
  await protocolOptions.first().click();
  assert.equal(await protocolSummary.textContent(), "已选 1 种");
  await page.locator("#clean-protocols-invert").click();
  const protocolCount = await protocolOptions.count();
  assert.equal(await protocolSummary.textContent(), `已选 ${protocolCount - 1} 种`);
  assert.notEqual(await protocolSummary.textContent(), previousProtocols);
  await page.locator("#settings-editor-close").click();

  const regionSummary = page.locator("#clean-regions-summary");
  await page.locator('[data-settings-open-editor="clean-regions"]').click();
  const regionOptions = page.locator("#clean-region-options input[type=checkbox]");
  const regionCount = await regionOptions.count();
  await page.locator("#clean-regions-invert").click();
  const selectedRegions = await regionOptions.evaluateAll((inputs) => inputs.filter((input) => input.checked).length);
  assert.equal(selectedRegions, regionCount);
  assert.equal(await regionSummary.textContent(), `已选 ${regionCount} 个地区`);
  await page.locator("#clean-regions-invert").click();
  assert.equal(await regionSummary.textContent(), "已选 0 个地区");
  await page.locator("#settings-editor-close").click();

  await page.setViewportSize({ width: 900, height: 480 });
  await page.locator("#settings-tab-rename").click();
  const content = page.locator("#settings-content");
  const preview = page.locator(".settings-preview-group");
  assert.ok(await content.evaluate((element) => element.scrollHeight > element.clientHeight));
  await content.evaluate((element) => { element.scrollTop = 320; });
  const contentTop = (await content.boundingBox()).y;
  const previewTop = (await preview.boundingBox()).y;
  assert.ok(previewTop >= contentTop - 1 && previewTop <= contentTop + 2, `sticky preview top ${previewTop}, content top ${contentTop}`);

  await page.setViewportSize({ width: 390, height: 300 });
  for (const category of categories) {
    await page.locator(`#settings-tab-${category}`).click();
    assert.ok(await page.locator("#settings-content").evaluate((element) => element.scrollWidth <= element.clientWidth + 1), `${category} at narrow viewport`);
  }
  const narrowSize = await dialog.boundingBox();
  assert.ok(narrowSize.width <= 378 && narrowSize.height <= 288);
});

test("about page shows app version, open-source cores, bundled resources and licenses", async (t) => {
  const page = await app(t);
  await openSettings(page, "about");
  const pane = page.locator("#settings-pane-about");
  assert.ok(await pane.isVisible());
  assert.equal(await page.locator("#about-app-version").textContent(), appVersion);
  const text = await pane.textContent();
  for (const content of [
    "NodeSift", "Submorph", "Mihomo", "内置 GeoIP 数据库", "geoip.dat",
    "v1.19.36", "15.8 MiB", "MIHOMO-LICENSE.txt",
    "GPL-3.0", "ISC", "Lucide",
  ]) assert.ok(text.includes(content), content);

  const search = page.getByRole("searchbox", { name: "搜索设置项" });
  await search.fill("Mihomo");
  await page.locator("#settings-search-list").getByRole("button").filter({ hasText: "Mihomo" }).first().click();
  assert.equal(await page.locator("#settings-tab-about").getAttribute("aria-current"), "page");
  assert.ok(await pane.isVisible());
  assert.equal(await pane.locator(".settings-search-target").textContent(), "Mihomo");
});

test("search opens the correct page and parameter editor, locates controls and remembers the category", async (t) => {
  const page = await app(t);
  await openSettings(page, "rename");
  const search = page.getByRole("searchbox", { name: "搜索设置项" });
  await search.fill("测量时长");
  assert.equal(await page.getByRole("navigation", { name: "设置分类" }).getByRole("button").count(), 7);
  await search.press("Enter");
  assert.equal(await page.locator("#settings-tab-speed-test").getAttribute("aria-current"), "page");
  assert.ok(await page.locator("#node-test-bandwidth-duration").evaluate((row) =>
    row.classList.contains("settings-search-target") && row.contains(document.activeElement)));
  assert.ok(await page.locator("#settings-editor-dialog").evaluate((dialog) => dialog.open));

  await closeEditor(page);
  await search.fill("DNS 查询方式");
  await page.locator("#settings-search-list").getByRole("button", { name: /DNS 查询方式/ }).click();
  assert.ok(await page.locator("#settings-editor-dialog").evaluate((dialog) => dialog.open));
  assert.equal(await page.evaluate(() => document.activeElement?.id), "node-test-entry-dns-mode");
  await closeEditor(page);
  await page.locator("#node-test-entry-ip-enabled").uncheck();
  assert.equal(await page.locator("#node-test-entry-ip-enabled").isChecked(), false);
  assert.equal(await page.locator("#node-test-entry-ip-options").isHidden(), true);
  await search.fill("自定义 DoH 地址");
  await search.press("Enter");
  const entrySwitch = page.locator("#node-test-entry-ip-enabled");
  assert.equal(await entrySwitch.isChecked(), false);
  assert.deepEqual(await page.evaluate(() => ({ active: document.activeElement?.id, editorOpen: document.querySelector("#settings-editor-dialog").open })), { active: "node-test-entry-ip-enabled", editorOpen: false });
  assert.equal(await page.locator("#settings-editor-dialog").evaluate((dialog) => dialog.open), false);
  assert.ok(await page.locator("#node-test-entry-dns-url").isHidden());

  await page.reload();
  await page.locator("#settings-button").click();
  assert.equal(await page.locator("#settings-tab-ip-link-test").getAttribute("aria-current"), "page");
  assert.ok(await page.locator("#settings-pane-ip-link-test").isVisible());
  await search.fill("no matching setting");
  assert.match(await page.locator("#settings-search-status").textContent(), /没有匹配/);
  await search.press("Escape");
  assert.ok(await page.locator("#settings-pane-ip-link-test").isVisible());
});

test("concurrency settings and subscription dispatch use fixed counts and deduplicated requests", async (t) => {
  const page = await app(t);
  const nodes = Array.from({ length: 5 }, (_, index) => `trojan://fixture@node${index}.example.test:443#node${index}`);
  await convert(page, nodes.join("\n"), nodes.length);
  await openSettings(page, "speed-test");
  assert.equal(await page.locator("#node-test-tcping-concurrency-estimate").count(), 0);
  await number(page, "node-test-tcping-concurrency", 3);
  assert.equal(await page.locator("#node-test-tcping-concurrency-number").inputValue(), "3");
  await closeSettings(page);

  await page.evaluate(() => {
    window.clipboardText = "https://example.test/one\nhttps://example.test/one\nhttps://example.test/two";
  });
  await openSettings(page, "remote-fetch");
  assert.equal(await page.locator("#fetch-concurrency-estimate").count(), 0);
  await number(page, "fetch-concurrency", 1);
  assert.equal(await page.locator("#fetch-concurrency-number").inputValue(), "1");
  await closeSettings(page);

  await page.evaluate(() => {
    const { invoke } = window.__TAURI_INTERNALS__;
    window.pendingFetches = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const response = await invoke(command, args);
      if (command === "fetch_subscription") {
        await new Promise(resolve => window.pendingFetches.push(resolve));
      }
      return response;
    };
  });
  await page.locator("#open-import-button").click();
  await page.locator("#import-clipboard-button").click();
  for (const expectedRequests of [1, 2]) {
    await page.waitForFunction((expected) => window.pendingFetches.length === 1 &&
      window.nativeCalls.filter(({ command }) => command === "fetch_subscription").length === expected, expectedRequests);
    await page.evaluate(() => window.pendingFetches.shift()());
  }
  await page.waitForFunction(() => document.querySelector("#cancel-conversion-button").hidden &&
    document.querySelector("#processing-status").dataset.state === "done");
  assert.deepEqual((await nativeCalls(page, "fetch_subscription")).map(request => request.url), [
    "https://example.test/one", "https://example.test/two",
  ]);
});
