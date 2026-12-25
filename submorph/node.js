import { readFileSync } from "node:fs";
export default () => readFileSync(new URL("./pkg/submorph_bg.wasm", import.meta.url));
