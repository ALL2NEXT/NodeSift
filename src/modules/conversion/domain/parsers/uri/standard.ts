import { diagnostic, type Diagnostic } from "../../../../../shared/model/diagnostic.ts";
import { createProxyNode, normalizeProtocol, type NodeMap, type NodeSource } from "../../../../../shared/model/proxy-node.ts";

import { decode, numberPort, uriDiagnosticContext, type UriParseResult } from "./helpers.ts";
import { applyCommonQuerySettings, boolValue, listValue, set, unknownQueryFields } from "./query.ts";

export function parseStandard(uri: string, source: NodeSource, ordinal: number): UriParseResult {
  const scheme = uri.slice(0, uri.indexOf(":")).toLowerCase();
  const diagnostics: Diagnostic[] = [];
  if (scheme === "http" || scheme === "https") return { node: null, diagnostics, ignored: true };
  let url: URL;
  try { url = new URL(uri); }
  catch {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "invalid_uri", "error", "Proxy URI is invalid."));
    return { node: null, diagnostics };
  }
  const protocol = normalizeProtocol(scheme);
  if (!protocol) {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "unsupported_protocol", "warning", `Unsupported proxy protocol: ${scheme}.`, "protocol"));
    return { node: null, diagnostics };
  }
  const server = url.hostname.replace(/^\[|\]$/g, "");
  const defaultPort = scheme.startsWith("socks") ? 1080 : scheme === "wireguard" ? 51820 : 443;
  const port = numberPort(url.port || defaultPort);
  if (!server || port === null) {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "invalid_endpoint", "error", "Proxy endpoint is missing a server or valid port."));
    return { node: null, diagnostics };
  }
  const settings: NodeMap = {};
  let username = decode(url.username);
  let password = decode(url.password);
  if (!password && ["socks", "socks5", "socks4", "socks4a", "tuic", "naive"].includes(protocol)) {
    const separator = username.indexOf(":");
    if (separator >= 0) {
      password = username.slice(separator + 1);
      username = username.slice(0, separator);
    }
  }
  if (protocol === "vless") settings.uuid = username;
  if (protocol === "trojan" || protocol === "hysteria2" || protocol === "anytls") settings.password = username || password;
  if (protocol === "tuic") { settings.uuid = username; settings.password = password; }
  if (protocol === "naive") { settings.username = username; settings.password = password; }
  if (protocol === "wireguard") settings["private-key"] = username || password;
  if (protocol === "masque") settings["private-key"] = username || password;
  if (protocol === "socks" || protocol === "socks5" || protocol === "socks4" || protocol === "socks4a") {
    if (username) settings.username = username;
    if (password) settings.password = password;
  }
  applyCommonQuerySettings(settings, url.searchParams, protocol);
  if (protocol === "hysteria2") {
    set(settings, "ports", url.searchParams.get("ports") ?? undefined);
    // mport 是部分 Hysteria2 客户端使用的端口跳跃查询参数，按独立字段保留。
    set(settings, "mport", url.searchParams.get("mport") ?? undefined);
    set(settings, "obfs", url.searchParams.get("obfs") ?? undefined);
    set(settings, "obfs-password", url.searchParams.get("obfs-password") ?? undefined);
    set(settings, "hop-interval", url.searchParams.get("hopInterval") ?? undefined);
  }
  if (protocol === "anytls") {
    for (const key of ["idle_session_check_interval", "idle_session_timeout", "min_idle_session", "max_idle_session"]) set(settings, key, url.searchParams.get(key) ?? undefined);
  }
  if (protocol === "tuic") {
    set(settings, "congestion_control", url.searchParams.get("congestion_control") ?? undefined);
    set(settings, "udp_relay_mode", url.searchParams.get("udp_relay_mode") ?? undefined);
    if (url.searchParams.get("reduce_rtt")) settings["reduce-rtt"] = true;
  }
  if (protocol === "wireguard") {
    set(settings, "public-key", url.searchParams.get("publickey") ?? undefined);
    set(settings, "pre-shared-key", url.searchParams.get("presharedkey") ?? undefined);
    set(settings, "address", listValue(url.searchParams.get("address")));
    set(settings, "mtu", url.searchParams.get("mtu") ?? undefined);
    set(settings, "reserved", listValue(url.searchParams.get("reserved")));
    set(settings, "ip", url.searchParams.get("ip") ?? undefined);
    for (const key of ["persistent_keepalive_interval", "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5", "id", "header_protection_key", "content_padding_addition", "rekey_after_time", "rekey_timeout", "reject_after_time", "keepalive_timeout", "max_handshake_attempts", "random_trailers", "disable_cookies"]) set(settings, key, url.searchParams.get(key) ?? undefined);
  }
  if (protocol === "masque") {
    for (const [sourceKey, target] of [["profile", "profile"], ["vhttp", "vhttp"], ["public_key", "public-key"], ["ip", "ip"], ["ipv6", "ipv6"], ["uri", "uri"], ["mtu", "mtu"], ["idle_timeout", "idle_timeout"], ["keep_alive_period", "keep_alive_period"], ["network_list", "network_list"]]) set(settings, target, url.searchParams.get(sourceKey) ?? undefined);
  }
  const name = decode(url.hash.slice(1)) || `${protocol} ${server}:${port}`;
  const extensions = unknownQueryFields(url.searchParams);
  const mlkemParameter = "support-x25519mlkem768";
  const mlkemSecurity = url.searchParams.get("security")?.toLowerCase() === "reality";
  if (url.searchParams.has(mlkemParameter) && (protocol !== "vless" || !mlkemSecurity)) {
    extensions[mlkemParameter] = url.searchParams.get(mlkemParameter) ?? "";
  } else if (url.searchParams.has(mlkemParameter) && boolValue(url.searchParams.get(mlkemParameter)) === undefined) {
    extensions[mlkemParameter] = url.searchParams.get(mlkemParameter) ?? "";
    diagnostics.push(diagnostic(
      uriDiagnosticContext(source),
      "invalid_boolean_parameter",
      "warning",
      "The support-x25519mlkem768 parameter must be a boolean value and was not applied to REALITY settings.",
      mlkemParameter,
    ));
  }
  if (url.searchParams.has("mode") && !["grpc", "xhttp", "splithttp", "split-http"].includes(url.searchParams.get("type")?.toLowerCase() ?? "")) {
    extensions.mode = url.searchParams.get("mode") ?? "";
  }
  if (url.searchParams.has("extra") && !["xhttp", "splithttp", "split-http"].includes(url.searchParams.get("type")?.toLowerCase() ?? "")) {
    extensions.extra = url.searchParams.get("extra") ?? "";
  }
  if (!url.searchParams.has("type")) {
    for (const key of ["path", "host", "serviceName", "ed", "eh", "xhttpOptions"]) {
      const value = url.searchParams.get(key);
      if (value !== null) extensions[key] = value;
    }
  }
  const node = createProxyNode({ protocol, name, server, port, settings, source, raw: uri, extensions, ordinal });
  return { node, diagnostics };
}
