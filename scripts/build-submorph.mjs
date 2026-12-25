import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";


const cwd = fileURLToPath(new URL("../submorph/", import.meta.url));
function run(tool, args) { execFileSync(tool, args, { cwd, stdio: "inherit" }); }
run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown", "--target-dir", "target"]);
run("wasm-bindgen", ["--target", "web", "--omit-default-module-path", "--out-dir", "pkg",
  "--out-name", "submorph", "target/wasm32-unknown-unknown/release/nodesift_submorph.wasm"]);
