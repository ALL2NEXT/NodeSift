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
    node.settings["dialer-proxy"] || node.settings.detour || raw["dialer-proxy"] || raw.detour);
}

// uTLS fingerprints accepted by mihomo v1.19.36.
const MIHOMO_UTLS = new Set([
  "chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq", "random",
  "chrome120", "firefox120", "safari16",
  "chrome_psk", "chrome_psk_shuffle", "chrome_padding_psk_shuffle", "chrome_pq", "chrome_pq_psk",
  "randomized",
]);
const MIHOMO_UTLS_PROTOCOLS = new Set(["vless", "vmess", "trojan", "snell", "anytls"]);
const MIHOMO_NAME_CERT_PROTOCOLS = new Set([
  "vless", "vmess", "trojan", "socks5", "http", "hysteria", "hysteria2", "tuic", "anytls",
  "gost-relay", "trusttunnel",
]);
const MIHOMO_CLIENT_CERT_PROTOCOLS = new Set([
  "vless", "vmess", "trojan", "socks5", "http", "hysteria", "hysteria2", "tuic", "anytls",
]);

const MIHOMO_UNSUPPORTED_PROTOCOLS = new Set(["socks4", "socks4a"]);
const AMNEZIA_PARAMETERS = new Set([
  "version", "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4",
  "i1", "i2", "i3", "i4", "i5", "j1", "j2", "j3", "itime", "id",
  "header_protection_key", "content_padding_addition", "rekey_after_time", "rekey_timeout",
  "reject_after_time", "keepalive_timeout", "max_handshake_attempts", "random_trailers", "disable_cookies",
]);
const WIREGUARD_SPECIAL_IPS = new Set(["quic", "dns", "stun", "sip"]);
const MIHOMO_AMNEZIA_FIELDS = new Set([
  "version", "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4",
  "i1", "i2", "i3", "i4", "i5", "j1", "j2", "j3", "itime",
  "header-protection-key", "content-padding-addition", "rekey-after-time", "rekey-timeout",
  "reject-after-time", "keepalive-timeout", "max-handshake-attempts", "random-trailers", "disable-cookies",
]);

function present(value: unknown): boolean {
  return value !== undefined && value !== null
    && !(typeof value === "string" && value.trim() === "")
    && !(Array.isArray(value) && value.length === 0);
}

function textValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    return text ? text : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function boolish(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : undefined;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(text)) return true;
    if (["false", "0", "no", "off", ""].includes(text)) return false;
  }
  return undefined;
}

function normalizeNetwork(value: unknown): string {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ({
    "": "tcp", raw: "tcp", none: "tcp", tcp: "tcp",
    http: "http", h2: "h2",
    "http-upgrade": "httpupgrade", httpupgrade: "httpupgrade",
    splithttp: "xhttp", "split-http": "xhttp", xhttp: "xhttp",
  } as Record<string, string>)[raw] ?? raw;
}

function vlessNetwork(settings: NodeMap): string {
  let network = normalizeNetwork(settings.network ?? settings.transport);
  if (network === "ws") {
    const ws = record(settings["ws-opts"] ?? settings.ws_opts);
    if (boolish(ws["v2ray-http-upgrade"]) === true || boolish(ws.v2ray_http_upgrade) === true) {
      network = "httpupgrade";
    }
  }
  return network;
}

function tlsActive(settings: NodeMap): boolean {
  const flag = settings.tls;
  const realityPresent = settings["reality-opts"] !== undefined || settings.reality_opts !== undefined
    || String(settings.security ?? "").trim().toLowerCase() === "reality";
  if (flag === false) return realityPresent;
  if (flag === true) return true;
  if (typeof flag === "number") return flag !== 0;
  if (typeof flag === "string") {
    const text = flag.trim().toLowerCase();
    if (["false", "none", "off", "0", "no"].includes(text)) return realityPresent;
    if (["true", "1", "yes", "on", "tls", "reality"].includes(text)) return true;
  }
  const security = String(settings.security ?? "").trim().toLowerCase();
  return security === "tls" || security === "reality" || realityPresent;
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

function validCertPin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const hex = value.replace(/:/g, "").trim();
  return /^[0-9a-fA-F]{64}$/.test(hex) ? hex : undefined;
}

function inlinePem(value: unknown): boolean {
  return typeof value === "string" && value.includes("-----BEGIN ");
}

// Only decide a field when the selected protocol and target define its meaning.
// Other fields still go through the target's encoder and consumption report.
export function targetSemantics(node: ProxyNode, target: ConversionTarget): TargetField[] {
  const fields: TargetField[] = [];
  const s = node.settings;
  const x: NodeMap = { ...node.extensions, ...node.settings };
  const uri = target === "uri";
  const mihomo = target === "mihomo";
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
  if (mihomo && MIHOMO_UNSUPPORTED_PROTOCOLS.has(node.protocol)) {
    loss("type", `Mihomo 不支持 ${node.protocol.toUpperCase()} 出站。`);
  }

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

  if (mihomo) {
    for (const key of ["tfo", "mptcp"]) {
      if (s[key] === undefined) continue;
      if (typeof s[key] !== "boolean") invalid(key, `${key.toUpperCase()} requires a boolean.`);
      else carried(key, "Mihomo supports this dial option.");
    }
    for (const key of ["interface-name", "routing-mark", "ip-version"]) {
      if (!present(x[key])) continue;
      carried(key, "Mihomo supports this dial option.");
    }
  } else if (stream && s.tfo !== undefined) {
    if (typeof s.tfo !== "boolean") invalid("tfo", "TCP Fast Open requires a boolean.");
    else if (!uri) carried("tfo", "Explicit socket option.");
    else if (!s.tfo) omitted("tfo", "Share links do not opt into TCP Fast Open.");
    else loss("tfo", "TCP Fast Open cannot be requested by this share link.");
  }

  if (stream && normalizeNetwork(s.network) === "grpc") {
    const grpc = record(s["grpc-opts"] ?? s.grpc_opts);
    const mode = grpc["grpc-mode"];
    const key = "grpc-opts.grpc-mode";
    if (mode === "gun" && (grpc.multiMode === true || grpc.multi_mode === true || s.mode === "multi")) invalid(key, "Conflicting gRPC modes.");
    else if (mode === "gun") omitted(key, "Single-stream gRPC is the target default.");
    else if (mode === "multi" && !uri) loss(key, "Mihomo 不支持 gRPC multiMode。");
    else if (mode != null) loss(key, "Requested gRPC mode is not reproduced by this target.");
    if (!uri) {
      const multiFlag = grpc.multiMode === true || grpc.multi_mode === true || grpc["multi-mode"] === true;
      const topMulti = String(s.mode ?? "").trim().toLowerCase() === "multi";
      if (mode == null && (multiFlag || topMulti)) loss(key, "Mihomo 不支持 gRPC multiMode。");
      const authority = textValue(grpc.authority ?? x["grpc-opts.authority"]);
      if (authority) loss("grpc-opts.authority", "Mihomo 不支持 gRPC authority 参数。");
    }
  }
  if (stream && ["http", "h2"].includes(String(s.network))) {
    for (const root of ["http-opts", "h2-opts"]) {
      const method = record(s[root]).method;
      if (method == null) continue;
      const field = root + ".method";
      if (root === "http-opts" && method === "GET" && uri) {
        omitted(field, "TCP HTTP camouflage defaults to GET.");
      } else if (mihomo || root === "h2-opts") {
        carried(field, "Mihomo carries the HTTP request method.");
      } else if (root === "http-opts" && method === "GET") {
        omitted(field, "TCP HTTP camouflage defaults to GET.");
      } else loss(field, "The target does not carry this request method.");
    }
  }

  for (const root of ["smux", "brutal-opts"]) {
    const feature = record(s[root]);
    if (feature.enabled === false) {
      for (const key of Object.keys(feature)) add(root + "." + key, "disabled", "not_applicable", "The parent feature is disabled.");
    } else if (feature.enabled === true) {
      if (mihomo && root === "smux") carried(root + ".enabled", "Mihomo supports sing-box compatible multiplexing.");
      else if (mihomo && root === "brutal-opts" && record(s.smux).enabled === true) {
        carried(root + ".enabled", "Mihomo carries TCP Brutal inside smux.");
      } else if (mihomo && root === "brutal-opts") {
        loss(root + ".enabled", "Mihomo 仅在启用 smux 时支持 TCP Brutal。");
      } else loss(root + ".enabled", "This target adapter cannot reproduce the enabled feature.");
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
    else if (mihomo) carried("udp", "Mihomo carries the proxy UDP switch.");
    else if (s.udp === false) loss("udp", "This target cannot disable UDP forwarding on a standalone node.");
  }

  if (mihomo) {
    const fingerprintRaw = textValue(x["client-fingerprint"] ?? x.client_fingerprint ?? x["tls.client-fingerprint"]);
    const fingerprint = fingerprintRaw && fingerprintRaw.toLowerCase() !== "none" ? fingerprintRaw.toLowerCase() : undefined;
    if (fingerprint) {
      if (!MIHOMO_UTLS_PROTOCOLS.has(node.protocol)) {
        loss("client-fingerprint", `Mihomo ${node.protocol.toUpperCase()} 出站不支持 uTLS 指纹。`);
      } else if (MIHOMO_UTLS.has(fingerprint)) {
        carried("client-fingerprint", "Mihomo supports this uTLS fingerprint.");
      } else loss("client-fingerprint", `Mihomo v1.19.36 不支持 uTLS 指纹：${fingerprint}。`);
    }
    const verifyByName = textValue(x.verifyPeerCertByName ?? x.vcn ?? x["stream.tls.verifyPeerCertByName"]);
    if (verifyByName) {
      if (MIHOMO_NAME_CERT_PROTOCOLS.has(node.protocol)) carried("verifyPeerCertByName", "Mihomo maps this to name-cert-verify.");
      else loss("verifyPeerCertByName", `Mihomo ${node.protocol.toUpperCase()} 出站不支持 name-cert-verify。`);
    }
    const insecure = boolish(x["skip-cert-verify"] ?? x.skip_cert_verify ?? x.allowInsecure ?? x.insecure);
    if (insecure !== undefined) carried("skip-cert-verify", "Mihomo carries the TLS certificate verification switch.");
    const pinRaw = textValue(x.fingerprint ?? x.pinSHA256 ?? x.pinnedPeerCertSha256 ?? x.pcs);
    if (pinRaw) {
      if (validCertPin(pinRaw)) carried("fingerprint", "Mihomo pins the server certificate SHA-256.");
      else invalid("fingerprint", "证书指纹必须是 64 位十六进制 SHA-256。");
    }
    if (present(x.certificate_public_key_sha256) || present(x["certificate-public-key-sha256"])) {
      loss("certificate_public_key_sha256", "Mihomo 仅支持服务器证书 SHA-256 指纹，不支持公钥指纹。");
    }
    if (present(x.certificate) || present(x.cert)) {
      if (!MIHOMO_CLIENT_CERT_PROTOCOLS.has(node.protocol)) {
        loss("certificate", `Mihomo ${node.protocol.toUpperCase()} 出站不支持客户端证书。`);
      } else if (inlinePem(x.certificate ?? x.cert)) carried("certificate", "Mihomo accepts inline client certificate PEM.");
      else loss("certificate", "Mihomo 配置中的证书路径会读取本机文件；节点测试仅允许内联 PEM 证书。");
    }
    if (present(x["tls-min-version"]) || present(x["tls-min_version"]) || present(x.min_version) ||
        present(x["tls-max-version"]) || present(x["tls-max_version"]) || present(x.max_version)) {
      loss("tls-version", "Mihomo 节点配置不支持限制 TLS 最低或最高版本。");
    }
    const fragmentRaw = x.fragment ?? x["tls.fragment"];
    const fragment = fragmentState(fragmentRaw);
    const recordRaw = x.record_fragment ?? x["record-fragment"] ?? x.recordFragment
      ?? x["tls.record_fragment"] ?? x["tls.record-fragment"];
    const recordBool = boolish(recordRaw);
    const recordInvalid = recordRaw !== undefined && recordBool === undefined;
    const delayRaw = x.fragment_fallback_delay ?? x["fragment-fallback-delay"]
      ?? x.fragmentFallbackDelay ?? x["tls.fragment_fallback_delay"];
    if (fragment !== "inactive" || recordBool === true || recordInvalid || present(delayRaw)) {
      if (fragment === "invalid") loss("fragment", "不支持的 TLS fragment 参数值。");
      else if (recordInvalid) loss("record_fragment", "record_fragment 必须是布尔值。");
      else loss("fragment", "Mihomo 不支持 TLS fragment、record_fragment 或 fallback delay 参数。");
    }
  }

  // VLESS capabilities are judged against mihomo v1.19.36. Features it cannot
  // carry losslessly make the node unavailable for proxy tests.
  if (vless && !uri) {
    const network = vlessNetwork(x);
    const tlsOn = tlsActive(x);
    const hasH2 = x["h2-opts"] !== undefined || x.h2_opts !== undefined;
    const hasHttp = x["http-opts"] !== undefined || x.http_opts !== undefined;
    const h2Transport = network === "h2" || (network === "http" && hasH2 && !hasHttp);
    const httpCamouflage = network === "http" && !h2Transport;

    if (network === "xhttp") carried("xhttp", "Mihomo supports native XHTTP profiles.");
    if (h2Transport) {
      if (!tlsOn) loss("h2", "Mihomo 的 h2 传输需要启用 TLS。");
      else carried("h2", "Mihomo carries HTTP/2 with TLS.");
    }
    if (httpCamouflage) carried("http-opts", "Mihomo keeps HTTP/1.1 camouflage, including TLS and multiple paths.");
    if (network === "quic") loss("quic", "Mihomo VLESS 不支持 QUIC 传输。");

    const flow = textValue(x.flow);
    if (flow === "xtls-rprx-vision-udp443") {
      loss("flow", "Mihomo 会把该值截断为 xtls-rprx-vision，无法保持 UDP/443 语义。");
    } else if (flow && flow !== "xtls-rprx-vision") {
      invalid("flow", `不支持的 VLESS flow：${flow}。`);
    }

    const encryption = textValue(x.encryption);
    if (encryption && encryption.toLowerCase() !== "none") {
      if (encryption.startsWith("mlkem768x25519plus.")) carried("encryption", "Mihomo supports VLESS encryption.");
      else invalid("encryption", `不支持的 VLESS encryption：${encryption}。`);
    }

    const realityPresent = x["reality-opts"] !== undefined || x.reality_opts !== undefined
      || String(x.security ?? "").trim().toLowerCase() === "reality";
    const reality = record(x["reality-opts"] ?? x.reality_opts);
    if (realityPresent) {
      const publicKey = textValue(reality["public-key"] ?? reality.public_key ?? reality.publicKey);
      if (!publicKey) invalid("reality-opts.public-key", "节点缺少 REALITY 公钥。");
      const spider = textValue(reality["spider-x"] ?? reality.spider_x ?? reality.spiderX ?? reality.spx ?? x["stream.reality.spiderX"]);
      if (spider) loss("reality-opts.spider-x", "Mihomo 不支持 REALITY spiderX 参数。");
      const mldsa = textValue(reality.mldsa65Verify ?? reality["mldsa65-verify"] ?? x["stream.reality.mldsa65Verify"]);
      if (mldsa) loss("reality-opts.mldsa65Verify", "Mihomo 不支持 REALITY mldsa65Verify 参数。");
      const mlkemRaw = reality["support-x25519mlkem768"] ?? reality.support_x25519mlkem768 ?? x["support-x25519mlkem768"];
      if (mlkemRaw !== undefined) {
        if (boolish(mlkemRaw) === undefined) invalid("reality-opts.support-x25519mlkem768", "REALITY support-x25519mlkem768 必须是布尔值。");
        else carried("reality-opts.support-x25519mlkem768", "Mihomo carries the X25519MLKEM768 REALITY switch.");
      }
      const keyShare = reality.key_share ?? reality.keyShare ?? reality["key-share"] ?? x["reality-opts.key_share"];
      if (present(keyShare)) loss("reality-opts.key_share", "Mihomo 不支持 REALITY key_share 参数。");
    }

    const ech = record(x["ech-opts"] ?? x.ech_opts);
    const echEnabled = boolish(ech.enabled ?? ech.enable ?? x.echEnabled);
    const echConfig = textValue(ech.config) ?? textValue(x.echConfigList) ?? textValue(x.ech);
    const echQuery = textValue(ech["query-server-name"] ?? ech.query_server_name ?? x.echQueryServerName);
    const echActive = echEnabled !== false && (echEnabled === true || echConfig !== undefined || echQuery !== undefined);
    if (echActive) {
      if (realityPresent) invalid("ech-opts", "REALITY 与 ECH 不能同时启用。");
      else carried("ech-opts", "Mihomo supports ECH config and query server name.");
    }

  }

  if (stream && normalizeNetwork(s.network) === "xhttp" && !vless) {
    loss("xhttp", "Mihomo 仅为 VLESS 提供 XHTTP 出站。");
  }
  if (mihomo && stream && normalizeNetwork(s.network) === "quic" && !vless) {
    loss("quic", `Mihomo ${node.protocol.toUpperCase()} 不支持 QUIC 传输。`);
  }

  if (mihomo && node.protocol === "wireguard") {
    const specialIp = textValue(s.ip)?.toLowerCase();
    if (specialIp && WIREGUARD_SPECIAL_IPS.has(specialIp)) {
      loss("ip", "Mihomo WireGuard 的 ip 必须为隧道地址，不能使用特殊路由标记。");
    }
    const amnezia = record(s["amnezia-wg-option"]);
    for (const key of Object.keys(amnezia)) {
      if (!MIHOMO_AMNEZIA_FIELDS.has(key)) loss(`amnezia-wg-option.${key}`, `Mihomo 不支持 AmneziaWG 参数：${key}。`);
    }
    for (const key of AMNEZIA_PARAMETERS) {
      if (s[key] === undefined) continue;
      if (amnezia[key] !== undefined && String(amnezia[key]) !== String(s[key])) {
        invalid(key, "Conflicting AmneziaWG parameter aliases.");
      } else if (key === "id") {
        loss("id", "Mihomo v1.19.36 的 AmneziaWG 配置没有 id 参数。");
      } else {
        carried(key, "Mihomo carries this inside amnezia-wg-option.");
      }
    }
  }

  if (mihomo && node.protocol === "masque") {
    const profile = String(s.profile ?? "cloudflare").trim().toLowerCase();
    if (profile !== "cloudflare") loss("profile", "NodeSift 仅支持 Cloudflare WARP MASQUE profile。");
    else carried("profile", "Cloudflare WARP MASQUE maps to Mihomo H2.");
    const vhttp = textValue(s.vhttp)?.toLowerCase() ?? "auto";
    if (!["auto", "2", "h2"].includes(vhttp)) invalid("vhttp", "MASQUE vhttp 仅支持 auto、2 或 h2。");
    else carried("vhttp", "Mihomo uses its H2 MASQUE transport.");
    for (const key of ["idle_timeout", "idle-timeout", "keep_alive_period", "keep-alive-period", "network_list", "network-list"]) {
      if (s[key] != null && s[key] !== "") loss(key, `Mihomo MASQUE 不支持参数：${key}。`);
    }
  }

  return fields;
}

/** Every protocol uses the bundled Mihomo core. */
export function selectProfileTarget(node: ProxyNode): { target: "mihomo"; fields: TargetField[] } {
  return { target: "mihomo", fields: targetSemantics(node, "mihomo") };
}
