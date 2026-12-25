import { targetSemantics, type TargetField } from "../../shared/model/target-semantics.ts";
import type { Diagnostic } from "../../shared/model/diagnostic.ts";
import type { ProxyNode } from "../../shared/model/proxy-node.ts";
import { buildSingBoxTestProfile } from "./sing-box.ts";
import { buildXrayTestOutbound } from "./xray.ts";

import type { NodeProxyTestProfile } from "../../shared/model/native-contracts.ts";

const TLS_EXTENSIONS = [
  "key_share", "key-share", "keyShare", "fragment", "fragment_fallback_delay", "fragment-fallback-delay",
  "fragmentFallbackDelay", "record_fragment", "record-fragment", "recordFragment",
];
const AMNEZIA_PARAMETERS = [
  "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5",
  "id", "header_protection_key", "content_padding_addition", "rekey_after_time", "rekey_timeout", "reject_after_time",
  "keepalive_timeout", "max_handshake_attempts", "random_trailers", "disable_cookies", "persistent_keepalive_interval",
];

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function checkExtensions(node: ProxyNode): string | undefined {
  const settings = { ...node.extensions, ...node.settings };
  const reality = object(settings["reality-opts"] ?? settings.reality_opts);
  if (["vless", "vmess", "trojan", "hysteria2", "anytls", "tuic", "naive", "masque"].includes(node.protocol)) {
    const unsupported = TLS_EXTENSIONS.find(key => settings[key] !== undefined || reality[key] !== undefined || settings[`tls.${key}`] !== undefined);
    if (unsupported) return `当前核心不支持 TLS 扩展参数：${unsupported}`;
  }
  if (node.protocol === "wireguard") {
    const unsupported = AMNEZIA_PARAMETERS.find(key => settings[key] !== undefined);
    if (unsupported || ["quic", "dns", "stun", "sip"].includes(String(settings.ip ?? "").toLowerCase())) {
      return `当前核心不支持此 WireGuard 扩展${unsupported ? `：${unsupported}` : ""}`;
    }
  }
}

function desktopProfile(node: ProxyNode): { profile?: NodeProxyTestProfile; error?: string } {
  if (node.protocol === "vless") {
    const result = buildXrayTestOutbound(node);
    return result.outbound ? { profile: { core: "xray", outbound: result.outbound } } : { error: result.error };
  }
  const result = buildSingBoxTestProfile(node);
  return result.profile ? { profile: { core: "sing-box", ...result.profile } } : { error: result.error };
}

export interface ProfileResult {
  profile?: NodeProxyTestProfile;
  error?: string;
  diagnostics: Diagnostic[];
  fieldCompatibility: TargetField[];
  generator?: "submorph" | "desktop";
}

// Only use a matching single-node render. Desktop-specific TLS/transport
// extensions still require the stricter validators in the existing adapters.
function nativeProfile(node: ProxyNode): NodeProxyTestProfile | undefined {
  const native = node.submorph?.native;
  const ir = native?.outbound;
  const s = node.settings;
  if (!ir || native.issues.length || s.network === "xhttp" || s["reality-opts"] ||
      s["ws-opts"] || s["ech-opts"] || object(s["grpc-opts"]).authority ||
      s.plugin || s["skip-cert-verify"] || s.fingerprint || s["tls-min-version"] || s["tls-max-version"] ||
      s.certificate || s["client-fingerprint"] || ir.detour || ir.tag !== "proxy") return;

  if (node.protocol === "vless") {
    const account = object(ir.settings);
    if (native.target !== "xray" || ir.protocol !== "vless" || !s.uuid || account.id !== s.uuid ||
        account.address !== node.server || account.port !== node.port ||
        account.encryption !== (s.encryption ?? "none") || account.flow !== s.flow) return;
    const { address, port, ...user } = account;
    // Use the bundled core's vnext shape even for a single account.
    return { core: "xray", outbound: {
      protocol: "vless", tag: "proxy", settings: { vnext: [{ address, port, users: [user] }] },
      streamSettings: { ...object(ir.streamSettings) }, mux: { enabled: false },
    } };
  }
  if (native.target !== "sing-box" || ir.server !== node.server || ir.server_port !== node.port ||
      s.tls === false || ir.password !== s.password || ir.uuid !== s.uuid || ir.username !== s.username) return;
  switch (node.protocol) {
    case "ss":
      if (ir.type !== "shadowsocks" || !s.password || ir.method !== s.cipher) return;
      break;
    case "vmess":
      if (ir.type !== "vmess" || !s.uuid) return;
      break;
    case "socks5":
      if (ir.type !== "socks" || String(ir.version ?? "5") !== "5") return;
      break;
    case "hysteria2": case "trojan": case "anytls": case "tuic":
      if (ir.type !== node.protocol || !s.password || object(ir.tls).enabled !== true) return;
      break;
    default: return;
  }
  return { core: "sing-box", outbound: { ...ir, tag: "proxy" } };
}

export function buildNodeProxyTestProfile(node: ProxyNode): ProfileResult {
  const target = node.protocol === "vless" ? "xray" : "sing-box";
  const fields = targetSemantics(node, target);
  const diagnostics: Diagnostic[] = [];
  const result: ProfileResult = { diagnostics, fieldCompatibility: fields };
  const s = node.settings;
  const native = node.submorph?.native;
  const origin = node.sources[0];
  const context = { nodeId: node.id, sourceId: origin?.sourceId ?? "unknown", target, stage: target + ".profile" } as const;
  for (const f of fields) {
    if (f.category !== "invalid" && f.category !== "semantic_loss") continue;
    diagnostics.push({ ...context, code: "core_parameter", severity: "error", message: f.reason,
      field: f.field, category: f.category, compatibility: f.status, origin: "nodesift" });
  }
  if (diagnostics.length) return { ...result, error: diagnostics[0].message };
  const error = checkExtensions(node);
  const primary = error ? undefined : nativeProfile(node);
  const built = error ? { error, profile: undefined } : primary ? { profile: primary } : desktopProfile(node);
  const profile = built.profile;
  for (const issue of native?.issues ?? []) {
    diagnostics.push({ ...context, code: "native_projection", category: "unsupported", origin: "submorph",
      severity: "info", field: issue.field ?? undefined, message: "Native renderer reported " + issue.kind + ". Checking the desktop adapter." });
  }
  if (!profile) {
    const message = built.error ?? "Cannot construct the selected outbound.";
    diagnostics.push({ ...context, code: "core_unsupported", category: "unsupported", origin: "nodesift", severity: "error", message });
    return { ...result, error: message };
  }
  // Unmodelled provider keys are not passed through to the core. Keep this
  // audit separate from the URI report, even when the link is lossless.
  if (primary && native) {
    for (const field of native.opaque) {
      if (fields.some(f => f.field === field || f.field.startsWith(field + "."))) continue;
      const reason = "Provider option is not mapped to the selected native outbound.";
      fields.push({ target, field, reason, status: "unknown", category: "unsupported" });
      diagnostics.push({ ...context, field, code: "core_unmapped", origin: "nodesift",
        category: "unsupported", severity: "warning", message: reason });
    }
  }
  const generator = primary ? "submorph" : "desktop";
  const outbound = profile.outbound;
  if (!outbound) return { ...result, profile, generator };
  if (target === "xray") {
    const stream = object(outbound.streamSettings);
    if (typeof s.tfo === "boolean") stream.sockopt = { ...object(stream.sockopt), tcpFastOpen: s.tfo };
    if (object(s["grpc-opts"])["grpc-mode"] === "multi") {
      stream.grpcSettings = { ...object(stream.grpcSettings), multiMode: true };
    }
    if ((s["packet-encoding"] ?? s.packet_encoding) === "xudp") {
      outbound.mux = { enabled: true, concurrency: -1, xudpConcurrency: 1, xudpProxyUDP443: s.flow === "xtls-rprx-vision" ? "reject" : "allow" };
    }
  } else {
    if (s.udp === false) outbound.network = "tcp";
    if (typeof s.tfo === "boolean") outbound.tcp_fast_open = s.tfo;
    const method = object(s["http-opts"] ?? s["h2-opts"]).method;
    if (method && object(outbound.transport).type === "http") outbound.transport = { ...object(outbound.transport), method };
  }
  return { ...result, profile, generator };
}
