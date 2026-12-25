import { parse_fragment } from "#submorph";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { createProxyNode, normalizeProtocol, type NodeMap, type NodeSource, type ProxyNode } from "../../../shared/model/proxy-node.ts";
import { diagnostic } from "../../../shared/model/diagnostic.ts";
import { childLocation, parserResult, type ParserResult } from "./parsers/types.ts";

interface NativeRow {
  proxy: NodeMap;
  uri: string | null;
  chain: boolean;
  warnings: number;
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
  if (data.nodes.length === 1 && /^(trojan|vless):\/\/[^?#]+#[^#]+$/i.test(text) && !first.warnings && first.uri) {
    const { type, name, server, port, ...settings } = first.proxy;
    if (typeof type === "string" && typeof name === "string" && typeof server === "string" && typeof port === "number") {
      if (type === "trojan") settings.tls = true;
      const node = createProxyNode({
        protocol: type, name, server, port, settings, raw: text, ordinal: offset,
        source: { ...source, format: "uri", location: childLocation(source, "uri[" + offset + "]") },
      });
      if (node) return parserResult([{ ...node, submorph: { proxy: first.proxy, chain: first.chain, uri: first.uri } }]);
    }
  }

  // Retain original field spellings, extensions and per-row diagnostics. Never
  // pair a filtered or reordered native row with another account.
  const original = compatibility();
  if (original.nodes.length !== data.nodes.length) return original;
  const nodes = original.nodes.map((row, i) => {
    const {proxy, uri, chain, warnings} = data.nodes[i];
    const {type, server, port, name: nativeName, ...fields} = proxy;
    if (normalizeProtocol(String(type)) !== row.protocol || server !== row.server || port !== row.port) return row;
    const raw = row.raw as NodeMap;
    const sing = row.sources[0].format === "sing-box-json" && row.sources[0].location?.endsWith("outbounds[" + i + "]");
    const name = sing && !raw.tag && !raw.name ? "outbound-" + (i + 1)
      : typeof raw.name === "boolean" ? String(nativeName) : row.name;
    const settings = { ...fields, ...row.settings };
    // The native SOCKS reader understands Base64 userinfo. Avoid mixing
    // an encoded username with a decoded password from a different reader.
    if (row.protocol === "socks5" && typeof raw === "string" && fields.username && fields.password) {
      settings.username = fields.username;
      settings.password = fields.password;
    }
    if (row.protocol === "trojan" && typeof raw === "string" && settings.tls == null) {
      settings.tls = !/[?&]security=none(?:&|#|$)/i.test(raw);
    }
    const origin = row.sources[0];
    const node = createProxyNode({ ...row, name, server, port, settings, source: origin, ordinal: offset + i });
    if (!node) return row;
    const extended = "udp-over-tcp" in settings || Object.keys(row.settings).some(key => {
      if (key === "tls" && row.protocol === "trojan") return false;
      return !represented(settings[key], fields[key]);
    });
    return { ...node, submorph: { proxy, chain, uri: warnings || extended ? null : uri } };
  });
  return { ...original, nodes };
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
    url.searchParams.set("packetEncoding", String(node.settings["packet-encoding"] ?? "xudp"));
    if (!node.settings.network) url.searchParams.set("type", "tcp");
  }
  return url.href;
}
