import { chained, targetSemantics, type TargetField } from "../../../../shared/model/target-semantics.ts";
import { diagnostic, type ConversionStatus, type Diagnostic } from "../../../../shared/model/diagnostic.ts";
import { nodeToMap, type ProxyNode } from "../../../../shared/model/proxy-node.ts";
import { validateProxyNode } from "../validation.ts";
import { collectCompatibility, type FieldCompatibilityRecord } from "./compatibility.ts";
import { encodeNodeWithReport } from "./protocol-encoder.ts";
import { exportSubmorph } from "../submorph-export.ts";

export interface EncodedProxyNode {
  node: ProxyNode;
  uri: string | null;
  status: ConversionStatus;
  diagnostics: Diagnostic[];
  fieldCompatibility: FieldCompatibilityRecord[];
}

function nodeContext(node: ProxyNode, stage: string) {
  const origin = node.sources[0];
  return {
    sourceId: origin?.sourceId ?? "unknown",
    ...(origin?.location ? { location: origin.location } : {}),
    nodeId: node.id,
    stage,
  };
}

export function encodeProxyNode(node: ProxyNode): EncodedProxyNode {
  const raw = node.raw as Record<string, unknown> | null;
  if (chained(node)) {
    return { node, uri: null, status: "unsupported", fieldCompatibility: [], diagnostics: [
      { ...diagnostic(nodeContext(node, "encode"), "proxy_chain", "warning", "A chained proxy cannot be shared independently.",
        raw?.["dialer-proxy"] ? "dialer-proxy" : "detour"), target: "uri", category: "unsupported", origin: "nodesift" },
    ] };
  }
  const semantics = targetSemantics(node, "uri");
  const diagnostics: Diagnostic[] = validateProxyNode(node).map(d => ({ ...d, target: "uri", category: "invalid", origin: "nodesift" }));
  for (const field of semantics) {
    if (field.category !== "invalid" && !(field.field === "xudp" && field.category === "semantic_loss")) continue;
    diagnostics.push({
      ...diagnostic(nodeContext(node, "validate"), "invalid_parameter", "error", field.reason, field.field),
      target: "uri", category: field.category, compatibility: field.status, origin: "nodesift",
    });
  }
  if (diagnostics.some(item => item.severity === "error")) {
    const status = diagnostics.some(d => d.category === "invalid") ? "invalid" : "unsupported";
    return { node, uri: null, status, diagnostics, fieldCompatibility: semantics };
  }

  let uri: string | null = null;
  let encodedFields: string[] = [];
  let skipDesktopCompatibility = false;
  try {
    const native = exportSubmorph(node);
    // Audit real encoder reads. Presence in a projection does not prove
    // that the share format actually represented a setting.
    const desktop = encodeNodeWithReport(nodeToMap(node), node.protocol);
    encodedFields = desktop.encodedFields;
    uri = native ?? desktop.uri;
    // Submorph is authoritative for protocols that the desktop compatibility
    // codec intentionally does not reimplement (SSR, Hysteria 1, Snell, ...).
    skipDesktopCompatibility = Boolean(native) && !desktop.supported;
    for (const issue of node.submorph?.uriIssues ?? []) {
      const rules = semantics.filter(f => issue.field?.split(", ").includes(f.field.split(".")[0]));
      const category = rules.length && rules.every(f => f.category === rules[0].category) ? rules[0].category : "unsupported";
      diagnostics.push({ ...diagnostic(nodeContext(node, "submorph.uri"), "native_projection", "info",
        "Submorph URI renderer reported " + issue.kind + ". Checked against desktop semantics.", issue.field ?? undefined),
        target: "uri", origin: "submorph", category });
    }
    if (!native) {
      diagnostics.push({ ...diagnostic(nodeContext(node, "encode"), "desktop_compatibility", "info",
        "A desktop-specific format or extension requires the compatibility codec."), target: "uri", origin: "nodesift" });
    }
  } catch (error) {
    diagnostics.push(diagnostic(
      nodeContext(node, "encode"),
      "encode_exception",
      "error",
      error instanceof Error ? error.message : String(error),
    ));
  }

  const report = new Map<string, TargetField>();
  if (!skipDesktopCompatibility) {
    for (const f of collectCompatibility(node, encodedFields)) {
      const category = f.status === "unknown" ? "unsupported"
        : f.status === "not_representable" || f.status === "conflict" ? "semantic_loss"
        : f.status === "default_omitted" ? "default"
        : f.status === "not_applicable" ? "disabled" : "represented";
      report.set(f.field, { ...f, target: "uri", reason: f.reason ?? "", category });
    }
  }
  for (const f of semantics) {
    if (report.get(f.field)?.status !== "conflict") report.set(f.field, f);
  }
  const fieldCompatibility = [...report.values()];
  for (const field of fieldCompatibility) {
    if (field.status !== "not_representable" && field.status !== "unknown" && field.status !== "conflict") continue;
    diagnostics.push({
      ...diagnostic(
        nodeContext(node, "encode"),
        "field_not_encoded",
        "warning",
        field.status === "not_representable"
          ? `Field "${field.field}" is not representable in this protocol URI: ${field.reason}`
          : field.status === "conflict"
            ? `Field "${field.field}" conflicts with another source value: ${field.reason}`
            : `Field "${field.field}" was not consumed by the URI encoder: ${field.reason}`,
        field.field,
      ),
      compatibility: field.status, category: field.category, target: "uri",
      origin: "nodesift",
    });
  }

  if (!uri) {
    diagnostics.push(diagnostic(
      nodeContext(node, "encode"),
      "unsupported_encoding",
      "warning",
      `No URI encoder is available for protocol ${node.protocol}.`,
    ));
    if (diagnostics.some(item => item.severity === "error")) {
      return { node, uri: null, status: "invalid", diagnostics, fieldCompatibility };
    }
    return { node, uri: null, status: "unsupported", diagnostics, fieldCompatibility };
  }
  const lossy = fieldCompatibility.some(field => field.status === "not_representable" || field.status === "unknown" || field.status === "conflict");
  return { node, uri, status: lossy ? "lossy" : "complete", diagnostics, fieldCompatibility };
}
