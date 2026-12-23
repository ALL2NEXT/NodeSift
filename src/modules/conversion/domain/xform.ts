import { parse_fragment, share_node, subscriptions } from "#xform";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";
import { createProxyNode, type NodeMap, type NodeSource, type ProxyNode } from "../../../shared/model/proxy-node.ts";
import { diagnostic, type Diagnostic, type ConversionStatus } from "../../../shared/model/diagnostic.ts";
import { childLocation, parserResult, type ParserResult } from "./parsers/types.ts";
import { unknownQueryFields } from "./parsers/uri/query.ts";

interface CoreIssue {
  code: string;
  message: string;
  severity: "Warning" | "Fatal" | "Error";
  node_index: number | null;
  path: string | null;
}

interface NodeIr {
  name: string;
  server: string;
  port: number;
  udp?: boolean;
  protocol: Record<string, NodeMap | null>;
  transport: string | Record<string, NodeMap> | null;
  security: "Plain" | { Tls?: NodeMap; Reality?: NodeMap } | null;
  dial: { via: unknown };
  extras: { raw: string; source: string }[];
}

interface CoreResult {
  error?: string;
  format: string;
  nodes: NodeIr[];
  diagnostics: CoreIssue[];
}

export interface CoreExport {
  uri: string | null;
  status: ConversionStatus;
  diagnostics: CoreIssue[];
}

export function subscriptionUrls(text: string, max: number): string[] {
  if (!text) return [];
  const found: { urls?: string[] } = JSON.parse(subscriptions(text, max, MAX_BATCH_INPUT_BYTES));
  return found.urls ?? [];
}

function compact(values: NodeMap): NodeMap {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v != null));
}

// Project the typed IR into NodeSift's testing, display and deduplication model.
// Never copy an untrusted extension over an interpreted field.
function protocolFields(ir: NodeIr): [string, NodeMap] | null {
  const [kind, data] = Object.entries(ir.protocol)[0];
  const f = data ?? {};
  switch (kind) {
    case "Socks4": return [f.remote_dns ? "socks4a" : "socks4", { username: f.user_id }];
    case "Socks5": return ["socks5", f];
    case "Vless": return ["vless", f];
    case "Vmess": return ["vmess", { uuid: f.uuid, cipher: f.cipher, alterId: f.alter_id }];
    case "Trojan": return ["trojan", f];
    case "Shadowsocks": return ["ss", { cipher: f.method, password: f.password, plugin: f.plugin }];
    case "Hysteria2": return ["hysteria2", { password: f.auth, obfs: f.obfs, "obfs-password": f.obfs_password }];
    case "AnyTls": return ["anytls", f];
    case "Tuic": return ["tuic", f];
    case "Naive": return ["naive", f];
    case "WireGuard": return ["wireguard", {
      "private-key": f.private_key, "public-key": f.public_key, "pre-shared-key": f.pre_shared_key,
      address: String(f.address ?? "").split(",").filter(Boolean), mtu: f.mtu,
      reserved: typeof f.reserved === "string" ? f.reserved.split(",") : undefined,
      persistent_keepalive_interval: f.keepalive,
    }];
    case "Masque": return ["masque", {
      "private-key": f.private_key, "public-key": f.public_key, profile: f.profile,
      ip: f.ip, ipv6: f.ipv6, mtu: f.mtu, uri: f.uri, vhttp: f.vhttp,
    }];
    default: return null;
  }
}

function streamFields(ir: NodeIr): NodeMap {
  const result: NodeMap = { udp: ir.udp };
  const security = ir.security;
  if (security && security !== "Plain") {
    const reality = security.Reality;
    const tls = (security.Tls ?? reality?.tls) as NodeMap;
    Object.assign(result, {
      tls: true, servername: tls.server_name, alpn: tls.alpn,
      "skip-cert-verify": typeof tls.verify_certificate === "boolean" ? !tls.verify_certificate : undefined,
      "client-fingerprint": tls.fingerprint, fingerprint: tls.pin_sha256, disable_sni: tls.disable_sni,
      "ech-opts": tls.ech ? { enabled: true, config: tls.ech } : undefined,
    });
    if (reality) result["reality-opts"] = compact({
      "public-key": reality.public_key, "short-id": reality.short_id, "spider-x": reality.spider_x,
    });
  }
  if (ir.transport === "Tcp") result.network = "tcp";
  if (ir.transport && typeof ir.transport === "object") {
    const [kind, f] = Object.entries(ir.transport)[0];
    const network = ({ WebSocket: "ws", Http: "http", Grpc: "grpc", XHttp: "xhttp", HttpUpgrade: "httpupgrade" } as Record<string, string>)[kind];
    result.network = network;
    const key = network === "http" ? "h2" : network === "httpupgrade" ? "http-upgrade" : network;
    result[key + "-opts"] = compact(network === "ws"
      ? { path: f.path ?? "/", headers: f.host ? { Host: f.host } : undefined }
      : network === "grpc" ? { "grpc-service-name": f.service_name, authority: f.authority, mode: f.mode }
      : network === "http" ? { path: [f.path ?? "/"], host: typeof f.host === "string" ? f.host.split(",") : undefined }
      : f);
  }
  return result;
}

// Field spellings with an app-specific representation (e.g. XHTTP extras,
// hopping and early data) need the desktop extension codec. Other opaque
// fields stay separate and participate in deduplication and the loss report.
function projectExtras(ir: NodeIr, settings: NodeMap): NodeMap | null {
  const extensions: NodeMap = Object.create(null);
  for (const extra of ir.extras) {
    const raw = JSON.parse(extra.raw);
    if (extra.source === "Uri") {
      const query = new URLSearchParams(raw);
      if (ir.protocol.Vless && (query.has("packetEncoding") || query.has("packet_encoding"))) {
        settings["packet-encoding"] = query.get("packetEncoding") ?? query.get("packet_encoding");
        query.delete("packetEncoding");
        query.delete("packet_encoding");
      }
      const unknown = unknownQueryFields(query);
      if ([...query.keys()].some(k => !(k in unknown) || k.startsWith("vmess-json:"))) return null;
      Object.assign(extensions, unknown);
    } else if (extra.source === "Mihomo" && Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw[1])) {
        if (/^(?:ws[-_]|grpc[-_]|xhttp[-_]|ech|server_?name|sni|packet[-_]|ports|mport|jc|jmin|jmax|reduce[-_]|idle[-_]|min[-_]|max[-_]idle|network[-_]|fragment|record[-_]|certificate|tls[-_]|udp[-_]over|reality[-_])/i.test(key)) return null;
        if ((key === "ip" && ir.protocol.WireGuard) || (key === "mode" && settings.network === "xhttp")) return null;
        extensions[key] = value;
      }
    } else return null;
  }
  return extensions;
}

function toModel(ir: NodeIr, source: NodeSource, ordinal: number, content: string): ProxyNode | null {
  const fields = protocolFields(ir);
  if (!fields) return null;
  const [protocol, auth] = fields;
  const settings = compact({ ...auth, ...streamFields(ir) });
  const extensions = projectExtras(ir, settings);
  if (!extensions) return null;
  const uri = source.format === "uri";
  const name = uri && !content.includes("#") && ir.name === ir.server + ":" + ir.port
    ? protocol + " " + ir.server + ":" + ir.port : ir.name;
  const node = createProxyNode({
    protocol, name, server: ir.server, port: ir.port, settings, extensions, source, ordinal,
    raw: uri ? content : { type: protocol, name, server: ir.server, port: ir.port, ...settings },
  });
  // Omitted TLS is implicit for these desktop share formats. Never upgrade
  // an explicitly plain connection or remove a user-supplied TLS setting.
  if (!ir.security && ["trojan", "hysteria2", "tuic", "anytls", "masque", "naive"].includes(protocol)) {
    ir.security = { Tls: {} };
  }
  return node ? { ...node, xformIr: JSON.stringify(ir) } : null;
}

export function fromXform(text: string, source: NodeSource, maxNodes: number, compatibility: () => ParserResult, offset = 0): ParserResult | null {
  const cap = Math.min(maxNodes, 100000);
  const data: CoreResult = JSON.parse(parse_fragment(text, cap, MAX_BATCH_INPUT_BYTES));
  if (data.error) {
    // The UI also retains incomplete rows and provider-specific dialects.
    // Never retry a hard resource error through an unbounded parser.
    if (data.error === "resource_limit" && (cap >= 100000 || !/^\s*[[{]/.test(text) && !text.includes("proxies:"))) {
      return parserResult([], [diagnostic({ sourceId: source.sourceId, stage: "xform.parse" },
        data.error, "error", "Input exceeds the conversion limits.")]);
    }
    return null;
  }
  const uri = data.format === "uri";
  if (data.format === "xform" && data.nodes.some(n => n.extras.length > 0)) {
    return parserResult([], [diagnostic({sourceId: source.sourceId, stage: "xform.parse"},
      "unsupported_ir_extras", "error", "Opaque user-provided IR extensions cannot be interpreted.")]);
  }
  const format = uri ? "uri" : data.format + (/^\s*[[{]/.test(text) ? "-json" : "-yaml");
  const section = uri ? "uri" : data.format === "clash" ? "proxies" : "outbounds";
  const nodes: ProxyNode[] = [];
  let legacy: ParserResult | undefined;
  for (const [i, ir] of data.nodes.entries()) {
    const location = childLocation(source, section + "[" + (offset + i) + "]");
    const node = toModel(ir, { ...source, format, location }, offset + i, text);
    if (node) nodes.push(node);
    else {
      legacy ??= compatibility();
      const candidate = legacy.nodes[i];
      if (legacy.nodes.length !== data.nodes.length || !candidate ||
          candidate.server.toLowerCase() !== ir.server.toLowerCase() || candidate.port !== ir.port) return legacy;
      nodes.push(candidate);
    }
  }
  const diagnostics: Diagnostic[] = data.diagnostics.map(issue => {
    const node = issue.node_index == null ? undefined : nodes[issue.node_index];
    return diagnostic({ sourceId: source.sourceId, stage: "xform.parse", nodeId: node?.id,
      location: node?.sources[0].location ?? source.location }, issue.code,
      issue.severity === "Warning" ? "warning" : "error", issue.message);
  });
  return parserResult(nodes, [...diagnostics, ...(legacy?.diagnostics ?? [])]);
}

export function exportXform(node: ProxyNode): CoreExport | null {
  if (!node.xformIr) return null;
  const result: CoreExport = JSON.parse(share_node(node.xformIr, node.name));
  if (result.uri && node.protocol === "hysteria2" && node.settings.alpn) {
    const url = new URL(result.uri);
    url.searchParams.delete("alpn");
    result.uri = url.href;
  }
  // Preserve the desktop client's explicit VLESS defaults.
  if (result.uri && node.protocol === "vless") {
    const url = new URL(result.uri);
    if (!url.searchParams.has("security")) url.searchParams.set("security", "none");
    if (!url.searchParams.has("packetEncoding")) url.searchParams.set("packetEncoding", String(node.settings["packet-encoding"] ?? "xudp"));
    if (!url.searchParams.has("type")) url.searchParams.set("type", "tcp");
    result.uri = url.href;
  }
  return result;
}
