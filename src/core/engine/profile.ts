import { selectProfileTarget, type TargetField } from "../../shared/model/target-semantics.ts";
import type { Diagnostic } from "../../shared/model/diagnostic.ts";
import type { ProxyNode } from "../../shared/model/proxy-node.ts";
import { validateProxyNode } from "../../shared/model/proxy-validation.ts";
import { buildMihomoTestProfile } from "./mihomo.ts";

import type { NodeProxyTestProfile } from "../../shared/model/native-contracts.ts";

export interface ProfileResult {
  profile?: NodeProxyTestProfile;
  error?: string;
  diagnostics: Diagnostic[];
  fieldCompatibility: TargetField[];
  generator?: "submorph" | "desktop";
}

export function buildNodeProxyTestProfile(node: ProxyNode): ProfileResult {
  const { target, fields } = selectProfileTarget(node);
  const diagnostics: Diagnostic[] = [];
  const result: ProfileResult = { diagnostics, fieldCompatibility: fields };
  const origin = node.sources[0];
  const context = { nodeId: node.id, sourceId: origin?.sourceId ?? "unknown", target, stage: target + ".profile" } as const;
  for (const item of validateProxyNode(node)) {
    if (item.severity !== "error") continue;
    diagnostics.push({ ...item, ...context, target, category: "invalid", origin: "nodesift" });
  }
  for (const f of fields) {
    if (f.category !== "invalid" && f.category !== "semantic_loss") continue;
    diagnostics.push({ ...context, code: f.category === "invalid" ? "node_invalid" : "core_unsupported", severity: "error", message: f.reason,
      field: f.field, category: f.category, compatibility: f.status, origin: "nodesift" });
  }
  if (diagnostics.length) return { ...result, error: diagnostics[0].message };
  const built = buildMihomoTestProfile(node);
  const profile = built.profile;
  if (!profile) {
    const message = built.error ?? "Cannot construct the Mihomo proxy.";
    diagnostics.push({ ...context, code: "core_unsupported", category: "unsupported", origin: "nodesift", severity: "error", message });
    return { ...result, error: message };
  }
  // Opaque provider keys are kept in the native Mihomo mapping and reported
  // here. A newer core may consume them, but NodeSift does not claim to have
  // verified their semantics.
  if (node.submorph?.proxy) {
    for (const field of node.submorph.opaque) {
      if (fields.some(f => f.field === field || f.field.startsWith(field + "."))) continue;
      const reason = "Provider option was passed to Mihomo without NodeSift semantic verification.";
      fields.push({ target, field, reason, status: "unknown", category: "unsupported" });
      diagnostics.push({ ...context, field, code: "core_unmapped", origin: "nodesift",
        category: "unsupported", severity: "warning", message: reason });
    }
  }
  const generator = node.submorph?.proxy ? "submorph" : "desktop";
  return { ...result, profile, generator };
}
