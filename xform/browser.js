import url from "./pkg/xform_bg.wasm?url&inline";

const binary = atob(url.slice(url.indexOf(",") + 1));
const bytes = new Uint8Array(binary.length);
for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
export default bytes;
