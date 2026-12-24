import type { RegionSummary } from "../../location/api.ts";
import type { NodeTestKind, NodeTestResponse } from "../../testing/api.ts";
import { buildRenameName } from "../domain/engine.ts";
import type { RenameNode, RenameSettings } from "../domain/model.ts";

const previewNode: RenameNode = {
  id: "rename-preview",
  protocol: "vless",
};

const previewRegions: Record<"entry" | "exit", RegionSummary> = {
  entry: { state: "detected", names: ["中国香港"], codes: ["HK"] },
  exit: { state: "detected", names: ["美国"], codes: ["US"] },
};

const previewResults: Partial<Record<NodeTestKind, NodeTestResponse>> = {
  entry: {
    success: true,
    ipv4: ["104.16.0.1"],
    ipv4Status: "detected",
    ipv6Status: "empty",
    ipStack: "ipv4",
    ipCount: 1,
    detectionTimeMs: 18,
    cdnTypeDetected: true,
    cdnProvider: "Cloudflare",
  },
  exit: {
    success: true,
    ipv4: ["203.0.113.10"],
    ipv4Status: "detected",
    ipv6Status: "timeout",
    ipStack: "ipv4",
    ipCount: 1,
    detectionTimeMs: 42,
    cdnTypeDetected: true,
    cdnProvider: "Cloudflare",
  },
};

export function buildRenamePreview(settings: RenameSettings): string {
  return buildRenameName(
    previewNode,
    settings,
    { getResult: (_id, kind) => {
      const result = previewResults[kind];
      return result ? { state: "done", result } : undefined;
    } },
    { getNodeRegionSummary: (_id, side) => previewRegions[side] },
    1,
  );
}
