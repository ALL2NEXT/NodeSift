import { sha256 } from "@noble/hashes/sha2.js";
import type { NodeMap, ProxyNode } from "../../shared/model/proxy-node.ts";

type JsonObject = Record<string, unknown>;

export interface SingBoxTestProfile {
  outbound?: JsonObject;
  endpoint?: JsonObject;
}

export interface SingBoxTestProfileResult {
  profile?: SingBoxTestProfile;
  error?: string;
}

function asObject(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function stringValue(value: JsonObject, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (typeof candidate === "number" && Number.isFinite(candidate)) return String(candidate);
  }
  return undefined;
}

function numberValue(value: JsonObject, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === "string" && candidate.trim() && Number.isFinite(Number(candidate))) return Number(candidate);
  }
  return undefined;
}

function booleanOf(candidate: unknown): boolean | undefined {
  if (typeof candidate === "boolean") return candidate;
  if (typeof candidate === "number") return candidate === 1 ? true : candidate === 0 ? false : undefined;
  if (typeof candidate === "string") {
    const text = candidate.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(text)) return true;
    if (["false", "0", "no", "off"].includes(text)) return false;
  }
  return undefined;
}

function booleanValue(value: JsonObject, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    const candidate = booleanOf(value[key]);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

function listValue(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean);
  return [];
}

function firstValue(value: unknown, ...keys: string[]): string | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const object = value as JsonObject;
    for (const key of keys) {
      const found = firstValue(object[key]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstValue(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function headersValue(value: unknown): JsonObject | undefined {
  const headers = asObject(value);
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(headers)) {
    if (typeof item === "string" || typeof item === "number") result[key] = String(item);
    else if (Array.isArray(item)) {
      const values = item.filter(child => typeof child === "string" || typeof child === "number").map(String);
      if (values.length === 1) result[key] = values[0];
      else if (values.length > 1) result[key] = values;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function normalizeTlsVersion(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim().toLowerCase().replace(/^tls\s*/, "");
  return text || undefined;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function certPinBytes(value: string): Uint8Array | undefined {
  const hex = value.replace(/:/g, "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return undefined;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function fragmentState(value: unknown): "inactive" | "active" | "invalid" {
  if (value === undefined || value === null) return "inactive";
  if (typeof value === "boolean") return value ? "active" : "inactive";
  if (typeof value === "number") return value !== 0 ? "active" : "inactive";
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["", "false", "0", "no", "off", "none"].includes(text)) return "inactive";
    if (["true", "1", "yes", "on", "segment", "disorder", "record"].includes(text)) return "active";
    return "invalid";
  }
  return "invalid";
}

function fragmentMethod(value: unknown): string {
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["segment", "disorder", "record"].includes(text)) return text;
  }
  return "segment";
}

function buildTls(settings: NodeMap, force: boolean): JsonObject | undefined {
  const security = stringValue(settings, "security")?.toLowerCase();
  const tlsFlag = settings.tls;
  const enabled = force
    || tlsFlag === true
    || (typeof tlsFlag === "string" && ["tls", "reality"].includes(tlsFlag.toLowerCase()))
    || settings["reality-opts"] !== undefined
    || settings.reality_opts !== undefined
    || security === "tls"
    || security === "reality";
  if (!enabled) return undefined;

  const tls: JsonObject = { enabled: true };
  const serverName = stringValue(settings, "sni", "servername", "server_name", "server-name");
  if (serverName) tls.server_name = serverName;
  const insecure = booleanValue(settings, "skip-cert-verify", "skip_cert_verify", "insecure", "allowInsecure");
  if (insecure !== undefined) tls.insecure = insecure;
  const alpn = listValue(settings.alpn);
  if (alpn.length) tls.alpn = alpn;

  const fingerprintValue = stringValue(settings, "client-fingerprint", "client_fingerprint", "tls.client-fingerprint")?.toLowerCase();
  const fingerprint = fingerprintValue && fingerprintValue !== "none" ? fingerprintValue : undefined;
  if (fingerprint) tls.utls = { enabled: true, fingerprint };

  const minVersion = normalizeTlsVersion(settings["tls-min-version"] ?? settings["min-version"] ?? settings.min_version ?? settings["tls.min_version"]);
  const maxVersion = normalizeTlsVersion(settings["tls-max-version"] ?? settings["max-version"] ?? settings.max_version ?? settings["tls.max_version"]);
  if (minVersion) tls.min_version = minVersion;
  if (maxVersion) tls.max_version = maxVersion;

  const pinValue = firstValue(settings, "fingerprint", "pinSHA256", "pinnedPeerCertSha256", "pcs");
  if (pinValue) {
    const bytes = certPinBytes(pinValue);
    if (!bytes) throw new Error("证书指纹必须是 64 位十六进制 SHA-256");
    tls.certificate_sha256 = [bytesToBase64(bytes)];
  }
  const publicKeyPins = listValue(settings["certificate_public_key_sha256"] ?? settings["certificate-public-key-sha256"]);
  if (publicKeyPins.length) tls.certificate_public_key_sha256 = publicKeyPins;
  if (stringValue(settings, "certificate", "cert")) {
    throw new Error("sing-box 测试配置暂不支持自定义证书参数：certificate");
  }
  if (stringValue(settings, "verifyPeerCertByName", "vcn", "stream.tls.verifyPeerCertByName")) {
    throw new Error("sing-box 不支持 verifyPeerCertByName 证书校验参数");
  }

  // sing-box 1.15.0-beta.4 still accepts legacy TLS fragmentation options.
  const fragmentRaw = settings.fragment ?? settings["tls.fragment"];
  const fragment = fragmentState(fragmentRaw);
  if (fragment === "invalid") throw new Error("不支持的 TLS fragment 参数值");
  const recordRaw = settings.record_fragment ?? settings["record-fragment"] ?? settings.recordFragment
    ?? settings["tls.record_fragment"] ?? settings["tls.record-fragment"];
  const recordFragment = booleanOf(recordRaw);
  if (recordRaw !== undefined && recordFragment === undefined) throw new Error("record_fragment 必须是布尔值");
  if (fragment === "active" && recordFragment === true) throw new Error("TLS fragment 与 record_fragment 不能同时启用");
  if (fragment === "active") tls.fragment = fragmentMethod(fragmentRaw);
  if (recordFragment === true) tls.record_fragment = true;
  const fallbackDelayRaw = settings.fragment_fallback_delay ?? settings["fragment-fallback-delay"]
    ?? settings.fragmentFallbackDelay ?? settings["tls.fragment_fallback_delay"];
  if (fallbackDelayRaw !== undefined && fallbackDelayRaw !== null && String(fallbackDelayRaw).trim() !== "") {
    const delay = String(fallbackDelayRaw).trim();
    tls.fragment_fallback_delay = /^\d+$/.test(delay) ? `${delay}ms` : delay;
  }

  const reality = asObject(settings["reality-opts"] ?? settings.reality_opts);
  const realityPresent = settings["reality-opts"] !== undefined || settings.reality_opts !== undefined;
  const publicKey = stringValue(reality, "public-key", "public_key", "publicKey");
  if (realityPresent && !publicKey) throw new Error("节点缺少 REALITY 公钥");
  if (publicKey) {
    const spider = firstValue(reality, "spider-x", "spider_x", "spiderX", "spx") ?? firstValue(settings["stream.reality.spiderX"]);
    if (spider) throw new Error("sing-box 不支持 REALITY spiderX 参数");
    const mldsa = firstValue(reality, "mldsa65Verify", "mldsa65-verify") ?? firstValue(settings["stream.reality.mldsa65Verify"]);
    if (mldsa) throw new Error("sing-box 不支持 REALITY mldsa65Verify 参数");
    if ((reality["support-x25519mlkem768"] ?? reality.support_x25519mlkem768 ?? settings["support-x25519mlkem768"]) !== undefined) {
      throw new Error("sing-box 不支持 REALITY support-x25519mlkem768 参数");
    }
    if ((reality.key_share ?? reality.keyShare ?? reality["key-share"]) !== undefined) {
      throw new Error("sing-box 不支持 REALITY key_share 参数");
    }
    if (!fingerprint) tls.utls = { enabled: true, fingerprint: "chrome" };
    const shortId = stringValue(reality, "short-id", "short_id", "shortId");
    tls.reality = {
      enabled: true,
      public_key: publicKey,
      ...(shortId ? { short_id: shortId } : {}),
    };
  }

  const ech = asObject(settings["ech-opts"] ?? settings.ech_opts);
  const echEnabled = booleanOf(ech.enabled ?? ech.enable ?? settings.echEnabled);
  const echConfig = stringValue(ech, "config") ?? stringValue(settings, "echConfigList", "ech");
  const echQuery = stringValue(ech, "query-server-name", "query_server_name") ?? stringValue(settings, "echQueryServerName");
  if (echEnabled !== false && (echEnabled === true || echConfig || echQuery)) {
    const echJson: JsonObject = { enabled: echEnabled ?? true };
    if (echConfig) {
      echJson.config = echConfig.includes("BEGIN ECH CONFIGS")
        ? echConfig.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        : ["-----BEGIN ECH CONFIGS-----", ...echConfig.split(/\r?\n/).map(line => line.trim()).filter(Boolean), "-----END ECH CONFIGS-----"];
    }
    if (echQuery) echJson.query_server_name = echQuery;
    tls.ech = echJson;
  }
  return tls;
}

function headerHost(value: unknown): string | undefined {
  for (const [key, item] of Object.entries(asObject(value))) {
    if (key.toLowerCase() !== "host") continue;
    return firstValue(item);
  }
  return undefined;
}

function buildTransport(settings: NodeMap): JsonObject | undefined {
  const rawNetwork = stringValue(settings, "network", "transport")?.toLowerCase();
  const network = ({
    raw: "tcp", none: "tcp", "http-upgrade": "httpupgrade", "split-http": "xhttp",
  } as Record<string, string>)[rawNetwork ?? ""] ?? rawNetwork;
  if (!network || ["tcp", "raw", "none"].includes(network)) return undefined;

  const httpUpgrade = (options: JsonObject): JsonObject => {
    const headers = headersValue(options.headers);
    if (headers) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "host") delete headers[key];
      }
    }
    const host = firstValue(options, "host") ?? headerHost(options.headers);
    const cleanHeaders = headers && Object.keys(headers).length ? headers : undefined;
    return {
      type: "httpupgrade",
      path: firstValue(options, "path") ?? "/",
      ...(host ? { host } : {}),
      ...(cleanHeaders ? { headers: cleanHeaders } : {}),
    };
  };

  if (network === "ws") {
    const options = asObject(settings["ws-opts"] ?? settings.ws_opts);
    if (booleanValue(options, "v2ray-http-upgrade", "v2ray_http_upgrade") === true) return httpUpgrade(options);
    let path = stringValue(options, "path") ?? stringValue(settings, "ws-path", "ws_path") ?? "/";
    let maxEarlyData = numberValue(options, "max-early-data", "max_early_data");
    let earlyHeader = stringValue(options, "early-data-header-name", "early_data_header_name");
    const queryIndex = path.indexOf("?");
    if (queryIndex >= 0) {
      const params = new URLSearchParams(path.slice(queryIndex + 1));
      const ed = params.get("ed");
      if (ed !== null && /^\d+$/.test(ed)) {
        maxEarlyData ??= Number(ed);
        earlyHeader ??= "Sec-WebSocket-Protocol";
        params.delete("ed");
        const rest = params.toString();
        path = path.slice(0, queryIndex) + (rest ? "?" + rest : "");
      }
    }
    if (maxEarlyData !== undefined && maxEarlyData > 0) earlyHeader ??= "Sec-WebSocket-Protocol";
    const headers = headersValue(options.headers);
    return {
      type: "ws",
      path,
      ...(headers ? { headers } : {}),
      ...(maxEarlyData !== undefined ? { max_early_data: maxEarlyData } : {}),
      ...(earlyHeader ? { early_data_header_name: earlyHeader } : {}),
    };
  }
  if (network === "grpc") {
    const options = asObject(settings["grpc-opts"] ?? settings.grpc_opts);
    if (stringValue(options, "authority")) throw new Error("sing-box 不支持 gRPC authority 参数");
    const mode = String(options["grpc-mode"] ?? settings.mode ?? "").trim().toLowerCase();
    if (booleanValue(options, "multiMode", "multi_mode", "multi-mode") === true || mode === "multi") {
      throw new Error("sing-box 不支持 gRPC multiMode");
    }
    if (mode && mode !== "gun") throw new Error(`sing-box 不支持 gRPC 模式：${mode}`);
    const service = stringValue(options, "grpc-service-name", "service-name", "service_name");
    return { type: "grpc", ...(service ? { service_name: service } : {}) };
  }
  if (network === "http" || network === "h2") {
    const options = asObject(network === "http"
      ? settings["http-opts"] ?? settings.http_opts ?? settings["h2-opts"] ?? settings.h2_opts
      : settings["h2-opts"] ?? settings.h2_opts ?? settings["http-opts"] ?? settings.http_opts);
    const hosts = listValue(options.host);
    const headers: JsonObject = {};
    for (const [key, item] of Object.entries(asObject(options.headers))) {
      const values = Array.isArray(item)
        ? item.filter(child => typeof child === "string" || typeof child === "number").map(String)
        : typeof item === "string" || typeof item === "number" ? [String(item)] : [];
      if (!values.length) continue;
      if (key.toLowerCase() === "host") {
        if (!hosts.length) hosts.push(...values);
        continue;
      }
      headers[key] = values.length === 1 ? values[0] : values;
    }
    const hasH2Options = network === "http" && (settings["h2-opts"] !== undefined || settings.h2_opts !== undefined)
      && settings["http-opts"] === undefined && settings.http_opts === undefined;
    const camouflage = network === "http" && !hasH2Options;
    const method = stringValue(options, "method") ?? (camouflage ? "GET" : undefined);
    return {
      type: "http",
      ...(method ? { method } : {}),
      path: firstValue(options, "path") ?? "/",
      ...(hosts.length ? { host: hosts } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
    };
  }
  if (network === "httpupgrade") {
    const options = asObject(settings["http-upgrade-opts"] ?? settings.http_upgrade_opts ?? settings["ws-opts"] ?? settings.ws_opts);
    return httpUpgrade(options);
  }
  if (network === "quic") return { type: "quic" };
  throw new Error(`sing-box 当前不支持传输类型：${network}`);
}

function requiredString(settings: NodeMap, keys: string[], label: string): string {
  const value = stringValue(settings, ...keys);
  if (!value) throw new Error(`节点缺少 ${label}`);
  return value;
}

function buildWireGuardEndpoint(node: ProxyNode, settings: NodeMap): JsonObject {
  const privateKey = requiredString(settings, ["private-key", "private_key", "privateKey"], "WireGuard 私钥");
  const publicKey = requiredString(settings, ["public-key", "public_key", "publicKey", "peer_public_key"], "WireGuard 公钥");
  const address = listValue(settings.address ?? settings.local_address ?? settings.localAddress);
  const peer: JsonObject = {
    address: node.server,
    port: node.port,
    public_key: publicKey,
    allowed_ips: ["0.0.0.0/0", "::/0"],
  };
  const preSharedKey = stringValue(settings, "pre-shared-key", "pre_shared_key", "preSharedKey");
  if (preSharedKey) peer.pre_shared_key = preSharedKey;
  const reserved = listValue(settings.reserved).map(Number).filter(value => Number.isInteger(value) && value >= 0 && value <= 255);
  if (reserved.length) peer.reserved = reserved;
  return {
    type: "wireguard",
    tag: "proxy",
    private_key: privateKey,
    address: address.length ? address : ["10.0.0.2/32"],
    ...(numberValue(settings, "mtu") ? { mtu: numberValue(settings, "mtu") } : {}),
    ...(numberValue(settings, "workers") ? { workers: numberValue(settings, "workers") } : {}),
    peers: [peer],
  };
}

function buildOutbound(node: ProxyNode, settings: NodeMap): JsonObject {
  const base: JsonObject = {
    server: node.server,
    server_port: node.port,
  };
  const tls = buildTls(settings, false);
  const transport = buildTransport(settings);

  switch (node.protocol) {
    case "socks":
    case "socks5":
    case "socks4":
    case "socks4a": {
      const username = stringValue(settings, "username", "user");
      const password = stringValue(settings, "password");
      return {
        ...base,
        type: "socks",
        tag: "proxy",
        version: node.protocol === "socks4" ? "4" : node.protocol === "socks4a" ? "4a" : "5",
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
      };
    }
    case "ss": {
      const method = requiredString(settings, ["cipher", "method"], "Shadowsocks 加密方式");
      const password = requiredString(settings, ["password"], "Shadowsocks 密码");
      const plugin = stringValue(settings, "plugin");
      const pluginOptions = stringValue(settings, "plugin-opts", "plugin_opts");
      return {
        ...base,
        type: "shadowsocks",
        tag: "proxy",
        method,
        password,
        ...(plugin ? { plugin } : {}),
        ...(pluginOptions ? { plugin_opts: pluginOptions } : {}),
      };
    }
    case "vmess": {
      const uuid = requiredString(settings, ["uuid"], "VMess UUID");
      const alterId = numberValue(settings, "alterId", "alter_id") ?? 0;
      const security = stringValue(settings, "cipher", "security") ?? "auto";
      const packetEncoding = stringValue(settings, "packet-encoding", "packet_encoding");
      return {
        ...base,
        type: "vmess",
        tag: "proxy",
        uuid,
        alter_id: alterId,
        security,
        ...(booleanValue(settings, "global_padding", "global-padding") !== undefined
          ? { global_padding: booleanValue(settings, "global_padding", "global-padding") }
          : {}),
        ...(booleanValue(settings, "authenticated_length", "authenticated-length") !== undefined
          ? { authenticated_length: booleanValue(settings, "authenticated_length", "authenticated-length") }
          : {}),
        ...(packetEncoding ? { packet_encoding: packetEncoding } : {}),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {}),
      };
    }
    case "vless": {
      const uuid = requiredString(settings, ["uuid"], "VLESS UUID");
      const flow = stringValue(settings, "flow");
      if (flow && flow !== "xtls-rprx-vision") throw new Error(`sing-box 不支持 VLESS flow：${flow}`);
      const encryption = stringValue(settings, "encryption");
      if (encryption && encryption.toLowerCase() !== "none") {
        throw new Error("sing-box 不支持 VLESS 加密（encryption）");
      }
      const packetEncoding = stringValue(settings, "packet-encoding", "packet_encoding");
      return {
        ...base,
        type: "vless",
        tag: "proxy",
        uuid,
        ...(flow ? { flow } : {}),
        ...(packetEncoding ? { packet_encoding: packetEncoding } : {}),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {}),
      };
    }
    case "trojan": {
      const password = requiredString(settings, ["password"], "Trojan 密码");
      const forcedTls = settings.tls === false ? undefined : buildTls(settings, true);
      return {
        ...base,
        type: "trojan",
        tag: "proxy",
        password,
        ...(forcedTls ? { tls: forcedTls } : {}),
        ...(transport ? { transport } : {}),
      };
    }
    case "hysteria2": {
      const password = stringValue(settings, "password");
      const obfs = stringValue(settings, "obfs");
      const obfsPassword = stringValue(settings, "obfs-password", "obfs_password");
      const forcedTls = buildTls(settings, true);
      return {
        ...base,
        type: "hysteria2",
        tag: "proxy",
        ...(password ? { password } : {}),
        ...(numberValue(settings, "up_mbps", "up-mbps") ? { up_mbps: numberValue(settings, "up_mbps", "up-mbps") } : {}),
        ...(numberValue(settings, "down_mbps", "down-mbps") ? { down_mbps: numberValue(settings, "down_mbps", "down-mbps") } : {}),
        ...(obfs ? { obfs: { type: obfs, ...(obfsPassword ? { password: obfsPassword } : {}) } } : {}),
        ...(forcedTls ? { tls: forcedTls } : {}),
      };
    }
    case "tuic": {
      const uuid = requiredString(settings, ["uuid"], "TUIC UUID");
      const password = requiredString(settings, ["password"], "TUIC 密码");
      const congestion = stringValue(settings, "congestion_control", "congestion-controller");
      const udpRelayMode = stringValue(settings, "udp_relay_mode", "udp-relay-mode");
      const forcedTls = buildTls(settings, true);
      return {
        ...base,
        type: "tuic",
        tag: "proxy",
        uuid,
        password,
        ...(congestion ? { congestion_control: congestion } : {}),
        ...(udpRelayMode ? { udp_relay_mode: udpRelayMode } : {}),
        ...(booleanValue(settings, "reduce_rtt", "reduce-rtt") !== undefined
          ? { reduce_rtt: booleanValue(settings, "reduce_rtt", "reduce-rtt") }
          : {}),
        ...(forcedTls ? { tls: forcedTls } : {}),
      };
    }
    case "anytls": {
      const password = requiredString(settings, ["password"], "AnyTLS 密码");
      const forcedTls = buildTls(settings, true);
      return {
        ...base,
        type: "anytls",
        tag: "proxy",
        password,
        ...(forcedTls ? { tls: forcedTls } : {}),
      };
    }
    case "naive":
      return {
        ...base, type: "naive", tag: "proxy", tls: buildTls(settings, true),
        username: stringValue(settings, "username"), password: stringValue(settings, "password"),
      };
    case "wireguard":
      throw new Error("wireguard is an endpoint");

    default:
      throw new Error("sing-box 不支持该协议");
  }
}

function warpEndpoint(node: ProxyNode, settings: NodeMap): JsonObject {
  if ((stringValue(settings, "profile") ?? "cloudflare").toLowerCase() !== "cloudflare") {
    throw new Error("sing-box 仅支持 Cloudflare WARP MASQUE");
  }
  for (const key of ["uri", "mtu", "idle_timeout", "idle-timeout", "keep_alive_period", "keep-alive-period", "network_list", "network-list"]) {
    if (settings[key] != null && settings[key] !== "") throw new Error(`sing-box MASQUE 不支持参数：${key}`);
  }
  if (!["auto", "2", "h2"].includes(stringValue(settings, "vhttp") ?? "auto")) throw new Error("WARP 仅支持 HTTP/2");
  const address = [...listValue(settings.ip), ...listValue(settings.ipv6)]
    .map(ip => ip.includes("/") ? ip : ip + (ip.includes(":") ? "/128" : "/32"));
  if (!address.length) throw new Error("MASQUE 缺少客户端 IP");
  const decode = (value: string) => {
    try {
      return atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    } catch {
      throw new Error("MASQUE 密钥不是有效的 Base64");
    }
  };
  const key = decode(requiredString(settings, ["private-key", "private_key", "privateKey"], "MASQUE 私钥"));
  const peer = decode(requiredString(settings, ["public-key", "public_key", "publicKey"], "MASQUE 公钥"));
  const pin = sha256(Uint8Array.from(peer, c => c.charCodeAt(0)));
  const host = stringValue(settings, "host") ?? "cloudflareaccess.com";
  return {
    type: "masque-client", tag: "proxy", server: node.server, server_port: node.port,
    address, on_demand: true, version: 2, http2_connect_mode: "plain", capsule_include_context_id: false,
    path: stringValue(settings, "path") ?? "/",
    headers: { Host: host.includes(":") ? host : host + ":443", "Cf-Connect-Proto": "cf-connect-ip", "Pq-Enabled": "false" },
    tls: {
      enabled: true, server_name: stringValue(settings, "servername", "sni") ?? "www.cloudflare.com",
      alpn: ["h2"], certificate_public_key_sha256: [btoa(String.fromCharCode(...pin))],
      client_key: `-----BEGIN PRIVATE KEY-----\n${btoa(key)}\n-----END PRIVATE KEY-----`,
    },
  };
}

/** Builds the minimal sing-box profile used by the desktop node tester. */
export function buildSingBoxTestProfile(node: ProxyNode): SingBoxTestProfileResult {
  const settings: NodeMap = { ...node.extensions, ...node.settings };
  try {
    if (node.protocol === "masque") return { profile: { endpoint: warpEndpoint(node, settings) } };
    if (node.protocol === "wireguard") {
      return { profile: { endpoint: buildWireGuardEndpoint(node, settings) } };
    }
    return { profile: { outbound: buildOutbound(node, settings) } };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
