import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const node = "trojan://fixture@first.example.test:443#测试节点";
const lossyNode = "vless://11111111-1111-4111-8111-111111111111@node.example.test:443?encryption=none&foo=bar#lossy";
const rows = "#output-table-body tr[data-node-id]";
let server;
let browser;
let url;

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

async function app(t, pageOptions = {}, seed = {}) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 }, ...pageOptions });
  const errors = [];
  page.on("pageerror", error => errors.push(error));
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(8_000);
  await page.addInitScript(({ node, seed }) => {
    for (const [key, value] of Object.entries(seed)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }
    window.nativeCalls = [];
    window.savedFiles = [];
    window.saveDialogs = [];
    window.clipboardText = "";
    window.fileContents = node;
    window.filePath = "D:/fixtures/import.yaml";
    window.pendingFetchResolvers = [];
    window.holdNextFetch = false;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text) { window.copiedText = text; },
        async readText() { return window.clipboardText; },
      },
    });
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWebview: { label: "main" }, currentWindow: { label: "main" } },
      transformCallback: () => 0,
      async invoke(command, args = {}) {
        window.nativeCalls.push({ command, args });
        if (command === "plugin:event|listen") return 0;
        if (command === "plugin:clipboard-manager|read_text") return window.clipboardText;
        if (command === "plugin:clipboard-manager|write_text") {
          window.copiedText = args.text;
          return;
        }
        if (command === "plugin:dialog|open") return window.filePath;
        if (command === "plugin:dialog|save") {
          window.saveDialogs.push(args.options);
          return `D:/fixtures/${args.options.defaultPath.split(/[\\/]/).at(-1)}`;
        }
        if (command === "read_text_file") return window.fileContents;
        if (command === "save_text_file" || command === "save_xlsx_file" ||
            command === "save_png_file" || command === "save_diagnostics_file") {
          window.savedFiles.push({ command, args });
          return true;
        }
        if (command === "run_node_test_group") {
          return { results: args.request.probes.map(probe => ({
            kind: probe.kind,
            response: {
              success: true,
              latencyMs: 18,
              downloadMbps: 42,
              ...(probe.kind === "entry" ? {
                ipv4: ["203.0.113.8", "203.0.113.9"],
                ipv6: ["2001:db8::8"],
                ipv4Status: "detected",
                ipv6Status: "detected",
                ipStack: "dual",
                ipCount: 3,
                detectionTimeMs: 12,
              } : probe.kind === "exit" ? {
                ipv4: ["203.0.113.8"],
                ipv6: [],
                ipv4Status: "detected",
                ipv6Status: "timeout",
                ipStack: "ipv4",
                ipCount: 1,
                detectionTimeMs: 35,
                ipv6Error: "IPv6 出口查询超时",
              } : {}),
              cdnTypeDetected: probe.detectCdnType,
              ...(probe.kind === "loss" ? {
                lossRate: 10,
                lossAttempts: probe.lossAttempts ?? 10,
                lossSuccesses: 9,
              } : {}),
            },
          })) };
        }
        if (command === "cancel_node_tests") return true;
        if (command === "lookup_node_regions")
          return args.nodes.map(({ id }) => ({ id, countryCode: "US" }));
        if (command === "fetch_subscription") {
          if (window.holdNextFetch) {
            return await new Promise(resolve => window.pendingFetchResolvers.push(resolve));
          }
          return {
            content: node,
            bytes: new TextEncoder().encode(node).length,
            finalUrl: args.url,
            usedUserAgent: args.userAgent,
          };
        }
        if (command === "cancel_subscription") {
          window.pendingFetchResolvers.shift()?.({
            content: node,
            bytes: new TextEncoder().encode(node).length,
            finalUrl: "https://example.test/cancelled",
            usedUserAgent: "fixture",
          });
          return true;
        }
        throw new Error(`Unexpected native command: ${command}`);
      },
    };
  }, { node, seed });
  await page.goto(url);
  return page;
}

function nativeCalls(page, command) {
  return page.evaluate(command => window.nativeCalls
    .filter(entry => entry.command === command)
    .map(entry => entry.args), command);
}

async function convert(page, value, count = 1) {
  if (!await page.locator("#import-dialog").evaluate(dialog => dialog.open))
    await page.locator("#open-import-button").click();
  await page.locator("#subscription-urls").fill(value);
  await page.locator("#convert-button").click();
  await page.waitForFunction(({ rows, count }) =>
    document.querySelectorAll(rows).length === count &&
    !document.querySelector("#convert-button").disabled &&
    !document.querySelector("#import-dialog").open, { rows, count });
}

test("main layout uses the full workspace at narrow sizes and high DPI", async t => {
  const page = await app(t, { deviceScaleFactor: 2 });
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 2);
  assert.equal(await page.locator("#output-empty-state").isVisible(), true);
  assert.equal(await page.locator("#output-table-wrap").isVisible(), false);
  assert.equal(await page.locator("#log-panel").evaluate(details => details.open), false);
  assert.equal(await page.locator("#operation-panel").count(), 0);
  assert.equal(await page.locator("#main-toolbar #progress-bar").count(), 1);
  assert.equal(await page.locator(".app-footer #progress-bar").count(), 0);
  await page.locator("#empty-import-button").click();
  assert.equal(await page.locator("#import-dialog").evaluate(dialog => dialog.open), true);
  await page.locator("#import-dialog-close").click();
  assert.ok(await page.locator("#empty-import-button").evaluate(element => element === document.activeElement));

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 900, height: 650 },
    { width: 640, height: 480 },
    { width: 360, height: 640 },
    { width: 320, height: 240 },
  ]) {
    await page.setViewportSize(viewport);
    const dimensions = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      toolbarWidth: document.querySelector("#main-toolbar").clientWidth,
      toolbarScrollWidth: document.querySelector("#main-toolbar").scrollWidth,
      output: document.querySelector("#output-panel").getBoundingClientRect().toJSON(),
      footer: document.querySelector(".app-footer").getBoundingClientRect().toJSON(),
    }));
    assert.ok(dimensions.documentWidth <= dimensions.viewportWidth + 1, JSON.stringify({ viewport, dimensions }));
    assert.ok(dimensions.documentHeight <= dimensions.viewportHeight + 1, JSON.stringify({ viewport, dimensions }));
    assert.ok(dimensions.toolbarScrollWidth <= dimensions.toolbarWidth + 1, JSON.stringify({ viewport, dimensions }));
    assert.ok(dimensions.output.width > 0 && dimensions.output.bottom <= dimensions.footer.top + 1, JSON.stringify({ viewport, dimensions }));
    assert.ok(dimensions.footer.bottom <= dimensions.viewportHeight + 1, JSON.stringify({ viewport, dimensions }));
  }

  await page.locator("#link-test-menu-trigger").click();
  const menuBounds = await page.locator("#link-test-menu-items").evaluate(menu => {
    const rect = menu.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      placement: menu.dataset.placement,
    };
  });
  assert.ok(menuBounds.left >= 0 && menuBounds.right <= menuBounds.viewportWidth + 1, JSON.stringify(menuBounds));
  assert.ok(menuBounds.top >= 0 && menuBounds.bottom <= menuBounds.viewportHeight + 1, JSON.stringify(menuBounds));
  assert.ok(menuBounds.scrollHeight >= menuBounds.clientHeight);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 640, height: 480 });
  await convert(page, node);
  assert.equal(await page.locator("#output-empty-state").isVisible(), false);
  assert.equal(await page.locator("#output-table-wrap").isVisible(), true);
  assert.equal(await page.locator("#output-table tfoot, #output-table-foot").count(), 0);
  assert.equal(await page.locator("#output-table").getByText("节点统计").count(), 0);
  const tableBounds = await page.locator("#output-table-wrap").evaluate(element => ({
    width: element.clientWidth,
    scrollWidth: element.scrollWidth,
    height: element.clientHeight,
    scrollHeight: element.scrollHeight,
    headerTop: element.querySelector("th").getBoundingClientRect().top,
  }));
  assert.ok(tableBounds.width > 0 && tableBounds.height > 0);
  assert.ok(tableBounds.scrollWidth > tableBounds.width + 1);
  assert.equal(await page.locator("#output-table-head th").first().evaluate(cell => getComputedStyle(cell).position), "sticky");
  assert.equal(await page.locator("#node-count").textContent(), "1 个节点");

  for (const viewport of [{ width: 360, height: 640 }, { width: 320, height: 240 }]) {
    await page.setViewportSize(viewport);
    const bounds = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      tableWidth: document.querySelector("#output-table-wrap").clientWidth,
      tableScrollWidth: document.querySelector("#output-table-wrap").scrollWidth,
      footerBottom: document.querySelector(".app-footer").getBoundingClientRect().bottom,
    }));
    assert.ok(bounds.documentWidth <= bounds.viewportWidth + 1, JSON.stringify({ viewport, bounds }));
    assert.ok(bounds.documentHeight <= bounds.viewportHeight + 1, JSON.stringify({ viewport, bounds }));
    assert.ok(bounds.tableScrollWidth > bounds.tableWidth + 1);
    assert.ok(bounds.footerBottom <= bounds.viewportHeight + 1);
  }
});

test("import dialog keeps native focus behavior and handles clipboard, file, QR and conversion errors", async t => {
  const page = await app(t);
  const dialog = page.locator("#import-dialog");
  const opener = page.locator("#open-import-button");
  await opener.click();
  assert.equal(await dialog.evaluate(element => element.open), true);
  assert.ok(await page.locator("#subscription-urls").evaluate(element => element === document.activeElement));
  const centered = await dialog.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  });
  assert.ok(Math.abs(centered.left + centered.width / 2 - 590) <= 1);
  assert.ok(Math.abs(centered.top + centered.height / 2 - 390) <= 1);
  assert.ok(await dialog.locator(".adaptive-dialog-body").evaluate(body => body.scrollWidth <= body.clientWidth + 1));
  await page.keyboard.press("Escape");
  assert.equal(await dialog.evaluate(element => element.open), false);
  assert.ok(await opener.evaluate(element => element === document.activeElement));
  await opener.click();
  assert.ok(await page.locator("#subscription-urls").evaluate(element => element === document.activeElement));

  await page.evaluate(value => { window.clipboardText = value; }, node);
  await page.locator("#import-clipboard-button").click();
  await page.waitForFunction(value => document.querySelector("#subscription-urls").value === value, node);
  assert.equal((await nativeCalls(page, "plugin:clipboard-manager|read_text")).length, 1);

  await page.locator("#import-file-button").click();
  await page.waitForFunction(value => document.querySelector("#subscription-urls").value === value, node);
  assert.equal((await nativeCalls(page, "read_text_file")).at(-1).path, "D:/fixtures/import.yaml");

  await page.locator("#import-qr-button").click();
  const qr = page.locator("#qr-scanner-dialog");
  assert.equal(await qr.evaluate(element => element.open), true);
  await page.locator("#qr-scanner-cancel").click();
  assert.ok(await page.locator("#import-qr-button").evaluate(element => element === document.activeElement));

  await page.locator("#subscription-urls").fill("保留这段输入");
  const pasteResult = await page.locator("#subscription-urls").evaluate(element =>
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true })));
  assert.equal(pasteResult, true, "editing paste must not be prevented by the import shortcut");
  assert.equal((await nativeCalls(page, "plugin:clipboard-manager|read_text")).length, 1);
  assert.equal(await page.locator("#subscription-urls").inputValue(), "保留这段输入");

  await page.locator("#subscription-urls").fill("not a node");
  await page.locator("#convert-button").click();
  assert.equal(await dialog.evaluate(element => element.open), true);
  assert.equal(await page.locator("#subscription-urls").inputValue(), "not a node");
  await page.locator("#validation-message").waitFor({ state: "visible" });
  assert.ok((await page.locator("#validation-message").textContent()).trim());

  await page.locator("#subscription-urls").fill(node);
  await page.locator("#convert-button").click();
  await page.waitForFunction(({ rows }) => document.querySelectorAll(rows).length === 1 &&
    !document.querySelector("#import-dialog").open, { rows });
  assert.ok(await opener.evaluate(element => element === document.activeElement));

  await page.evaluate(value => { window.clipboardText = value; }, node);
  const quickPastePrevented = await page.evaluate(() => document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true }),
  ));
  assert.equal(quickPastePrevented, false);
  await page.waitForFunction(() => document.querySelector("#import-dialog").open &&
    document.querySelector("#subscription-urls").value.includes("trojan://"));
  await page.locator("#import-dialog-close").click();
  assert.ok(await opener.evaluate(element => element === document.activeElement));
});

test("table default widths, keyboard resizing and automatic width adjustment remain available", async t => {
  const page = await app(t, {}, { "nodesift.output-table-auto-fit-enabled.v1": "false" });
  await convert(page, node);
  const nameColumn = page.locator('col[data-column-key="name"]');
  const addressColumn = page.locator('col[data-column-key="server"]');
  assert.equal(await page.locator("#output-table-body td.is-left").first().evaluate(cell => getComputedStyle(cell).textAlign), "left");
  assert.equal(await page.locator("#output-table-body td.is-right").first().evaluate(cell => getComputedStyle(cell).textAlign), "right");
  assert.equal(await nameColumn.evaluate(column => Number.parseFloat(column.style.width)), 240);
  assert.equal(await addressColumn.evaluate(column => Number.parseFloat(column.style.width)), 150);

  const resizer = page.locator('#output-table .output-column-resizer[data-column-key="name"]');
  await resizer.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await nameColumn.evaluate(column => Number.parseFloat(column.style.width)), 248);

  const autoFit = page.locator("#main-toolbar #output-column-auto-fit-enabled");
  assert.equal(await autoFit.isChecked(), false);
  await autoFit.check();
  await page.waitForFunction(() => Number.parseFloat(
    document.querySelector('col[data-column-key="name"]').style.width,
  ) !== 248);
  assert.equal(await page.evaluate(() => localStorage.getItem("nodesift.output-table-auto-fit-enabled.v1")), "true");
  assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem("nodesift.output-table-column-widths.v2")).name < 248));
});

test("empty toolbar actions explain missing data only after selection", async t => {
  const page = await app(t);
  const toast = page.locator("#toast");
  await page.locator("#clean-nodes-button").click();
  assert.equal(await page.locator("#toast.visible").count(), 0);
  await page.locator("#clean-configured").click();
  assert.match(await toast.textContent(), /没有可清洗的节点/);
  await page.locator("#batch-rename-button").click();
  assert.match(await toast.textContent(), /没有可重命名的节点/);
  for (const [menu, item, message] of [
    ["clean-nodes-button", "#clean-menu-items [role=menuitem]:last-child", /没有可清洗的节点/],
    ["link-test-menu-trigger", "[data-node-test-kind=tcping]", /没有可测试的节点/],
    ["ip-test-menu-trigger", "[data-node-test-kind=exit]", /没有可测试的节点/],
    ["export-menu-trigger", "#copy-button", /节点 URI/],
    ["export-menu-trigger", "#save-button", /节点 URI/],
    ["export-menu-trigger", "#export-table-button", /没有可导出的节点/],
    ["export-menu-trigger", "#export-table-png-button", /没有可导出的节点/],
    ["export-menu-trigger", "#export-run-log-button", /暂无可导出的运行日志/],
    ["export-menu-trigger", "#export-lossy-log-button", /暂无可导出的有损转换日志/],
  ]) {
    await page.locator("#" + menu).click();
    await page.locator(item).click();
    assert.match(await toast.textContent(), message);
  }
});

test("toolbar menus run each probe independently and preserve every export and log action", async t => {
  const page = await app(t);
  const linkTrigger = page.locator("#link-test-menu-trigger");
  await linkTrigger.click();
  assert.equal(await linkTrigger.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator("#link-test-menu-items").isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await linkTrigger.getAttribute("aria-expanded"), "false");
  assert.ok(await linkTrigger.evaluate(element => element === document.activeElement));

  const exportTrigger = page.locator("#export-menu-trigger");
  await exportTrigger.click();
  await page.keyboard.press("Escape");
  assert.equal(await exportTrigger.getAttribute("aria-expanded"), "false");

  await page.locator("#ip-test-menu-trigger").click();
  await page.locator(".main-content").click({ position: { x: 8, y: 8 } });
  assert.equal(await page.locator("#ip-test-menu-trigger").getAttribute("aria-expanded"), "false");

  await convert(page, lossyNode);
  assert.equal(await page.locator("#log-panel").evaluate(details => details.open), false);
  assert.equal(await page.locator("#export-run-log-button").isDisabled(), false);

  await linkTrigger.focus();
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.locator('[data-node-test-kind="tcping"]').evaluate(element => element === document.activeElement));
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.locator('[data-node-test-kind="loss"]').evaluate(element => element === document.activeElement));
  await page.keyboard.press("Home");
  assert.ok(await page.locator('[data-node-test-kind="tcping"]').evaluate(element => element === document.activeElement));
  await page.keyboard.press("End");
  assert.ok(await page.locator('[data-node-test-kind="bandwidth"]').evaluate(element => element === document.activeElement));
  await page.keyboard.press("Escape");

  const kinds = ["tcping", "loss", "url204", "bandwidth", "entry", "exit"];
  for (const kind of kinds) {
    const menuId = ["tcping", "loss", "url204", "bandwidth"].includes(kind)
      ? "link-test-menu-trigger"
      : "ip-test-menu-trigger";
    const previous = (await nativeCalls(page, "run_node_test_group")).length;
    await page.locator(`#${menuId}`).click();
    const item = page.locator(`[data-node-test-kind="${kind}"]`);
    assert.equal(await item.isDisabled(), false, kind);
    await item.click();
    await page.waitForFunction(({ previous, kind }) => {
      const calls = window.nativeCalls.filter(entry => entry.command === "run_node_test_group");
      return calls.length === previous + 1 &&
        calls.at(-1).args.request.probes.length === 1 &&
        calls.at(-1).args.request.probes[0].kind === kind &&
        !document.querySelector(`[data-node-test-kind="${kind}"]`).disabled;
    }, { previous, kind });
    assert.equal(await page.locator(`#${menuId}`).getAttribute("aria-expanded"), "false");
  }
  assert.equal(await page.locator("#log-panel").evaluate(details => details.open), false, "tasks do not open the log panel");

  await page.locator("#batch-rename-button").click();
  assert.equal(await page.locator("#batch-rename-button").isDisabled(), false);
  assert.equal(await page.locator("#clean-nodes-button").isDisabled(), false);

  await page.locator("#export-menu-trigger").click();
  for (const id of ["copy-button", "save-button", "export-table-button", "export-table-png-button", "export-run-log-button", "export-lossy-log-button"])
    assert.equal(await page.locator(`#${id}`).isDisabled(), false, id);
  await page.locator("#copy-button").click();
  await page.waitForFunction(() => typeof window.copiedText === "string" && window.copiedText.includes("vless://"));

  await page.locator("#export-menu-trigger").click();
  await page.locator("#save-button").click();
  await page.waitForFunction(() => window.savedFiles.some(file => file.command === "save_text_file" && file.args.content.includes("vless://")));
  assert.match(
    await page.evaluate(() => window.saveDialogs.find(dialog =>
      dialog.filters?.[0]?.extensions?.includes("txt"))?.defaultPath ?? ""),
    /^NodeSift-/,
  );

  await page.locator("#export-menu-trigger").click();
  await page.locator("#export-table-button").click();
  await page.waitForFunction(() => window.savedFiles.some(file => file.command === "save_xlsx_file"));

  await page.locator("#export-menu-trigger").click();
  await page.locator("#export-table-png-button").click();
  await page.waitForFunction(() => window.savedFiles.some(file => file.command === "save_png_file"));

  await page.locator("#export-menu-trigger").click();
  await page.locator("#export-run-log-button").click();
  await page.waitForFunction(() => window.savedFiles.some(file => file.command === "save_text_file" && file.args.content.includes("开始处理")));

  await page.locator("#export-menu-trigger").click();
  await page.locator("#export-lossy-log-button").click();
  await page.waitForFunction(() => window.savedFiles.some(file => file.command === "save_diagnostics_file"));

  await page.locator("#log-summary").click();
  const logPanel = page.locator("#log-panel");
  assert.equal(await logPanel.evaluate(details => details.open), true);
  assert.ok(await page.locator("#log-list .log-line").count() > 0);
  await page.locator("#clear-log-button").click();
  assert.equal(await page.locator("#log-list .log-line").count(), 0);
  await exportTrigger.click();
  await page.locator("#export-run-log-button").click();
  assert.equal(await page.locator("#toast").textContent(), "暂无可导出的运行日志");
  await page.locator("#log-summary").click();
  assert.equal(await logPanel.evaluate(details => details.open), false);

  await page.getByRole("button", { name: "清洗", exact: true }).click();
  assert.equal(await page.locator("#clean-menu-items [role=menuitem]").count(), 8);
  await page.getByRole("menuitem", { name: "批量清洗" }).click();
  assert.ok(await page.locator("#toast").evaluate(element => element.classList.contains("visible")));

  await page.locator("#settings-button").click();
  assert.equal(await page.locator("#app-settings-dialog").evaluate(dialog => dialog.open), true);
  await page.locator("#settings-dialog-close").click();
});

test("remote conversion can be cancelled without closing or clearing the import dialog", async t => {
  const page = await app(t);
  await page.evaluate(() => { window.holdNextFetch = true; });
  await page.locator("#open-import-button").click();
  await page.locator("#subscription-urls").fill("https://example.test/slow");
  await page.locator("#convert-button").click();
  await page.waitForFunction(() => window.nativeCalls.some(entry => entry.command === "fetch_subscription"));
  assert.equal(await page.locator("#convert-button .button-label").textContent(), "取消处理");
  await page.locator("#convert-button").click();
  await page.waitForFunction(() => document.querySelector("#processing-status").textContent === "已取消" &&
    window.nativeCalls.some(entry => entry.command === "cancel_subscription"));
  assert.equal(await page.locator("#import-dialog").evaluate(dialog => dialog.open), true);
  assert.equal(await page.locator("#subscription-urls").inputValue(), "https://example.test/slow");
});

test("large node lists stay virtualized and scroll inside the table with a fixed header", async t => {
  const page = await app(t);
  await page.evaluate(() => {
    new MutationObserver(records => {
      for (const record of records) for (const added of record.addedNodes) {
        if (added.classList?.contains("output-table-autofit-staging"))
          window.measuredRows = added.querySelectorAll("tbody tr").length;
      }
    }).observe(document.body, { childList: true });
  });
  const entries = Array.from({ length: 350 }, (_, index) =>
    `trojan://fixture@node${index}.example.test:443#Node${index + 1}`);
  entries[127] += "LongName".repeat(12);
  await page.locator("#open-import-button").click();
  await page.locator("#subscription-urls").fill(entries.join("\n"));
  await page.locator("#convert-button").click();
  await page.waitForFunction(() => document.querySelector("#node-count").textContent === "350 个节点" &&
    !document.querySelector("#import-dialog").open &&
    document.querySelectorAll("#output-table-body tr[data-node-id]").length > 0);

  const wrapper = page.locator("#output-table-wrap");
  await page.waitForFunction(() => window.measuredRows > 0);
  assert.ok(await page.evaluate(() => window.measuredRows < 50));
  assert.ok(await page.locator('col[data-column-key="name"]').evaluate(col => parseFloat(col.style.width) > 300));
  const renderedRows = await page.locator("#output-table-body tr[data-node-id]").count();
  assert.ok(renderedRows < entries.length, `only visible rows should be rendered, received ${renderedRows}`);
  assert.ok(await wrapper.evaluate(element => element.scrollHeight > element.clientHeight));
  const header = page.locator("#output-table-head th").first();
  const headerTop = await header.evaluate(element => element.getBoundingClientRect().top);
  const retained = await page.locator(rows).nth(15).elementHandle();
  await wrapper.evaluate(element => { element.scrollTop = 12 * 36; });
  await page.waitForFunction(() => Number(document.querySelector("#output-table-body tr[data-node-id] td").textContent) > 1);
  assert.ok(await retained.evaluate(row => row.isConnected));
  await wrapper.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForFunction(() => document.querySelector("#output-table-body tr:last-child td")?.textContent === "350");
  const lastPageFirstIndex = Number(await page.locator("#output-table-body tr[data-node-id]").first().locator("td").first().textContent());
  assert.ok(lastPageFirstIndex > 1);
  assert.equal(await header.evaluate(element => getComputedStyle(element).position), "sticky");
  assert.equal(await header.evaluate(element => element.getBoundingClientRect().top), headerTop);
  await wrapper.evaluate(element => { element.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector("#output-table-body tr:first-child td")?.textContent === "1");
  assert.deepEqual(await page.locator(rows).evaluateAll(list => list.map(row => Number(row.cells[0].textContent))),
    Array.from({ length: renderedRows }, (_, index) => index + 1));
});

test("test bursts only refresh changed rows and leave the final progress visible", async t => {
  const page = await app(t);
  await convert(page, Array.from({ length: 24 }, (_, i) =>
    `trojan://fixture@node${i}.example.test:443#Node${i}`).join("\n"), 24);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.releaseTests = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "run_node_test_group")
        await new Promise(resolve => window.releaseTests.push(resolve));
      return invoke(command, args);
    };
    window.progressWrites = 0;
    new MutationObserver(records => { window.progressWrites += records.length; })
      .observe(document.querySelector("#progress-copy"), { childList: true });
  });
  await page.click("#link-test-menu-trigger");
  await page.click("[data-node-test-kind=tcping]");
  const cells = page.locator('#output-table-body td[data-column-key="rtt"]');
  await page.waitForFunction(() => window.releaseTests.length === 24 &&
    document.querySelectorAll('#output-table-body td[data-column-key="rtt"].is-running').length === 24);
  const pending = await page.locator(rows).last().elementHandle();
  await page.evaluate(() => window.releaseTests.splice(0, 12).forEach(resolve => resolve()));
  await page.waitForFunction(() => document.querySelector("#progress-copy").textContent.includes("12 / 24") &&
    document.querySelectorAll('#output-table-body td[data-column-key="rtt"].is-done').length === 12);
  assert.ok(await pending.evaluate(row => row.isConnected));
  await page.evaluate(() => window.releaseTests.forEach(resolve => resolve()));
  await page.waitForFunction(() => document.querySelectorAll('#output-table-body td[data-column-key="rtt"].is-done').length === 24);
  assert.match(await page.locator("#progress-copy").textContent(), /完成.*24 \/ 24.*100%/);
  assert.ok(await page.evaluate(() => window.progressWrites <= 3));
  assert.equal(await cells.last().textContent(), "18ms");
});
