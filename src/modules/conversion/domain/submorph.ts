import { targetSemantics } from "../../../shared/model/target-semantics.ts";
import { parse_fragment } from "#submorph";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { createProxyNode, normalizeProtocol, type NodeMap, type TargetIssue, type NodeSource, type ProxyNode } from "../../../shared/model/proxy-node.ts";
import { diagnostic } from "../../../shared/model/diagnostic.ts";
import { childLocation, parserResult, type ParserResult } from "./parsers/types.ts";

interface NativeRow {
  proxy: NodeMap;
  uri: string | null;
  chain: boolean;
  region: unknown;
  uriIssues: TargetIssue[];
  opaque: string[];
}

function represented(value: unknown, native: unknown): boolean {
  if (value === native) return true;
  if (!value || !native || typeof value !== "object" || typeof native !== "object") return false;
  return Object.entries(value).every(([key, child]) => represented(child, (native as NodeMap)[key]));
}

export function fromSubmorph(text: string, source: NodeSource, maxNodes: number, compatibility: () => ParserResult, offset = 0): ParserResult | null {
  const data: {nodes: NativeRow[]; error?: string} | null = JSON.parse(
    parse_fragment(text, Math.min(maxNodes, 100000), MAX_BATCH_INPUT_BYTES));
  if (!data) return null;
  if (data.error) return parserResult([], [diagnostic({sourceId: source.sourceId, stage: "submorph.parse"},
    data.error, "error", "Input exceeds the conversion limits.")]);

  // Canonical links without query extensions can be projected directly.
  const first = data.nodes[0];
  if (data.nodes.length === 1 && /^(trojan|vless):\/\/[^?#]+#[^#]+$/i.test(text) && !first.uriIssues.length && first.uri) {
    const { type, name, server, port, ...settings } = first.proxy;
    if (typeof type === "string" && typeof name === "string" && typeof server === "string" && typeof port === "number") {
      if (type === "trojan") settings.tls = true;
      const node = createProxyNode({
        protocol: type, name, server, port, settings, raw: text, ordinal: offset,
        source: { ...source, format: "uri", location: childLocation(source, "uri[" + offset + "]") },
      });
      if (node) return parserResult([{ ...node, submorph: {
        proxy: first.proxy, chain: first.chain, uri: first.uri, uriIssues: first.uriIssues, opaque: first.opaque,
      } }]);
    }
  }

  // Retain original field spellings, extensions and per-row diagnostics. Never
  // pair a filtered or reordered native row with another account.
  const original = compatibility();
  const used = new Set<number>();
  const projected = data.nodes.map((nativeRow, i) => {
    const {proxy, uri, chain, uriIssues, region, opaque} = nativeRow;
    const {type, server, port, name: nativeName, ...fields} = proxy;
    if (typeof type !== "string" || typeof server !== "string" || typeof port !== "number") return null;
    const protocol = normalizeProtocol(type);
    if (!protocol) return null;
    let originalIndex = original.nodes.findIndex((candidate, index) =>
      !used.has(index) && candidate.protocol === protocol && candidate.server === server && candidate.port === port);
    if (originalIndex < 0) originalIndex = original.nodes.findIndex((candidate, index) =>
      !used.has(index) && candidate.protocol === protocol && candidate.server === server);
    let matchedNode: ProxyNode | undefined;
    if (originalIndex >= 0) {
      used.add(originalIndex);
      matchedNode = original.nodes[originalIndex];
    }
    const raw: unknown = matchedNode?.raw ?? text;
    const rawRecord = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as NodeMap : {};
    const sing = matchedNode?.sources[0].format.startsWith("sing-box") ?? false;
    const anonymous = sing && matchedNode?.sources[0].location?.endsWith("outbounds[" + i + "]") && !rawRecord.tag && !rawRecord.name;
    const name = anonymous ? "outbound-" + (i + 1)
      : typeof rawRecord.name === "boolean" ? String(nativeName) : matchedNode?.name ?? String(nativeName ?? type);
    const settings: NodeMap = { ...(matchedNode?.settings ?? {}), ...fields };
    // Keep input-only nested options and conflicting aliases for diagnostics.
    for (const [key, value] of Object.entries(matchedNode?.settings ?? {})) {
      if (value && typeof value === "object" && !Array.isArray(value) && fields[key] && typeof fields[key] === "object") {
        settings[key] = { ...value, ...fields[key] as NodeMap };
      }
    }
    if (matchedNode?.protocol === "hysteria2" && matchedNode.settings.password != null) settings.password = matchedNode.settings.password;
    if (matchedNode && sing && matchedNode.settings["h2-opts"] && fields["http-opts"]) {
      // A single sing-box HTTP transport is not two simultaneous transports.
      delete settings["h2-opts"];
    }
    if (matchedNode && sing && matchedNode.settings.udp === false) settings.udp = false;
    if (protocol === "trojan" && typeof raw === "string" && settings.tls == null) {
      settings.tls = !/[?&]security=none(?:&|#|$)/i.test(raw);
    }
    const origin = matchedNode?.sources[0] ?? { ...source, format: "uri", location: childLocation(source, "fragment[" + (offset + i) + "]") };
    const node = createProxyNode({
      protocol, name, server, port, settings, raw,
      extensions: matchedNode?.extensions, metadata: matchedNode?.metadata ?? (region != null ? { region } : undefined),
      source: origin, ordinal: offset + i,
    });
    if (!node) return null;
    const decisions = targetSemantics(node, "uri");
    const safeOmission = (key: string) => {
      const matches = decisions.filter(f => f.field === key ||
        (f.category === "disabled" && f.field.startsWith(key + ".")));
      return matches.length > 0 && matches.every(f => ["disabled", "default", "represented"].includes(f.category));
    };
    const lost = uriIssues.some(issue => issue.kind !== "FieldDropped" || !issue.field ||
      issue.field.split(", ").some(key => !safeOmission(key)));
    const extended = "udp-over-tcp" in settings || Object.keys(settings).some(key => {
      if (key === "tls" && protocol === "trojan") return false;
      // Never waive a whole transport object on the basis of one default.
      if (typeof settings[key] !== "object" && safeOmission(key)) return false;
      return !represented(settings[key], fields[key]);
    });
    return { ...node, submorph: {
      proxy, chain, uriIssues, opaque,
      uri: chain || protocol === "http" || lost || extended ? null : uri,
    } };
  });
  if (projected.some(node => node === null) ||
      [...original.nodes.keys()].some(index => !used.has(index))) return original;
  return { ...original, nodes: projected as ProxyNode[] };
}

export function exportSubmorph(node: ProxyNode): string | null {
  const uri = node.submorph?.uri;
  if (!uri) return null;
  // VMess embeds the display name in Base64 JSON.
  if (node.protocol === "vmess") return node.name === node.submorph?.proxy.name ? uri : null;
  const url = new URL(uri);
  url.hash = encodeURIComponent(node.name);
  if (node.protocol === "socks5") {
    url.username = encodeURIComponent(String(node.settings.username ?? ""));
    url.password = encodeURIComponent(String(node.settings.password ?? ""));
    return url.href.replace(/^socks:/, "socks5:");
  }
  if (node.protocol === "trojan" && node.settings.tls === false) url.searchParams.set("security", "none");
  if (node.protocol === "trojan" && !node.settings.network) url.searchParams.delete("type");
  if (node.protocol === "hysteria2") url.searchParams.delete("alpn");
  if (node.protocol === "vless") {
    if (!node.settings.encryption) url.searchParams.delete("encryption");
    if (!node.settings.network) url.searchParams.delete("type");
    if (node.settings.udp !== false || node.settings["packet-encoding"] != null) {
      url.searchParams.set("packetEncoding", String(node.settings["packet-encoding"] ?? "xudp"));
    }
    if (!node.settings.network) url.searchParams.set("type", "tcp");
  }
  return url.href;
}
