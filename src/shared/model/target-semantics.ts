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

// uTLS fingerprints accepted by the pinned sing-box 1.15.0-beta.4 and
// Xray-core 26.10.21 builds. Xray additionally accepts its historical
// `hello*` names.
const SING_BOX_UTLS = new Set([
  "chrome", "firefox", "edge", "safari", "360", "qq", "ios", "android", "random", "randomized",
  "chrome_psk", "chrome_psk_shuffle", "chrome_padding_psk_shuffle", "chrome_pq", "chrome_pq_psk",
]);
const XRAY_UTLS = new Set([
  "chrome", "firefox", "edge", "safari", "360", "qq", "ios", "android", "random", "randomized",
  "randomizednoalpn", "unsafe",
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

function utlsSupportedByXray(fingerprint: string): boolean {
  return XRAY_UTLS.has(fingerprint) || fingerprint.startsWith("hello");
}

// Only decide a field when the selected protocol and target define its meaning.
// Other fields still go through the target's encoder and consumption report.
export function targetSemantics(node: ProxyNode, target: ConversionTarget): TargetField[] {
  const fields: TargetField[] = [];
  const s = node.settings;
  const x: NodeMap = { ...node.extensions, ...node.settings };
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
  if (stream && normalizeNetwork(s.network) === "grpc") {
    const grpc = record(s["grpc-opts"] ?? s.grpc_opts);
    const mode = grpc["grpc-mode"];
    const key = "grpc-opts.grpc-mode";
    if (mode === "gun" && (grpc.multiMode === true || grpc.multi_mode === true || s.mode === "multi")) invalid(key, "Conflicting gRPC modes.");
    else if (mode === "gun") omitted(key, "Single-stream gRPC is the target default.");
    else if (mode === "multi" && xray) carried(key, "Xray gRPC multiMode.");
    else if (mode === "multi" && !uri) loss(key, "sing-box 不支持 gRPC multiMode，需要 Xray-core。");
    else if (mode != null) loss(key, "Requested gRPC mode is not reproduced by this target.");
    if (!uri) {
      const multiFlag = grpc.multiMode === true || grpc.multi_mode === true || grpc["multi-mode"] === true;
      const topMulti = String(s.mode ?? "").trim().toLowerCase() === "multi";
      if (mode == null && (multiFlag || topMulti)) {
        if (xray) carried(key, "Xray gRPC multiMode.");
        else loss(key, "sing-box 不支持 gRPC multiMode，需要 Xray-core。");
      }
      const authority = textValue(grpc.authority ?? x["grpc-opts.authority"]);
      if (authority) {
        if (xray) carried("grpc-opts.authority", "Xray gRPC authority.");
        else loss("grpc-opts.authority", "sing-box 不支持 gRPC authority 参数，需要 Xray-core。");
      }
    }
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
      if (target === "sing-box" && ["vless", "vmess", "trojan", "ss", "socks5", "tuic", "hysteria2"].includes(node.protocol)) {
        carried("udp", "Restrict outbound networks to TCP.");
      } else loss("udp", "This target cannot disable UDP forwarding on a standalone node.");
    }
  }

  // VLESS core capabilities are judged against the pinned sing-box
  // 1.15.0-beta.4 and Xray-core 26.10.21 implementations. A field blocked on
  // sing-box makes profile selection fall back to Xray; fields blocked on the
  // fallback target still surface as errors instead of being dropped.
  if (vless && !uri) {
    const network = vlessNetwork(x);
    const tlsOn = tlsActive(x);
    const hasH2 = x["h2-opts"] !== undefined || x.h2_opts !== undefined;
    const hasHttp = x["http-opts"] !== undefined || x.http_opts !== undefined;
    const h2Transport = network === "h2" || (network === "http" && hasH2 && !hasHttp);
    const httpCamouflage = network === "http" && !h2Transport;

    if (network === "xhttp") {
      if (target === "sing-box") loss("xhttp", "sing-box 1.15.0-beta.4 不支持 VLESS XHTTP 传输，需要 Xray-core。");
      else carried("xhttp", "Xray 支持 VLESS XHTTP 传输。");
    }

    if (h2Transport) {
      if (target === "xray") loss("h2", "Xray 已移除 HTTP/2 传输，无法承载 VLESS HTTP/2。");
      else if (!tlsOn) loss("h2", "sing-box 仅在启用 TLS 时将 HTTP 传输作为 HTTP/2 使用，无法承载明文 HTTP/2。");
      else carried("h2", "sing-box 在 TLS 下使用 HTTP/2 传输。");
    }

    if (httpCamouflage && target === "sing-box") {
      const options = record(x["http-opts"] ?? x.http_opts);
      const paths = Array.isArray(options.path) ? options.path : options.path != null ? [options.path] : [];
      if (tlsOn) {
        loss("http-opts", "sing-box 的 HTTP 传输在启用 TLS 时使用 HTTP/2，无法保持 HTTP/1.1 头部伪装，需要 Xray-core。");
      } else if (paths.length > 1) {
        loss("http-opts.path", "sing-box HTTP 传输只支持单个路径，多个路径需要 Xray-core。");
      }
    }

    if (network === "quic") {
      if (target === "xray") loss("quic", "Xray 已移除 QUIC 传输，无法承载 VLESS QUIC。");
      else if (!tlsOn) loss("quic", "sing-box 的 QUIC 传输需要启用 TLS。");
      else carried("quic", "sing-box 支持 QUIC 传输。");
    }

    const flow = textValue(x.flow);
    if (flow && flow !== "xtls-rprx-vision") {
      if (flow === "xtls-rprx-vision-udp443") {
        if (target === "sing-box") loss("flow", "sing-box 1.15.0-beta.4 不支持 VLESS flow：xtls-rprx-vision-udp443，需要 Xray-core。");
        else carried("flow", "Xray 支持 xtls-rprx-vision-udp443。");
      } else {
        invalid("flow", `不支持的 VLESS flow：${flow}。`);
      }
    }

    const encryption = textValue(x.encryption);
    if (encryption && encryption.toLowerCase() !== "none") {
      if (target === "sing-box") loss("encryption", "sing-box 1.15.0-beta.4 不支持 VLESS 加密（encryption），需要 Xray-core。");
      else carried("encryption", "Xray 支持 VLESS 加密。");
    }

    const fingerprintRaw = textValue(x["client-fingerprint"] ?? x.client_fingerprint ?? x["tls.client-fingerprint"]);
    const fingerprint = fingerprintRaw && fingerprintRaw.toLowerCase() !== "none" ? fingerprintRaw.toLowerCase() : undefined;
    if (fingerprint) {
      if (target === "sing-box" && !SING_BOX_UTLS.has(fingerprint)) {
        loss("client-fingerprint", `sing-box 1.15.0-beta.4 不支持 uTLS 指纹：${fingerprint}。`);
      } else if (target === "xray" && !utlsSupportedByXray(fingerprint)) {
        loss("client-fingerprint", `Xray 不支持 uTLS 指纹：${fingerprint}。`);
      }
    }

    const verifyByName = textValue(x.verifyPeerCertByName ?? x.vcn ?? x["stream.tls.verifyPeerCertByName"]);
    if (verifyByName) {
      if (target === "sing-box") loss("verifyPeerCertByName", "sing-box 不支持 verifyPeerCertByName 证书校验，需要 Xray-core。");
      else carried("verifyPeerCertByName", "Xray 支持 verifyPeerCertByName 证书校验。");
    }

    const pinRaw = textValue(x.fingerprint ?? x.pinSHA256 ?? x.pinnedPeerCertSha256 ?? x.pcs);
    const pinHex = validCertPin(pinRaw);
    if (pinRaw) {
      if (!pinHex) invalid("fingerprint", "证书指纹必须是 64 位十六进制 SHA-256。");
      else carried("fingerprint", target === "xray" ? "Xray 固定服务器证书 SHA-256。" : "sing-box 固定服务器证书 SHA-256。");
    }

    const publicKeyPin = ["certificate_public_key_sha256", "certificate-public-key-sha256"].some(key => present(x[key]));
    if (publicKeyPin) {
      if (target === "sing-box") carried("certificate_public_key_sha256", "sing-box 固定服务器公钥 SHA-256。");
      else loss("certificate_public_key_sha256", "Xray 测试配置不支持公钥指纹校验（certificate_public_key_sha256）。");
    }
    if (present(x.certificate) || present(x.cert)) {
      loss("certificate", "代理测试配置暂不支持自定义证书参数（certificate）。");
    }

    const insecure = boolish(x["skip-cert-verify"] ?? x.skip_cert_verify ?? x.allowInsecure ?? x.insecure);
    if (insecure === true) {
      if (target === "sing-box") carried("skip-cert-verify", "sing-box 支持跳过 TLS 证书校验。");
      else if (!pinHex && !verifyByName) loss("skip-cert-verify", "Xray 已移除跳过证书验证，请提供证书指纹或验证名称。");
      else carried("skip-cert-verify", "Xray 通过证书指纹或名称校验替代跳过证书验证。");
    }

    const realityPresent = x["reality-opts"] !== undefined || x.reality_opts !== undefined
      || String(x.security ?? "").trim().toLowerCase() === "reality";
    const reality = record(x["reality-opts"] ?? x.reality_opts);
    if (realityPresent) {
      const publicKey = textValue(reality["public-key"] ?? reality.public_key ?? reality.publicKey);
      if (!publicKey) invalid("reality-opts.public-key", "节点缺少 REALITY 公钥。");
      const spider = textValue(reality["spider-x"] ?? reality.spider_x ?? reality.spiderX ?? reality.spx ?? x["stream.reality.spiderX"]);
      if (spider) {
        if (target === "sing-box") loss("reality-opts.spider-x", "sing-box 不支持 REALITY spiderX 参数，需要 Xray-core。");
        else carried("reality-opts.spider-x", "Xray 支持 REALITY spiderX。");
      }
      const mldsa = textValue(reality.mldsa65Verify ?? reality["mldsa65-verify"] ?? x["stream.reality.mldsa65Verify"]);
      if (mldsa) {
        if (target === "sing-box") loss("reality-opts.mldsa65Verify", "sing-box 不支持 REALITY mldsa65Verify 参数，需要 Xray-core。");
        else carried("reality-opts.mldsa65Verify", "Xray 支持 REALITY mldsa65Verify。");
      }
      const mlkemRaw = reality["support-x25519mlkem768"] ?? reality.support_x25519mlkem768 ?? x["support-x25519mlkem768"];
      if (mlkemRaw !== undefined) {
        const enabled = boolish(mlkemRaw);
        if (enabled === undefined) invalid("reality-opts.support-x25519mlkem768", "REALITY support-x25519mlkem768 必须是布尔值。");
        else if (target === "sing-box") loss("reality-opts.support-x25519mlkem768", "sing-box 不支持 REALITY support-x25519mlkem768 开关，需要 Xray-core。");
        else if (enabled) carried("reality-opts.support-x25519mlkem768", "Xray 在指纹支持混合密钥协商时启用该能力。");
        else loss("reality-opts.support-x25519mlkem768", "Xray 无法按节点设置禁用 REALITY support-x25519mlkem768。");
      }
      if (target === "xray") {
        const realityNetwork = httpCamouflage ? "tcp" : network;
        if (!["tcp", "xhttp", "grpc"].includes(realityNetwork)) {
          loss("reality-opts", `Xray REALITY 仅支持 RAW、XHTTP 和 gRPC 传输，不支持 ${network}。`);
        }
      }
    }

    const ech = record(x["ech-opts"] ?? x.ech_opts);
    const echEnabled = boolish(ech.enabled ?? ech.enable ?? x.echEnabled);
    const echConfig = textValue(ech.config) ?? textValue(x.echConfigList) ?? textValue(x.ech);
    const echQuery = textValue(ech["query-server-name"] ?? ech.query_server_name ?? x.echQueryServerName);
    const echActive = echEnabled !== false && (echEnabled === true || echConfig !== undefined || echQuery !== undefined);
    if (echActive) {
      if (realityPresent) invalid("ech-opts", "REALITY 与 ECH 不能同时启用。");
      if (target === "sing-box") carried("ech-opts", "sing-box 支持 ECH 配置与查询域名。");
      else if (!echConfig) loss("ech-opts", "Xray ECH 需要明确的 ECHConfigList，不支持仅指定查询域名。");
      else if (echQuery) loss("ech-opts.query-server-name", "Xray 不支持 ECH query-server-name 参数。");
      else carried("ech-opts", "Xray 支持 ECHConfigList。");
    }

    const fragmentRaw = x.fragment ?? x["tls.fragment"];
    const fragment = fragmentState(fragmentRaw);
    const recordRaw = x.record_fragment ?? x["record-fragment"] ?? x.recordFragment ?? x["tls.record_fragment"] ?? x["tls.record-fragment"];
    const recordBool = boolish(recordRaw);
    const recordInvalid = recordRaw !== undefined && recordBool === undefined;
    const recordOn = recordBool === true;
    const delayRaw = x.fragment_fallback_delay ?? x["fragment-fallback-delay"] ?? x.fragmentFallbackDelay ?? x["tls.fragment_fallback_delay"];
    const delayPresent = delayRaw !== undefined && delayRaw !== null && String(delayRaw).trim() !== "";
    if (fragment !== "inactive" || recordOn || recordInvalid || delayPresent) {
      if (target === "sing-box") {
        if (fragment === "invalid") loss("fragment", "不支持的 TLS fragment 参数值。");
        else if (recordInvalid) loss("record_fragment", "record_fragment 必须是布尔值。");
        else if (fragment === "active" && recordOn) loss("record_fragment", "sing-box 不支持同时启用 TLS fragment 与 record_fragment。");
        else carried("fragment", "sing-box 1.15.0-beta.4 支持 TLS 分片参数。");
      } else {
        const field = fragment === "active" || fragment === "invalid" ? "fragment" : recordOn || recordInvalid ? "record_fragment" : "fragment_fallback_delay";
        loss(field, `Xray 测试配置不支持 TLS 扩展参数：${field}。`);
      }
    }
  }
  return fields;
}

/** VLESS prefers sing-box; other protocols always use sing-box. */
export function selectProfileTarget(node: ProxyNode): { target: "sing-box" | "xray"; fields: TargetField[] } {
  const singBox = targetSemantics(node, "sing-box");
  if (node.protocol !== "vless") return { target: "sing-box", fields: singBox };
  const blocked = (fields: TargetField[]) =>
    fields.some(field => field.category === "invalid" || field.category === "semantic_loss");
  if (!blocked(singBox)) return { target: "sing-box", fields: singBox };
  return { target: "xray", fields: targetSemantics(node, "xray") };
}
