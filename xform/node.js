import { readFileSync } from "node:fs";
export default readFileSync(new URL("./pkg/xform_bg.wasm", import.meta.url));
