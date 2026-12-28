import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";
import { invokeNative, NativeCommandError } from "../src/core/ipc/transport.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const wire = JSON.parse(read("./fixtures/native-contract.json"));

function members(interfaceName) {
  const source = ts.createSourceFile("native-contracts.ts", read("../src/shared/model/native-contracts.ts"),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = source.statements.find(statement => ts.isInterfaceDeclaration(statement) &&
    statement.name.text === interfaceName);
  assert.ok(declaration, interfaceName);
  return declaration.members.map(member => member.name.getText());
}

test("registered Rust commands match the TypeScript command map", () => {
  const register = /generate_handler!\[([^\]]+)\]/.exec(read("../src-tauri/src/app/mod.rs"));
  assert.ok(register);
  const native = register[1].split(",").filter(path => path.trim()).map(path => path.trim().split("::").at(-1));
  assert.deepEqual(members("NativeCommands").sort(), native.sort());
});

test("native fixtures cover every member named by the typed boundary", () => {
  for (const [name, value] of [
    ["NodeTestRequest", wire.nodeTestRequest],
    ["NodeTestResponse", wire.nodeTestResponse],
    ["NodeTestGroupRequest", wire.nodeTestGroupRequest],
    ["NodeTestGroupResponse", wire.nodeTestGroupResponse],
    ["NodeTestGroupProbeResult", wire.nodeTestGroupResponse.results[0]],
    ["FetchedSubscription", wire.subscription],
    ["RegionLookupResult", wire.regions[0]],
  ]) {
    assert.deepEqual(members(name).sort(), Object.keys(value).sort(), name);
  }
  const fixturePath = fileURLToPath(new URL("./fixtures/inline-native-contract.ts", import.meta.url));
  const source = [
    'import type { NodeTestRequest, NodeTestResponse, NodeTestGroupRequest, NodeTestGroupResponse, FetchedSubscription, RegionLookupResult } from "../../src/shared/model/native-contracts.ts";',
    `export const request = ${JSON.stringify(wire.nodeTestRequest)} satisfies NodeTestRequest;`,
    `export const result = ${JSON.stringify(wire.nodeTestResponse)} satisfies NodeTestResponse;`,
    `export const groupRequest = ${JSON.stringify(wire.nodeTestGroupRequest)} satisfies NodeTestGroupRequest;`,
    `export const groupResult = ${JSON.stringify(wire.nodeTestGroupResponse)} satisfies NodeTestGroupResponse;`,
    `export const subscription = ${JSON.stringify(wire.subscription)} satisfies FetchedSubscription;`,
    `export const regions = ${JSON.stringify(wire.regions)} satisfies RegionLookupResult[];`,
  ].join("\n");
  const options = {
    strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, types: [],
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, target, ...args) => ts.sys.resolvePath(name) === ts.sys.resolvePath(fixturePath)
    ? ts.createSourceFile(name, source, target, true)
    : getSourceFile(name, target, ...args);
  const program = ts.createProgram([fixturePath], options, host);
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(item => ts.flattenDiagnosticMessageText(item.messageText, "\n")), []);
});

test("typed IPC preserves request and response shapes and normalizes rejection variants", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const calls = [];
  const failures = new Map([
    ["fetch_subscription", wire.error],
    ["save_text_file", "write rejected"],
  ]);
  const internal = {
    invoke(command, args) {
      calls.push({ command, args });
      if (failures.has(command)) return Promise.reject(failures.get(command));
      if (command === "run_node_test_group") return Promise.resolve(wire.nodeTestGroupResponse);
      if (command === "cancel_node_tests") return Promise.resolve(true);
      return Promise.resolve(wire.nodeTestResponse);
    },
  };
  Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: internal }, configurable: true });
  t.after(() => original ? Object.defineProperty(globalThis, "window", original) : delete globalThis.window);
  assert.deepEqual(await invokeNative("run_node_test", { request: wire.nodeTestRequest }), wire.nodeTestResponse);
  assert.deepEqual(calls[0], { command: "run_node_test", args: { request: wire.nodeTestRequest } });
  assert.deepEqual(await invokeNative("run_node_test_group", { request: wire.nodeTestGroupRequest }), wire.nodeTestGroupResponse);
  assert.deepEqual(calls[1], { command: "run_node_test_group", args: { request: wire.nodeTestGroupRequest } });
  assert.equal(await invokeNative("cancel_node_tests", { requestId: "test-1:row" }), true);
  assert.deepEqual(calls[2], { command: "cancel_node_tests", args: { requestId: "test-1:row" } });
  await assert.rejects(invokeNative("fetch_subscription", { url: wire.subscription.finalUrl }), error =>
    error instanceof NativeCommandError && error.code === wire.error.code &&
    error.message === wire.error.message && error.status === 403);
  await assert.rejects(invokeNative("save_text_file", { path: "fake", content: "" }), error =>
    error instanceof NativeCommandError && error.code === "unknown_error" &&
    error.message === "write rejected" && error.status === null);
});
