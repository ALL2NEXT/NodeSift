import { selectProfileTarget, type TargetField } from "../../shared/model/target-semantics.ts";
import type { Diagnostic } from "../../shared/model/diagnostic.ts";
import type { ProxyNode } from "../../shared/model/proxy-node.ts";
import { buildSingBoxTestProfile } from "./sing-box.ts";
import { buildXrayTestOutbound } from "./xray.ts";

import type { NodeProxyTestProfile } from "../../shared/model/native-contracts.ts";

// Parameters neither bundled test adapter maps. Xray-only VLESS parameters
// (spiderX, mldsa65Verify, support-x25519mlkem768) and TLS fragmentation are
// classified per target in targetSemantics.ts.
const TLS_KEY_SHARE_EXTENSIONS = ["key_share", "key-share", "keyShare"];
const TLS_FRAGMENT_EXTENSIONS = [
  "fragment", "fragment_fallback_delay", "fragment-fallback-delay", "fragmentFallbackDelay",
  "record_fragment", "record-fragment", "recordFragment",
];
const AMNEZIA_PARAMETERS = [
  "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5",
  "id", "header_protection_key", "content_padding_addition", "rekey_after_time", "rekey_timeout", "reject_after_time",
  "keepalive_timeout", "max_handshake_attempts", "random_trailers", "disable_cookies", "persistent_keepalive_interval",
];

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function activeExtension(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === 0) return false;
  if (typeof value === "string") {
    return !["", "false", "0", "no", "off", "none"].includes(value.trim().toLowerCase());
  }
  return true;
}

function checkExtensions(node: ProxyNode, target: "sing-box" | "xray"): string | undefined {
  const settings = { ...node.extensions, ...node.settings };
  const reality = object(settings["reality-opts"] ?? settings.reality_opts);
  if (["vless", "vmess", "trojan", "hysteria2", "anytls", "tuic", "naive", "masque"].includes(node.protocol)) {
    const unsupported = TLS_KEY_SHARE_EXTENSIONS.find(key =>
      activeExtension(settings[key]) || activeExtension(reality[key]) || activeExtension(settings[`tls.${key}`]));
    if (unsupported) return `当前核心不支持 TLS 扩展参数：${unsupported}`;
    // sing-box 1.15.0-beta.4 still accepts the legacy TLS fragmentation
    // options and the VLESS adapter maps them; the Xray adapter does not.
    if (!(node.protocol === "vless" && target === "sing-box")) {
      const fragment = TLS_FRAGMENT_EXTENSIONS.find(key =>
        activeExtension(settings[key]) || activeExtension(reality[key]) || activeExtension(settings[`tls.${key}`]));
      if (fragment) return `当前核心不支持 TLS 扩展参数：${fragment}`;
    }
  }
  if (node.protocol === "wireguard") {
    const unsupported = AMNEZIA_PARAMETERS.find(key => settings[key] !== undefined);
    if (unsupported || ["quic", "dns", "stun", "sip"].includes(String(settings.ip ?? "").toLowerCase())) {
      return `当前核心不支持此 WireGuard 扩展${unsupported ? `：${unsupported}` : ""}`;
    }
  }
}

function desktopProfile(node: ProxyNode, target: "sing-box" | "xray"): { profile?: NodeProxyTestProfile; error?: string } {
  if (node.protocol === "vless") {
    if (target === "xray") {
      const result = buildXrayTestOutbound(node);
      return result.outbound ? { profile: { core: "xray", outbound: result.outbound } } : { error: result.error };
    }
    const result = buildSingBoxTestProfile(node);
    return result.profile ? { profile: { core: "sing-box", ...result.profile } } : { error: result.error };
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
function nativeProfile(node: ProxyNode, target: "sing-box" | "xray"): NodeProxyTestProfile | undefined {
  const native = node.submorph?.native;
  const ir = native?.outbound;
  const s = node.settings;
  const grpc = object(s["grpc-opts"] ?? s.grpc_opts);
  const network = String(s.network ?? "").toLowerCase();
  if (!ir || native.target !== target || native.issues.length || ["xhttp", "splithttp", "split-http"].includes(network) ||
      s["reality-opts"] || s.reality_opts || s["ws-opts"] || s.ws_opts || s["ech-opts"] || s.ech_opts ||
      grpc.authority !== undefined || grpc.multiMode === true || grpc.multi_mode === true ||
      String(grpc["grpc-mode"] ?? "").toLowerCase() === "multi" ||
      s.plugin || s["skip-cert-verify"] || s.skip_cert_verify || s.allowInsecure || s.insecure ||
      s.fingerprint || s["client-fingerprint"] || s.client_fingerprint ||
      s["http-opts"] !== undefined || s.http_opts !== undefined || s["h2-opts"] !== undefined || s.h2_opts !== undefined ||
      s["http-upgrade-opts"] !== undefined || s.http_upgrade_opts !== undefined ||
      s["tls-min-version"] || s["tls-max-version"] || s["min-version"] || s["max-version"] || s.min_version || s.max_version ||
      s.certificate || s.cert || s.certificate_public_key_sha256 || s["certificate-public-key-sha256"] ||
      s.verifyPeerCertByName || s.vcn || node.extensions["stream.tls.verifyPeerCertByName"] ||
      s.fragment !== undefined || s["tls.fragment"] !== undefined ||
      s.fragment_fallback_delay !== undefined || s["fragment-fallback-delay"] !== undefined || s.fragmentFallbackDelay !== undefined ||
      s.record_fragment !== undefined || s["record-fragment"] !== undefined || s.recordFragment !== undefined ||
      ir.detour || ir.tag !== "proxy") return;

  if (node.protocol === "vless") {
    if (target === "xray") {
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
    if (ir.type !== "vless" || ir.server !== node.server || ir.server_port !== node.port || !s.uuid || ir.uuid !== s.uuid) return;
    if (ir.encryption !== undefined) return;
    const irFlow = typeof ir.flow === "string" && ir.flow ? ir.flow : undefined;
    const flow = typeof s.flow === "string" && s.flow.trim() ? s.flow.trim() : undefined;
    if (irFlow !== flow) return;
    const settingsPacket = s["packet-encoding"] ?? s.packet_encoding;
    const packet = typeof settingsPacket === "string" && settingsPacket ? settingsPacket : undefined;
    const irPacket = typeof ir.packet_encoding === "string" && ir.packet_encoding ? ir.packet_encoding : undefined;
    if (irPacket !== packet) return;
    return { core: "sing-box", outbound: { ...ir, tag: "proxy" } };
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
  const { target, fields } = selectProfileTarget(node);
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
  const error = checkExtensions(node, target);
  const primary = error ? undefined : nativeProfile(node, target);
  const built = error ? { error, profile: undefined } : primary ? { profile: primary } : desktopProfile(node, target);
  const profile = built.profile;
  if (native && native.target === target) {
    for (const issue of native.issues) {
      diagnostics.push({ ...context, code: "native_projection", category: "unsupported", origin: "submorph",
        severity: "info", field: issue.field ?? undefined, message: "Native renderer reported " + issue.kind + ". Checking the desktop adapter." });
    }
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
    if (object(s["grpc-opts"])["grpc-mode"] === "multi" || object(s.grpc_opts)["grpc-mode"] === "multi") {
      stream.grpcSettings = { ...object(stream.grpcSettings), multiMode: true };
    }
    if ((s["packet-encoding"] ?? s.packet_encoding) === "xudp") {
      outbound.mux = { enabled: true, concurrency: -1, xudpConcurrency: 1, xudpProxyUDP443: s.flow === "xtls-rprx-vision" ? "reject" : "allow" };
    }
  } else {
    if (s.udp === false) outbound.network = "tcp";
    if (typeof s.tfo === "boolean") outbound.tcp_fast_open = s.tfo;
    const transport = object(outbound.transport);
    if (transport.type === "http") {
      const network = String(s.network ?? "").toLowerCase();
      const camouflage = s["http-opts"] !== undefined || s.http_opts !== undefined
        || (network === "http" && s["h2-opts"] === undefined && s.h2_opts === undefined);
      const method = object(s["http-opts"] ?? s.http_opts ?? s["h2-opts"] ?? s.h2_opts).method;
      const resolved = typeof method === "string" && method ? method : camouflage ? "GET" : undefined;
      if (resolved) outbound.transport = { ...transport, method: resolved };
    }
  }
  return { ...result, profile, generator };
}
