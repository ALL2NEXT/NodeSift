import { diagnostic, type Diagnostic } from "../../../../../shared/model/diagnostic.ts";
import { createProxyNode, type NodeMap, type NodeSource } from "../../../../../shared/model/proxy-node.ts";

import { decodeBase64 } from "../../input/text.ts";
import { vmessPayloadSettings } from "../vmess-payload.ts";
import { numberPort, uriDiagnosticContext, type UriParseResult } from "./helpers.ts";
import { transportSettings } from "./query.ts";

export function parseVmess(uri: string, source: NodeSource, ordinal: number): UriParseResult {
  const payloadText = uri.slice("vmess://".length).split("#", 1)[0];
  const jsonText = decodeBase64(payloadText);
  const diagnostics: Diagnostic[] = [];
  if (!jsonText) {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "invalid_vmess_payload", "error", "VMess payload is not valid Base64."));
    return { node: null, diagnostics };
  }
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(jsonText) as Record<string, unknown>; }
  catch {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "invalid_vmess_json", "error", "VMess payload is not valid JSON."));
    return { node: null, diagnostics };
  }
  const port = numberPort(payload.port as string | number | undefined);
  const server = String(payload.add ?? "").trim();
  if (!server || port === null) {
    diagnostics.push(diagnostic(uriDiagnosticContext(source), "invalid_endpoint", "error", "VMess endpoint is missing a server or valid port."));
    return { node: null, diagnostics };
  }
  const settings = vmessPayloadSettings(payload, "uri");
  const transportQuery = new URLSearchParams({ type: String(payload.net ?? "tcp") });
  for (const key of ["path", "serviceName", "ed", "eh"]) {
    if (payload[key] !== undefined) transportQuery.set(key, String(payload[key]));
  }
  if (payload.type === "http") transportQuery.set("headerType", "http");
  if (payload.host !== undefined) transportQuery.set("host", Array.isArray(payload.host) ? payload.host.join(",") : String(payload.host));
  if (payload.xhttpOptions !== undefined) transportQuery.set("xhttpOptions", JSON.stringify(payload.xhttpOptions));
  transportSettings(settings, transportQuery);
  for (const [sourceKey, targetKey] of [
    ["echEnabled", "enabled"], ["echConfigList", "config"], ["echQueryServerName", "query-server-name"],
  ]) {
    if (payload[sourceKey] !== undefined) {
      settings["ech-opts"] = { ...(settings["ech-opts"] as NodeMap ?? {}), [targetKey]: payload[sourceKey] };
    }
  }
  for (const key of ["certificate", "fragment", "fragment_fallback_delay", "record_fragment", "certificate_public_key_sha256", "minVersion", "maxVersion"]) {
    if (payload[key] !== undefined) settings[key] = payload[key];
  }
  if (payload.pinSHA256 !== undefined) settings.fingerprint = payload.pinSHA256;
  const name = String(payload.ps ?? payload.name ?? `${server}:${port}`);
  const knownPayload = new Set([
    "v", "ps", "name", "add", "port", "id", "aid", "scy", "net", "type", "path", "host", "serviceName", "ed", "eh",
    "tls", "sni", "alpn", "fp", "allowInsecure", "packetEncoding", "xhttpOptions", "echEnabled", "echConfigList",
    "echQueryServerName", "certificate", "fragment", "fragment_fallback_delay", "record_fragment",
    "pinSHA256", "certificate_public_key_sha256", "minVersion", "maxVersion",
  ]);
  const extensions = Object.fromEntries(Object.entries(payload).filter(([key]) => !knownPayload.has(key)));
  const node = createProxyNode({ protocol: "vmess", name, server, port, settings, source, raw: payload, extensions, ordinal });
  return { node, diagnostics };
}
