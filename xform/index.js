import { initSync } from "./pkg/xform.js";
import bytes from "#xform-bytes";

// A separate instance belongs to each worker. No fetch or Tauri IPC.
initSync({ module: bytes });
export { parse_fragment, share_node, subscriptions } from "./pkg/xform.js";
