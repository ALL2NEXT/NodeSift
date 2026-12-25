import { initSync, parse_fragment as parse } from "./pkg/submorph.js";
import loadBytes from "#submorph-bytes";

let initialized = false;

// The main window uses cached share links for synchronous rename.
export function parse_fragment(...args) {
  if (typeof window !== "undefined") throw new Error("Conversion requires a worker");
  if (!initialized) {
    initSync({ module: loadBytes() });
    initialized = true;
  }
  return parse(...args);
}
