import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";

const cwd = fileURLToPath(new URL("../xform/", import.meta.url));
function run(tool, args) { execFileSync(tool, args, { cwd, stdio: "inherit" }); }
run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown", "--target-dir", "target"]);
run("wasm-bindgen", ["--target", "web", "--omit-default-module-path", "--out-dir", "pkg",
  "--out-name", "xform", "target/wasm32-unknown-unknown/release/all2uri_xform.wasm"]);
const commit = execFileSync("git", ["-C", "../..", "rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
writeFileSync(new URL("../xform/pkg/revision.txt", import.meta.url), commit + "\n");
