import { diagnostic, type ConversionStatus, type Diagnostic } from "../../../../shared/model/diagnostic.ts";
import { nodeToMap, type ProxyNode } from "../../../../shared/model/proxy-node.ts";
import { validateProxyNode } from "../validation.ts";
import { collectCompatibility, type FieldCompatibilityRecord } from "./compatibility.ts";
import { encodeNodeWithReport } from "./protocol-encoder.ts";
import { exportSubmorph } from "../submorph.ts";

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

function encodedPaths(values: Record<string,unknown>, prefix = ""): string[] {
  return Object.entries(values).flatMap(([key,value]) => {
    const path = prefix + key;
    if (path === "udp") return [];
    return value && typeof value === "object" && !Array.isArray(value)
      ? encodedPaths(value as Record<string,unknown>, path + ".") : [path];
  });
}

export function encodeProxyNode(node: ProxyNode): EncodedProxyNode {
  const raw = node.raw as Record<string, unknown> | null;
  if (node.submorph?.chain || node.extensions.detour || node.extensions["dialer-proxy"] ||
      node.settings["dialer-proxy"] || node.settings.detour || raw?.["dialer-proxy"] || raw?.detour || raw?.proxySettings ||
      (raw?.streamSettings as {sockopt?: {dialerProxy?: string}})?.sockopt?.dialerProxy) {
    return { node, uri: null, status: "unsupported", fieldCompatibility: [], diagnostics: [
      diagnostic(nodeContext(node, "encode"), "proxy_chain", "warning", "A chained proxy cannot be shared independently.", raw?.["dialer-proxy"] ? "dialer-proxy" : "detour"),
    ] };
  }
  const diagnostics = validateProxyNode(node);
  if (diagnostics.some(item => item.severity === "error")) {
    return { node, uri: null, status: "invalid", diagnostics, fieldCompatibility: [] };
  }

  let uri: string | null = null;
  let encodedFields: string[] = [];
  try {
    const core = exportSubmorph(node);
    if (core) {
      uri = core;
      encodedFields = encodedPaths(node.settings).filter(field => node.protocol !== "hysteria2" || field !== "alpn");
    } else {
      diagnostics.push(diagnostic(nodeContext(node, "encode"), "desktop_compatibility", "info",
        "A desktop-specific format or extension requires the compatibility codec."));
      const encoded = encodeNodeWithReport(nodeToMap(node), node.protocol);
      uri = encoded.uri;
      encodedFields = encoded.encodedFields;
    }
  } catch (error) {
    diagnostics.push(diagnostic(
      nodeContext(node, "encode"),
      "encode_exception",
      "error",
      error instanceof Error ? error.message : String(error),
    ));
  }

  const fieldCompatibility = collectCompatibility(node, encodedFields);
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
      compatibility: field.status,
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
