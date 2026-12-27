import type { ProxyNode } from "../../shared/model/proxy-node.ts";

type JsonObject = Record<string, unknown>;

export interface MihomoTestProfile {
  proxy: JsonObject;
}

export interface MihomoTestProfileResult {
  profile?: MihomoTestProfile;
  error?: string;
}

const CLIENT_CERT_PROTOCOLS = new Set([
  "vless", "vmess", "trojan", "hysteria", "hysteria2", "tuic", "anytls", "socks5", "http",
]);
const AMNEZIA_KEYS: ReadonlyArray<readonly [source: string, target: string, numeric: boolean]> = [
  ["version", "version", true],
  ["jc", "jc", true], ["jmin", "jmin", true], ["jmax", "jmax", true],
  ["s1", "s1", true], ["s2", "s2", true], ["s3", "s3", true], ["s4", "s4", true],
  ["h1", "h1", false], ["h2", "h2", false], ["h3", "h3", false], ["h4", "h4", false],
  ["i1", "i1", false], ["i2", "i2", false], ["i3", "i3", false], ["i4", "i4", false], ["i5", "i5", false],
  ["j1", "j1", false], ["j2", "j2", false], ["j3", "j3", false], ["itime", "itime", true],
  ["header_protection_key", "header-protection-key", false],
  ["content_padding_addition", "content-padding-addition", false],
  ["rekey_after_time", "rekey-after-time", false],
  ["rekey_timeout", "rekey-timeout", false],
  ["reject_after_time", "reject-after-time", false],
  ["keepalive_timeout", "keepalive-timeout", false],
  ["max_handshake_attempts", "max-handshake-attempts", false],
  ["random_trailers", "random-trailers", false],
  ["disable_cookies", "disable-cookies", false],
];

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
  if (typeof value === "number" && Number.isFinite(value)) return [String(value)];
  return [];
}

function deleteKeys(target: JsonObject, keys: readonly string[]): void {
  for (const key of keys) delete target[key];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function requiredString(value: JsonObject, keys: string[], label: string): string {
  const found = stringValue(value, ...keys);
  if (!found) throw new Error(`节点缺少 ${label}`);
  return found;
}

function decodeBase64Bytes(value: string, label: string): Uint8Array {
  const compact = value.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
    throw new Error(`${label} 不是有效的 Base64`);
  }
  try {
    const binary = atob(compact + "=".repeat((4 - compact.length % 4) % 4));
    return Uint8Array.from(binary, character => character.charCodeAt(0));
  } catch {
    throw new Error(`${label} 不是有效的 Base64`);
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function pemDer(value: string, label: string): string {
  const match = /-----BEGIN [^-]+-----([\s\S]+?)-----END [^-]+-----/.exec(value);
  if (!match) throw new Error(`${label} 不是有效的 PEM`);
  return encodeBase64(decodeBase64Bytes(match[1], label));
}

function derElement(bytes: Uint8Array, offset: number): { tag: number; offset: number; start: number; end: number; next: number } {
  if (offset + 2 > bytes.length) throw new Error("MASQUE 密钥 DER 长度无效");
  const tag = bytes[offset];
  let cursor = offset + 1;
  let length = bytes[cursor++];
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || cursor + count > bytes.length) throw new Error("MASQUE 密钥 DER 长度无效");
    length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + bytes[cursor++];
  }
  const end = cursor + length;
  if (end > bytes.length) throw new Error("MASQUE 密钥 DER 长度无效");
  return { tag, offset, start: cursor, end, next: end };
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function derWrap(tag: number, content: Uint8Array): Uint8Array {
  const length = content.length;
  const header = length < 0x80
    ? Uint8Array.of(tag, length)
    : length < 0x100
      ? Uint8Array.of(tag, 0x81, length)
      : Uint8Array.of(tag, 0x82, length >> 8, length & 0xff);
  return concatBytes([header, content]);
}

// Mihomo expects a SEC1 EC private key, while WARP profiles commonly store a
// PKCS#8 PrivateKeyInfo. Unwrap the nested SEC1 key without changing its
// contents or adding a crypto dependency to the Web Worker.
function normalizeMasquePrivateKey(value: string): string {
  const bytes = value.includes("-----BEGIN ")
    ? decodeBase64Bytes(pemDer(value, "MASQUE 私钥"), "MASQUE 私钥")
    : decodeBase64Bytes(value, "MASQUE 私钥");
  const outer = derElement(bytes, 0);
  if (outer.tag !== 0x30 || outer.next !== bytes.length) throw new Error("MASQUE 私钥不是有效的 DER");
  const version = derElement(bytes, outer.start);
  const second = derElement(bytes, version.next);
  if (second.tag === 0x04) return encodeBase64(bytes);
  if (second.tag !== 0x30) throw new Error("MASQUE 私钥不是有效的 PKCS#8 或 SEC1 密钥");
  const privateKey = derElement(bytes, second.next);
  if (privateKey.tag !== 0x04) throw new Error("MASQUE 私钥缺少 PKCS#8 私钥字段");
  const sec1 = bytes.slice(privateKey.start, privateKey.end);
  const inner = derElement(sec1, 0);
  if (inner.tag !== 0x30 || inner.next !== sec1.length) throw new Error("MASQUE 私钥不是有效的 SEC1 密钥");
  // Some PKCS#8 encoders omit the curve OID from the nested ECPrivateKey.
  // Copy the named-curve OID from AlgorithmIdentifier into [0] parameters.
  const algorithmKeyOid = derElement(bytes, second.start);
  const curveOid = derElement(bytes, algorithmKeyOid.next);
  const curveOidRaw = bytes.slice(curveOid.offset, curveOid.next);
  const parsedInner = derElement(sec1, inner.start);
  const ecPrivateKey = derElement(sec1, parsedInner.next);
  const head = concatBytes([
    sec1.slice(parsedInner.offset, parsedInner.next),
    sec1.slice(ecPrivateKey.offset, ecPrivateKey.next),
  ]);
  const tail: Uint8Array[] = [];
  let hasParameters = false;
  for (let cursor = ecPrivateKey.next; cursor < inner.end;) {
    const child = derElement(sec1, cursor);
    if (child.tag === 0xa0) hasParameters = true;
    tail.push(sec1.slice(child.offset, child.next));
    cursor = child.next;
  }
  if (hasParameters) return encodeBase64(sec1);
  return encodeBase64(derWrap(0x30, concatBytes([head, derWrap(0xa0, curveOidRaw), ...tail])));
}

function normalizeDerBase64(value: string, label: string): string {
  if (value.includes("-----BEGIN ")) return pemDer(value, label);
  return encodeBase64(decodeBase64Bytes(value, label));
}

function singleListValue(value: unknown, label: string): string | undefined {
  const values = listValue(value);
  if (values.length > 1) throw new Error(`Mihomo MASQUE 仅支持单个 ${label}`);
  return values[0];
}

function masqueProfile(node: ProxyNode, settings: JsonObject): JsonObject {
  const profile = stringValue(settings, "profile")?.toLowerCase() ?? "cloudflare";
  if (profile !== "cloudflare") throw new Error("NodeSift 当前仅支持 Cloudflare WARP MASQUE");
  const vhttp = stringValue(settings, "vhttp")?.toLowerCase() ?? "auto";
  if (!["auto", "2", "h2"].includes(vhttp)) throw new Error("MASQUE vhttp 仅支持 auto、2 或 h2");
  const privateKey = normalizeMasquePrivateKey(requiredString(settings, ["private-key", "private_key"], "MASQUE 私钥"));
  const publicKey = normalizeDerBase64(requiredString(settings, ["public-key", "public_key"], "MASQUE 公钥"), "MASQUE 公钥");
  const proxy: JsonObject = {
    name: "proxy",
    type: "masque",
    server: node.server,
    port: node.port,
    "private-key": privateKey,
    "public-key": publicKey,
    network: "h2",
  };
  const ip = singleListValue(settings.ip, "IPv4 地址");
  const ipv6 = singleListValue(settings.ipv6, "IPv6 地址");
  if (ip) proxy.ip = ip;
  if (ipv6) proxy.ipv6 = ipv6;
  if (!ip && !ipv6) throw new Error("MASQUE 缺少客户端 ip 或 ipv6");
  const mtu = numberValue(settings, "mtu");
  if (mtu !== undefined) proxy.mtu = mtu;
  const uri = stringValue(settings, "uri");
  if (uri) proxy.uri = uri;
  const sni = stringValue(settings, "sni", "servername");
  if (sni) proxy.sni = sni;
  const skip = booleanValue(settings, "skip-cert-verify", "skip_cert_verify", "insecure", "allowInsecure");
  if (skip !== undefined) proxy["skip-cert-verify"] = skip;
  const udp = booleanValue(settings, "udp");
  if (udp !== undefined) proxy.udp = udp;
  const ipStack = asObject(settings["ip-stack"] ?? settings.ip_stack);
  if (Object.keys(ipStack).length) proxy["ip-stack"] = clone(ipStack);
  const remoteDns = booleanValue(settings, "remote-dns-resolve", "remote_dns_resolve");
  if (remoteDns !== undefined) proxy["remote-dns-resolve"] = remoteDns;
  const dns = listValue(settings.dns);
  if (dns.length) proxy.dns = dns;
  return proxy;
}

function mihomoType(node: ProxyNode): string {
  if (node.protocol === "socks4" || node.protocol === "socks4a") {
    throw new Error(`Mihomo 不支持 ${node.protocol.toUpperCase()} 出站`);
  }
  return node.protocol === "socks" ? "socks5" : node.protocol;
}

function applyKnownSettings(node: ProxyNode, proxy: JsonObject, settings: JsonObject): void {
  proxy.name = "proxy";
  if (typeof settings.udp === "boolean") proxy.udp = settings.udp;
  if (Array.isArray(settings["network-list"]) && settings["network-list"].length === 1
      && settings["network-list"][0] === "tcp") {
    proxy.udp = false;
  }
  for (const key of ["tfo", "mptcp"]) {
    if (typeof settings[key] === "boolean") proxy[key] = settings[key];
  }
  for (const [source, target] of [["interface_name", "interface-name"], ["routing_mark", "routing-mark"], ["ip_version", "ip-version"]] as const) {
    const value = settings[target] ?? settings[source];
    if (value !== undefined && value !== null && value !== "") proxy[target] = value;
  }
  const verifyByName = stringValue(settings, "verifyPeerCertByName", "verify_peer_cert_by_name", "vcn", "stream.tls.verifyPeerCertByName");
  if (verifyByName) proxy["name-cert-verify"] = verifyByName;
  const packet = stringValue(settings, "packet-encoding", "packet_encoding");
  const xudp = booleanValue(settings, "xudp");
  if (packet) proxy["packet-encoding"] = packet;
  else if (xudp === true) proxy["packet-encoding"] = "xudp";

  const fingerprint = stringValue(settings, "client-fingerprint", "client_fingerprint", "tls.client-fingerprint");
  if (fingerprint && fingerprint.toLowerCase() !== "none") proxy["client-fingerprint"] = fingerprint;
  const certPin = stringValue(settings, "fingerprint", "pinSHA256", "pinnedPeerCertSha256", "pcs");
  if (certPin) proxy.fingerprint = certPin;
  const skip = booleanValue(settings, "skip-cert-verify", "skip_cert_verify", "allowInsecure", "insecure");
  if (skip !== undefined) proxy["skip-cert-verify"] = skip;

  const reality = asObject(settings["reality-opts"] ?? settings.reality_opts);
  const mergedReality = { ...asObject(proxy["reality-opts"]) };
  for (const [source, target] of [["public-key", "public-key"], ["public_key", "public-key"], ["publicKey", "public-key"],
    ["short-id", "short-id"], ["short_id", "short-id"], ["shortId", "short-id"]]) {
    if (reality[source] !== undefined) mergedReality[target] = reality[source];
  }
  const supportMlkem = booleanOf(reality["support-x25519mlkem768"] ?? reality.support_x25519mlkem768 ?? settings["support-x25519mlkem768"]);
  if (supportMlkem !== undefined) mergedReality["support-x25519mlkem768"] = supportMlkem;
  if (Object.keys(mergedReality).length) proxy["reality-opts"] = mergedReality;

  const ech = asObject(settings["ech-opts"] ?? settings.ech_opts);
  const echEnabled = booleanOf(ech.enabled ?? ech.enable ?? settings.echEnabled);
  const echConfig = stringValue(ech, "config") ?? stringValue(settings, "echConfigList", "ech");
  const echQuery = stringValue(ech, "query-server-name", "query_server_name", "query-server-name") ?? stringValue(settings, "echQueryServerName");
  if (echEnabled !== undefined || echConfig || echQuery) {
    proxy["ech-opts"] = {
      ...asObject(proxy["ech-opts"]),
      ...(echEnabled !== undefined ? { enable: echEnabled } : {}),
      ...(echConfig ? { config: echConfig } : {}),
      ...(echQuery ? { "query-server-name": echQuery } : {}),
    };
  }

  if (CLIENT_CERT_PROTOCOLS.has(node.protocol)) {
    const certificate = settings.certificate ?? settings.cert;
    if (typeof certificate === "string" && certificate.includes("-----BEGIN ")) proxy.certificate = certificate;
    const privateKey = settings["private-key"] ?? settings.private_key;
    if (typeof privateKey === "string" && privateKey.includes("-----BEGIN ")) proxy["private-key"] = privateKey;
  }

  const smux = asObject(settings.smux);
  if (Object.keys(smux).length) {
    const nested = clone(smux);
    const brutal = asObject(settings["brutal-opts"] ?? settings.brutal_opts);
    if (nested.enabled === true && Object.keys(brutal).length) nested["brutal-opts"] = clone(brutal);
    proxy.smux = nested;
  }

  if (node.protocol === "wireguard") {
    const existing = asObject(proxy["amnezia-wg-option"] ?? settings["amnezia-wg-option"]);
    const amnezia: JsonObject = clone(existing);
    for (const [source, target, numeric] of AMNEZIA_KEYS) {
      if (settings[source] === undefined || settings[source] === null || settings[source] === "") continue;
      if (numeric) {
        const parsed = Number(settings[source]);
        if (!Number.isFinite(parsed)) throw new Error(`AmneziaWG 参数 ${source} 必须是数字`);
        amnezia[target] = parsed;
      } else {
        amnezia[target] = settings[source];
      }
    }
    if (Object.keys(amnezia).length) proxy["amnezia-wg-option"] = amnezia;
    for (const [source] of AMNEZIA_KEYS) delete proxy[source];
    if (proxy.ip === undefined && proxy.ipv6 === undefined) proxy.ip = "10.0.0.2/32";
  }
}

function moveAlias(target: JsonObject, from: string, to: string): void {
  if (target[from] !== undefined && target[to] === undefined) target[to] = target[from];
  delete target[from];
}

function fallbackProxy(node: ProxyNode, settings: JsonObject): JsonObject {
  const proxy: JsonObject = { ...settings };
  deleteKeys(proxy, ["name", "type", "server", "port", "profile"]);
  proxy.name = "proxy";
  proxy.type = mihomoType(node);
  proxy.server = node.server;
  proxy.port = node.port;
  if (node.protocol === "ss" && proxy.cipher === undefined && proxy.method !== undefined) proxy.cipher = proxy.method;
  if (node.protocol === "naive" && proxy.username === undefined && proxy.user !== undefined) proxy.username = proxy.user;
  if (node.protocol === "hysteria2" && proxy.password === undefined) proxy.password = proxy.auth ?? proxy["auth-str"];
  if (node.protocol === "tuic") {
    moveAlias(proxy, "congestion_control", "congestion-controller");
    moveAlias(proxy, "udp_relay_mode", "udp-relay-mode");
    moveAlias(proxy, "reduce_rtt", "reduce-rtt");
  }
  moveAlias(proxy, "private_key", "private-key");
  moveAlias(proxy, "public_key", "public-key");
  moveAlias(proxy, "pre_shared_key", "pre-shared-key");
  moveAlias(proxy, "alter_id", "alterId");
  moveAlias(proxy, "skip_cert_verify", "skip-cert-verify");
  moveAlias(proxy, "client_fingerprint", "client-fingerprint");
  moveAlias(proxy, "reality_opts", "reality-opts");
  moveAlias(proxy, "ech_opts", "ech-opts");
  if (node.protocol === "vless" || node.protocol === "vmess") {
    if (proxy.servername === undefined && proxy.sni !== undefined) proxy.servername = proxy.sni;
    delete proxy.sni;
  } else if (proxy.sni === undefined && proxy.servername !== undefined) {
    proxy.sni = proxy.servername;
    delete proxy.servername;
  }
  if (proxy.network === "httpupgrade" || proxy["http-upgrade-opts"] !== undefined) {
    const options = asObject(proxy["http-upgrade-opts"] ?? proxy["ws-opts"]);
    proxy.network = "ws";
    proxy["ws-opts"] = {
      path: options.path ?? "/",
      ...(options.host ? { headers: { Host: options.host } } : {}),
      ...(options.headers ? { headers: { ...(options.host ? { Host: options.host } : {}), ...asObject(options.headers) } } : {}),
      "v2ray-http-upgrade": true,
    };
    delete proxy["http-upgrade-opts"];
  }
  if (node.protocol === "wireguard") {
    const addresses = listValue(settings.address ?? settings.local_address);
    if (proxy.ip === undefined) proxy.ip = addresses.find(address => !address.includes(":"));
    if (proxy.ipv6 === undefined) proxy.ipv6 = addresses.find(address => address.includes(":"));
    delete proxy.address;
    delete proxy.local_address;
  }
  return proxy;
}

/** Builds the minimal Mihomo proxy used by the desktop node tester. */
export function buildMihomoTestProfile(node: ProxyNode): MihomoTestProfileResult {
  const settings: JsonObject = { ...node.extensions, ...node.settings };
  try {
    if (node.protocol === "masque") return { profile: { proxy: masqueProfile(node, settings) } };
    if (node.protocol === "socks4" || node.protocol === "socks4a") {
      throw new Error(`Mihomo 不支持 ${node.protocol.toUpperCase()} 出站`);
    }
    const proxy = node.submorph?.proxy
      ? clone(node.submorph.proxy)
      : fallbackProxy(node, settings);
    applyKnownSettings(node, proxy, settings);
    return { profile: { proxy } };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
