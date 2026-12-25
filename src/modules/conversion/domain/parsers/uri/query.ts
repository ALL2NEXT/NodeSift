import type { NodeMap } from "../../../../../shared/model/proxy-node.ts";

export function boolValue(value: string | null | undefined): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  const token = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(token)) return true;
  if (["false", "0", "no", "off"].includes(token)) return false;
  return undefined;
}

export function listValue(value: string | null | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value.split(",").map(item => item.trim()).filter(Boolean);
  return items.length ? items : undefined;
}

export function set(target: NodeMap, key: string, value: unknown) {
  if (value === undefined || value === null || value === "") return;
  target[key] = value;
}

function parseJson(value: string | null): unknown {
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return value; }
}

function isRecord(value: unknown): value is NodeMap {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const URI_QUERY_KEYS = new Set([
  "security", "sni", "serverName", "alpn", "fp", "allowInsecure", "insecure", "pbk", "sid", "key_share", "ech",
  "support-x25519mlkem768", "mode",
  "echEnabled", "echConfigList", "echQueryServerName", "certificate", "fragment", "fragment_fallback_delay",
  "record_fragment", "pinSHA256", "certificate_public_key_sha256", "minVersion", "maxVersion", "type", "path",
  "host", "serviceName", "ed", "eh", "xhttpOptions", "extra", "flow", "encryption", "packetEncoding", "packet_encoding", "xudp", "udp",
  "headerType", "header_type", "spx",
  "ports", "mport", "obfs", "obfs-password", "hopInterval", "idle_session_check_interval", "idle_session_timeout",
  "min_idle_session", "max_idle_session", "congestion_control", "udp_relay_mode", "reduce_rtt", "publickey",
  "presharedkey", "address", "mtu", "reserved", "persistent_keepalive_interval", "jc", "jmin", "jmax", "s1",
  "s2", "s3", "s4", "h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5", "id",
  "header_protection_key", "content_padding_addition", "rekey_after_time", "rekey_timeout", "reject_after_time",
  "keepalive_timeout", "max_handshake_attempts", "random_trailers", "disable_cookies", "profile", "vhttp", "ip",
  "ipv6", "uri", "idle_timeout", "keep_alive_period", "network_list",
]);

export function unknownQueryFields(query: URLSearchParams): NodeMap {
  const extensions: NodeMap = Object.create(null);
  for (const key of new Set([...query.keys()])) {
    if (URI_QUERY_KEYS.has(key)) continue;
    const values = query.getAll(key);
    extensions[key] = values.length > 1 ? values : values[0];
  }
  return extensions;
}

export function transportSettings(settings: NodeMap, query: URLSearchParams) {
  const rawNetwork = query.get("type")?.toLowerCase();
  const network = rawNetwork === "splithttp" || rawNetwork === "split-http" ? "xhttp" : rawNetwork;
  if (!network) return;
  settings.network = network;
  const path = query.get("path") ?? undefined;
  const host = query.get("host") ?? undefined;
  const serviceName = query.get("serviceName") ?? undefined;
  if (network === "tcp" && query.get("headerType") === "http") {
    settings.network = "http";
    settings["http-opts"] = { method: "GET", path: path?.split(",") ?? ["/"], ...(host ? { host: host.split(",") } : {}) };
  } else if (network === "ws") {
    settings["ws-opts"] = {
      path: path || "/",
      ...(host ? { headers: { Host: host } } : {}),
      ...(query.get("ed") ? { "max-early-data": Number(query.get("ed")) } : {}),
      ...(query.get("eh") ? { "early-data-header-name": query.get("eh") } : {}),
    };
  } else if (network === "grpc") {
    settings["grpc-opts"] = {
      ...(serviceName ? { "grpc-service-name": serviceName } : {}),
      ...(query.has("mode") ? { "grpc-mode": query.get("mode") } : {}),
    };
  } else if (network === "http") {
    settings["h2-opts"] = {
      path: path ? [path] : ["/"],
      ...(host ? { host: host.split(",") } : {}),
    };
  } else if (network === "httpupgrade") {
    settings["http-upgrade-opts"] = { path: path || "/", ...(host ? { host } : {}) };
  } else if (network === "xhttp") {
    const parsedOptions = parseJson(query.get("xhttpOptions"));
    const options = isRecord(parsedOptions) ? { ...(path ? { path } : {}), ...(host ? { host } : {}), ...parsedOptions } : parsedOptions === undefined ? {
      ...(path ? { path } : {}),
      ...(host ? { host } : {}),
    } : parsedOptions;
    if (isRecord(options) && query.has("mode") && options.mode === undefined) options.mode = query.get("mode");
    if (isRecord(options) && query.has("extra") && options.extra === undefined) options.extra = parseJson(query.get("extra"));
    settings["xhttp-opts"] = options;
  }
}

function applyTlsQuerySettings(settings: NodeMap, query: URLSearchParams, protocol: string) {
  const security = query.get("security")?.toLowerCase();
  if (security === "tls" || security === "reality") settings.tls = true;
  set(settings, "servername", query.get("sni") ?? query.get("serverName") ?? undefined);
  set(settings, "alpn", listValue(query.get("alpn")));
  set(settings, "client-fingerprint", query.get("fp") ?? undefined);
  const insecure = boolValue(query.get("allowInsecure") ?? query.get("insecure"));
  if (insecure !== undefined) settings["skip-cert-verify"] = insecure;
  if (security === "reality") {
    const supportMlkem = protocol === "vless" ? boolValue(query.get("support-x25519mlkem768")) : undefined;
    settings["reality-opts"] = {
      ...(query.get("pbk") ? { "public-key": query.get("pbk") } : {}),
      ...(query.get("sid") ? { "short-id": query.get("sid") } : {}),
      ...(query.get("key_share") ? { key_share: query.get("key_share") } : {}),
      ...(query.get("spx") ? { "spider-x": query.get("spx") } : {}),
      ...(supportMlkem !== undefined ? { "support-x25519mlkem768": supportMlkem } : {}),
    };
  }
  for (const [source, target] of [
    ["certificate", "certificate"],
    ["fragment", "fragment"],
    ["fragment_fallback_delay", "fragment_fallback_delay"],
    ["record_fragment", "record_fragment"],
    ["pinSHA256", "fingerprint"],
    ["certificate_public_key_sha256", "certificate_public_key_sha256"],
    ["minVersion", "tls-min-version"],
    ["maxVersion", "tls-max-version"],
  ]) {
    const value = query.get(source);
    if (value !== null) set(settings, target, value);
  }
  const ech: NodeMap = {};
  const echEnabled = boolValue(query.get("echEnabled")) ?? (query.has("ech") ? true : undefined);
  if (echEnabled !== undefined) ech.enabled = echEnabled;
  set(ech, "config", query.get("ech") ?? query.get("echConfigList") ?? undefined);
  set(ech, "query-server-name", query.get("echQueryServerName") ?? undefined);
  if (Object.keys(ech).length) settings["ech-opts"] = ech;
}

export function applyCommonQuerySettings(settings: NodeMap, query: URLSearchParams, protocol: string) {
  applyTlsQuerySettings(settings, query, protocol);
  transportSettings(settings, query);
  for (const key of ["xudp", "udp"]) {
    if (query.has(key)) settings[key] = boolValue(query.get(key)) ?? query.get(key);
  }
  set(settings, "flow", query.get("flow") ?? undefined);
  set(settings, "encryption", query.get("encryption") ?? undefined);
  set(settings, "packet-encoding", query.get("packetEncoding") ?? query.get("packet_encoding") ?? undefined);
  set(settings, "headerType", query.get("headerType") ?? query.get("header_type") ?? undefined);
}
