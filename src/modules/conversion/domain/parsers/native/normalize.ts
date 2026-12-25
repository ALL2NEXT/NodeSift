import { diagnostic } from "../../../../../shared/model/diagnostic.ts";
import type { Diagnostic } from "../../../../../shared/model/diagnostic.ts";
import { createProxyNode, type NodeMap, type NodeSource, type ProxyNode } from "../../../../../shared/model/proxy-node.ts";

import { childLocation as childPath } from "../types.ts";
import { vmessPayloadSettings } from "../vmess-payload.ts";
import { context, makeNode, mapTransport, move, scalar, type RecordValue } from "./common.ts";
import { normalizeSingBox } from "./sing-box.ts";
import { normalizeXray } from "./xray.ts";

interface NativeCandidate {
  value: RecordValue;
  location: string;
}

interface NativeParseResult {
  nodes: ProxyNode[];
  diagnostics: Diagnostic[];
  truncated: boolean;
}

const MAX_NATIVE_CANDIDATES = 100_000;

function isCandidate(value: RecordValue): boolean {
  if ("protocol" in value) return true;
  const type = scalar(value.type).toLowerCase();
  if (type === "wireguard" && Array.isArray(value.peers)) return true;
  if ("type" in value && ("server" in value || "server_port" in value || "port" in value)) return true;
  return "add" in value && "id" in value;
}

function collectCandidates(value: unknown, source: NodeSource, maxCandidates: number): { candidates: NativeCandidate[]; truncated: boolean } {
  const candidates: NativeCandidate[] = [];
  const seen = new WeakSet<object>();
  let truncated = false;
  const visit = (item: unknown, location: string, depth: number) => {
    if (depth > 64 || item === null || typeof item !== "object" || candidates.length >= maxCandidates) {
      if (candidates.length >= maxCandidates) truncated = true;
      return;
    }
    if (seen.has(item)) return;
    seen.add(item);
    if (Array.isArray(item)) {
      for (const [index, child] of item.entries()) {
        if (candidates.length >= maxCandidates) { truncated = true; break; }
        visit(child, childPath({ ...source, location }, `[${index}]`), depth + 1);
      }
      return;
    }
    const record = item as RecordValue;
    for (const key of ["outbounds", "endpoints", "proxies"]) {
      if (Array.isArray(record[key])) {
        for (const [index, child] of (record[key] as unknown[]).entries()) {
          if (candidates.length >= maxCandidates) { truncated = true; break; }
          visit(child, childPath({ ...source, location }, `${key}[${index}]`), depth + 1);
        }
        return;
      }
    }
    if (isCandidate(record)) {
      candidates.push({ value: record, location });
    }
  };
  visit(value, source.location ?? "", 0);
  return { candidates, truncated };
}

export function normalizeNativeValue(value: unknown, source: NodeSource, maxNodes = Number.POSITIVE_INFINITY): NativeParseResult {
  // 候选数和输出节点数分别限流，跳过不支持项时仍继续扫描后续有效节点。
  const diagnostics: Diagnostic[] = [];
  const nodeLimit = Number.isFinite(maxNodes) ? Math.max(0, maxNodes) : Number.POSITIVE_INFINITY;
  const { candidates, truncated: candidateCollectionTruncated } = collectCandidates(value, source, MAX_NATIVE_CANDIDATES);
  const nodes: ProxyNode[] = [];
  let nodeLimitReached = false;

  for (const [index, candidate] of candidates.entries()) {
    const remaining = nodeLimit - nodes.length;
    if (remaining <= 0) { nodeLimitReached = true; break; }
    const candidateSource = { ...source, location: candidate.location || childPath(source, `node[${index}]`) };
    let produced: ProxyNode[];
    if ("protocol" in candidate.value) {
      produced = normalizeXray(candidate.value, candidateSource, index, remaining + 1, diagnostics);
      // Keep flat source indices and account suffixes for Xray imports.
      if (source.format === "xray-json" && candidate.location.endsWith("outbounds[" + index + "]")) {
        const raw = candidate.value;
        const base = scalar(raw.remarks ?? raw.name ?? raw.tag) || "outbound-" + (index + 1);
        produced = produced.map((node, account) => {
          const ordinal = nodes.length + account;
          const name = produced.length > 1 ? base + " (" + (account + 1) + ")" : base;
          const location = childPath(source, "outbounds[" + ordinal + "]");
          return createProxyNode({ ...node, name, source: { ...source, location }, ordinal }) ?? node;
        });
      }
    } else if ("add" in candidate.value && "id" in candidate.value) {
      const payload = candidate.value;
      const network = scalar(payload.net) || "tcp";
      const settings: NodeMap = { ...vmessPayloadSettings(payload, "config"), network };
      const transportOptions: NodeMap = {};
      for (const key of ["path", "host", "serviceName", "ed", "eh"]) move(payload, transportOptions, key);
      if (network !== "tcp") mapTransport(settings, {}, network, transportOptions);
      if (payload.xhttpOptions !== undefined) settings["xhttp-opts"] = payload.xhttpOptions;
      const node = makeNode("vmess", scalar(payload.ps), scalar(payload.add), payload.port, settings, {}, payload, candidateSource, index, diagnostics);
      produced = node ? [node] : [];
    } else {
      produced = normalizeSingBox(candidate.value, candidateSource, index, remaining + 1, diagnostics);
    }
    nodes.push(...produced.slice(0, remaining + 1));
    if (nodes.length > nodeLimit) { nodeLimitReached = true; break; }
  }

  if (nodes.length > nodeLimit) nodes.length = nodeLimit;
  if (candidates.length === 0 && !candidateCollectionTruncated) {
    diagnostics.push(diagnostic(context(source, source.location ?? "", "native.parse"), "no_native_nodes", "warning", "Native configuration did not contain a proxy outbound or proxy list."));
  }
  if (nodeLimitReached) {
    diagnostics.push(diagnostic(context(source, source.location ?? "", "native.parse"), "node_limit", "warning", `Native proxy count was capped at ${nodeLimit}.`));
  }
  if (candidateCollectionTruncated) {
    diagnostics.push(diagnostic(context(source, source.location ?? "", "native.parse"), "native_candidate_limit", "warning", `Native candidate parsing stopped after ${MAX_NATIVE_CANDIDATES} entries.`));
  }
  return { nodes, diagnostics, truncated: nodeLimitReached || candidateCollectionTruncated };
}
