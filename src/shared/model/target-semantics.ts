import type { ConversionTarget, DiagnosticCategory, FieldCompatibilityStatus } from "./diagnostic.ts";
import type { NodeMap, ProxyNode } from "./proxy-node.ts";

export interface TargetField {
  target: ConversionTarget;
  field: string;
  category: DiagnosticCategory;
  status: FieldCompatibilityStatus;
  reason: string;
}

function record(value: unknown): NodeMap {
  return value && typeof value === "object" && !Array.isArray(value) ? value as NodeMap : {};
}

export function chained(node: ProxyNode): boolean {
  const raw = record(node.raw);
  return Boolean(node.submorph?.chain || node.extensions.detour || node.extensions["dialer-proxy"] ||
    node.settings["dialer-proxy"] || node.settings.detour || raw["dialer-proxy"] || raw.detour ||
    raw.proxySettings || record(record(raw.streamSettings).sockopt).dialerProxy);
}

// Only decide a field when the selected protocol and target define its meaning.
// Other fields still go through the target's encoder and consumption report.
export function targetSemantics(node: ProxyNode, target: ConversionTarget): TargetField[] {
  const fields: TargetField[] = [];
  const s = node.settings;
  const uri = target === "uri";
  const xray = target === "xray";
  const vless = node.protocol === "vless";
  const vmess = node.protocol === "vmess";
  const stream = vless || vmess || node.protocol === "trojan";
  const add = (field: string, category: DiagnosticCategory, status: FieldCompatibilityStatus, reason: string) =>
    fields.push({ target, field, category, status, reason });
  const invalid = (field: string, reason: string) => add(field, "invalid", "conflict", reason);
  const loss = (field: string, reason: string) => add(field, "semantic_loss", "not_representable", reason);
  const carried = (field: string, reason: string) => add(field, "represented", "equivalent", reason);
  const omitted = (field: string, reason: string) => add(field, "default", "default_omitted", reason);
  if (node.metadata?.region != null) add("region", "metadata", "not_applicable", "Display metadata only.");
  if (chained(node)) loss("detour", "A standalone target cannot reproduce the proxy chain.");

  if (node.protocol === "hysteria2") {
    for (const key of ["auth", "auth-str"]) {
      if (s[key] == null) continue;
      if (s.password === s[key]) carried(key, "Same Hysteria2 credential as password.");
      else invalid(key, "Conflicting Hysteria2 credentials.");
    }
    if (s.tls === false) invalid("tls", "Hysteria2 requires TLS.");
    if (s.tls === true && record(node.raw).tls === false) {
      carried("tls", "Mihomo Hysteria2 uses implicit TLS regardless of its generic TLS flag.");
    }
  }

  if (stream && s.tfo !== undefined) {
    if (typeof s.tfo !== "boolean") invalid("tfo", "TCP Fast Open requires a boolean.");
    else if (!uri) carried("tfo", "Explicit socket option.");
    else if (!s.tfo) omitted("tfo", "Share links do not opt into TCP Fast Open.");
    else loss("tfo", "TCP Fast Open cannot be requested by this share link.");
  }
  if (stream && s.network === "grpc") {
    const grpc = record(s["grpc-opts"]);
    const mode = grpc["grpc-mode"];
    const key = "grpc-opts.grpc-mode";
    if (mode === "gun" && (grpc.multiMode === true || s.mode === "multi")) invalid(key, "Conflicting gRPC modes.");
    else if (mode === "gun") omitted(key, "Single-stream gRPC is the target default.");
    else if (mode === "multi" && xray) carried(key, "Xray gRPC multiMode.");
    else if (mode != null) loss(key, "Requested gRPC mode is not reproduced by this target.");
  }
  if (stream && ["http", "h2"].includes(String(s.network))) {
    for (const root of ["http-opts", "h2-opts"]) {
      const method = record(s[root]).method;
      if (method == null) continue;
      const field = root + ".method";
      if (root === "http-opts" && method === "GET" && (xray || uri)) {
        omitted(field, "TCP HTTP camouflage defaults to GET.");
      } else if (target === "sing-box" || (xray && root === "http-opts")) {
        carried(field, "Explicit HTTP request method.");
      } else loss(field, "The target does not carry this request method.");
    }
  }
  for (const root of ["smux", "brutal-opts"]) {
    const feature = record(s[root]);
    if (feature.enabled === false) {
      for (const key of Object.keys(feature)) add(root + "." + key, "disabled", "not_applicable", "The parent feature is disabled.");
    } else if (feature.enabled === true) {
      loss(root + ".enabled", "This target adapter cannot reproduce the enabled feature.");
    } else if (feature.enabled != null) invalid(root + ".enabled", "Expected a boolean.");
  }
  if (vmess || vless) {
    const packet = s["packet-encoding"] ?? s.packet_encoding;
    if (s["packet-encoding"] != null && s.packet_encoding != null && s["packet-encoding"] !== s.packet_encoding) {
      invalid("packet-encoding", "Conflicting packet encoding aliases.");
    }
    if (s.xudp !== undefined) {
      if (typeof s.xudp !== "boolean" || (packet != null && s.xudp !== (packet === "xudp"))) {
        invalid("xudp", "Conflicting or invalid packet encoding.");
      } else if (vless && !s.xudp && packet == null) {
        loss("xudp", "VLESS defaults to XUDP. A disabled flag requires an explicit alternate packet encoding.");
      } else carried("xudp", "Matches the selected packet encoding.");
    }
    if (packet != null && !["packetaddr", "xudp"].includes(String(packet))) {
      invalid("packet-encoding", "Unknown packet encoding.");
    } else if (xray && packet === "packetaddr") {
      loss("packet-encoding", "Xray VLESS does not implement packetaddr.");
    } else if (xray && packet === "xudp") {
      carried("packet-encoding", "Dedicated XUDP manager with TCP multiplexing disabled.");
    }
  }
  if (s["network-list"] !== undefined && node.sources[0]?.format.startsWith("sing-box") && node.protocol !== "masque") {
    const allowed = s["network-list"];
    if (Array.isArray(allowed) && allowed.length === 1 && allowed[0] === "udp") {
      loss("network-list", uri ? "A share link cannot enforce UDP-only forwarding." : "A UDP-only outbound cannot run this TCP probe.");
    } else invalid("network-list", "Invalid outbound network restriction.");
  }
  if (s.udp !== undefined && !["socks4", "socks4a"].includes(node.protocol)) {
    if (typeof s.udp !== "boolean") invalid("udp", "UDP forwarding requires a boolean.");
    else if (s.udp === false) {
      if (target === "sing-box" && ["vmess", "trojan", "ss", "socks5", "tuic", "hysteria2"].includes(node.protocol)) {
        carried("udp", "Restrict outbound networks to TCP.");
      } else loss("udp", "This target cannot disable UDP forwarding on a standalone node.");
    }
  }
  return fields;
}
