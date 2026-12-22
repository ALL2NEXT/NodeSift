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

/** 参考 Android 的默认选核规则：仅 VLESS 使用 Xray，其他协议使用 sing-box。 */
export function buildNodeProxyTestProfile(node: ProxyNode): { profile?: NodeProxyTestProfile; error?: string } {
  const settings = { ...node.extensions, ...node.settings };
  const reality = object(settings["reality-opts"] ?? settings.reality_opts);
  if (["vless", "vmess", "trojan", "hysteria2", "anytls", "tuic", "naive", "masque"].includes(node.protocol)) {
    const unsupported = TLS_EXTENSIONS.find(key => settings[key] !== undefined || reality[key] !== undefined || settings[`tls.${key}`] !== undefined);
    if (unsupported) return { error: `当前核心不支持 TLS 扩展参数：${unsupported}` };
  }
  if (node.protocol === "wireguard") {
    const unsupported = AMNEZIA_PARAMETERS.find(key => settings[key] !== undefined);
    if (unsupported || ["quic", "dns", "stun", "sip"].includes(String(settings.ip ?? "").toLowerCase())) {
      return { error: `当前核心不支持此 WireGuard 扩展${unsupported ? `：${unsupported}` : ""}` };
    }
  }
  if (node.protocol === "vless") {
    const result = buildXrayTestOutbound(node);
    return result.outbound ? { profile: { core: "xray", outbound: result.outbound } } : { error: result.error };
  }
  const result = buildSingBoxTestProfile(node);
  return result.profile ? { profile: { core: "sing-box", ...result.profile } } : { error: result.error };
}
