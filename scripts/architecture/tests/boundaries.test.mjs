import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectArchitecture } from "../check.mjs";

function fixture(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "NodeSift-architecture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "es2022", module: "esnext", moduleResolution: "bundler",
      allowImportingTsExtensions: true, strict: true, noEmit: true,
      paths: { "#catalog/*": ["./src/modules/catalog/domain/*"] },
    },
    include: ["src"],
  }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, "src", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return inspectArchitecture(root);
}

test("allows module APIs, app composition, pure domain and a worker URL", t => {
  const graph = fixture(t, {
    "app/main.ts": 'import "../modules/catalog/composition.ts"; new Worker(new URL("../workers/catalog.ts", import.meta.url));',
    "modules/catalog/composition.ts": 'import "./data/source.ts";',
    "modules/catalog/api.ts": 'export { sample, type Item } from "./domain/item.ts";',
    "modules/catalog/domain/item.ts": 'export type Item = { id: string }; export const sample: Item = { id: "a" };',
    "modules/catalog/data/source.ts": 'import "../../../core/storage/read.ts";',
    "workers/catalog.ts": 'import { sample } from "../modules/catalog/api.ts"; console.log(sample.id);',
    "core/storage/read.ts": 'export const read = (key: string) => localStorage.getItem(key);',
  });
  assert.deepEqual(graph.violations, []);
  assert.ok(graph.files.edges.some(edge => edge.kind === "worker"));
  assert.ok(graph.modules.edges.some(edge => edge.from === "workers" && edge.to === "modules/catalog"));
});

test("rejects private imports, platform access, IPC bypass and unresolvable paths", t => {
  const { violations } = fixture(t, {
    "app/main.ts": 'import("../modules/catalog/domain/item.ts");',
    "main.ts": 'export {}',
    "styles.css": "",
    "core/pipeline.ts": 'export {}',
    "core/network/client.ts": 'import "../../modules/catalog/api.ts";',
    "core/storage/read.ts": 'export const read = (key: string) => localStorage.getItem(key);',
    "core/ipc/other.ts": 'export { invoke as run } from "@tauri-apps/api/core";',
    "shared/model/value.ts": 'type Item = import("../../modules/catalog/api.ts").Item;',
    "modules/catalog/api.ts": 'export type { Item } from "./domain/item.ts"; export { render } from "./ui/render.ts";',
    "modules/catalog/domain/item.ts": 'import "./absent.ts"; export type Item = { id: string }; export const title = document.title;',
    "modules/catalog/domain/io.ts": 'import "../data/source.ts";',
    "modules/catalog/ui/render.ts": 'import "../../../core/storage/read.ts"; window["fetch"]("/"); export const render = () => "";',
    "modules/catalog/data/source.ts": 'import "../ui/render.ts";',
    "modules/library/domain/use.ts": 'import { title } from "#catalog/item.ts"; export { title };',
    "modules/library/ui/panel.ts": 'const path = "./dynamic"; import(path); window.__TAURI_INTERNALS__.invoke("test");',
  });
  for (const [rule, source] of [
    ["module-api", "app/main.ts"],
    ["module-api", "modules/library/domain/use.ts"],
    ["module-api", "modules/catalog/api.ts"],
    ["legacy-path", "main.ts"],
    ["legacy-path", "src/styles.css"],
    ["legacy-path", "core/pipeline.ts"],
    ["layer-direction", "core/network/client.ts"],
    ["layer-direction", "shared/model/value.ts"],
    ["ipc-entry", "core/ipc/other.ts"],
    ["ipc-entry", "modules/library/ui/panel.ts"],
    ["domain-purity", "modules/catalog/domain/item.ts"],
    ["domain-purity", "modules/catalog/domain/io.ts"],
    ["ui-infrastructure", "modules/catalog/ui/render.ts"],
    ["data-direction", "modules/catalog/data/source.ts"],
    ["dynamic-dependency", "modules/library/ui/panel.ts"],
    ["unresolved-internal", "modules/catalog/domain/item.ts"],
  ]) {
    assert.ok(violations.some(item => item.rule === rule && item.from === source), `${rule} in ${source}`);
  }
  assert.ok(violations.some(item => item.rule === "ui-infrastructure" && item.to === "fetch"));
});

test("finds a file cycle and a module cycle with independent entry files", t => {
  const { violations } = fixture(t, {
    "modules/alpha/api.ts": "export const a = 1;",
    "modules/alpha/domain/use.ts": 'import "../../beta/api.ts"; import "./local.ts";',
    "modules/alpha/domain/local.ts": 'export type Local = typeof import("./use.ts");',
    "modules/beta/api.ts": "export const b = 1;",
    "modules/beta/domain/use.ts": 'import("../../alpha/api.ts");',
  });
  assert.ok(violations.some(item => item.rule === "file-cycle" && item.reason.includes("local.ts")));
  assert.ok(violations.some(item => item.rule === "module-cycle" && item.reason.includes("modules/beta")));
});

test("checks private and platform types reachable through a public signature", t => {
  const { violations } = fixture(t, {
    "modules/sample/api.ts": 'export { leak, typed, browser, good, type PublicValue } from "./application/do.ts";',
    "modules/sample/application/do.ts": `
      interface PrivateValue { id: string }
      export interface PublicValue { readonly id: string }
      export const good = (value: PublicValue) => value;
      export const leak = (sample: PrivateValue) => ({ values: [sample] });
      export const typed = (sample: unknown) => ({ sample: sample as PrivateValue });
      export const browser = (): HTMLDivElement => document.createElement("div");
    `,
  });
  assert.ok(violations.some(item => item.rule === "public-api-type" && item.to.includes("#PrivateValue") && item.reason.startsWith("leak ")));
  assert.ok(violations.some(item => item.rule === "public-api-type" && item.to.includes("#PrivateValue") && item.reason.startsWith("typed ")));
  assert.ok(violations.some(item => item.rule === "public-api-type" && item.to === "HTMLDivElement"));
  assert.ok(!violations.some(item => item.reason.startsWith("good ")));
});
