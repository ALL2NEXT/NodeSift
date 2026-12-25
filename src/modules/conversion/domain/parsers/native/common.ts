import { diagnostic } from "../../../../../shared/model/diagnostic.ts";
import type { Diagnostic } from "../../../../../shared/model/diagnostic.ts";
import { createProxyNode, normalizeProtocol } from "../../../../../shared/model/proxy-node.ts";
import type { NodeMap, NodeSource, ProxyNode } from "../../../../../shared/model/proxy-node.ts";

export type RecordValue = Record<string, unknown>;

export function object(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

export function objects(value: unknown): RecordValue[] {
  return Array.isArray(value) ? value.map(object) : [];
}

export function scalar(value: unknown): string {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).trim() : "";
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

export function boolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  const text = scalar(value).toLowerCase();
  if (["true", "1", "yes", "on"].includes(text)) return true;
  if (["false", "0", "no", "off"].includes(text)) return false;
  return undefined;
}

export function set(target: NodeMap, key: string, value: unknown): void {
  if (value !== undefined && value !== null && value !== "") target[key] = value;
}

export function move(source: RecordValue, target: NodeMap, from: string, to = from): void {
  if (source[from] !== undefined && source[from] !== null) target[to] = source[from];
}

export function moveAlias(settings: NodeMap, from: string, to: string): void {
  if (settings[from] !== undefined && settings[to] === undefined) settings[to] = settings[from];
  delete settings[from];
}

export function context(source: NodeSource, location: string, stage: string) {
  return { sourceId: source.sourceId, location, stage };
}

export function addUnknownExtensions(
  value: RecordValue,
  known: Set<string>,
  extensions: NodeMap,
  prefix: string,
): void {
  for (const [key, child] of Object.entries(value)) {
    if (!known.has(key)) extensions[`${prefix}.${key}`] = child;
  }
}

export function networkName(raw: string): string {
  return ({ raw: "tcp", none: "tcp", h2: "http", "http-upgrade": "httpupgrade", splithttp: "xhttp", "split-http": "xhttp" } as Record<string, string>)[raw.toLowerCase()] ?? raw.toLowerCase();
}

function transportKey(network: string): string | null {
  return ({
    ws: "ws-opts",
    grpc: "grpc-opts",
    http: "h2-opts",
    httpupgrade: "http-upgrade-opts",
    xhttp: "xhttp-opts",
  } as Record<string, string>)[network] ?? null;
}

export function mapTransport(settings: NodeMap, extensions: NodeMap, rawType: string, rawOptions: unknown): void {
  const network = networkName(rawType || "tcp");
  settings.network = network;
  if (network === "tcp") {
    return;
  }
  const key = transportKey(network);
  if (!key) {
    extensions[`transport.${rawType}`] = rawOptions;
    return;
  }
  const options = object(rawOptions);
  const mapped: NodeMap = {};
  move(options, mapped, "path");
  move(options, mapped, "host");
  move(options, mapped, "headers");
  if (network === "http") move(options, mapped, "method");
  if (network === "grpc") {
    move(options, mapped, "service_name", "grpc-service-name");
    move(options, mapped, "serviceName", "grpc-service-name");
  }
  if (network === "ws") {
    move(options, mapped, "max_early_data", "max-early-data");
    move(options, mapped, "maxEarlyData", "max-early-data");
    move(options, mapped, "early_data_header_name", "early-data-header-name");
    move(options, mapped, "earlyDataHeaderName", "early-data-header-name");
  }
  if (network === "xhttp") {
    Object.assign(mapped, options);
  } else {
    const consumed = new Set(["type", "path", "host", "headers"]);
    if (network === "http") consumed.add("method");
    if (network === "grpc") { consumed.add("service_name"); consumed.add("serviceName"); }
    if (network === "ws") {
      consumed.add("max_early_data"); consumed.add("maxEarlyData");
      consumed.add("early_data_header_name"); consumed.add("earlyDataHeaderName");
    }
    addUnknownExtensions(options, consumed, extensions, `transport.${network}`);
  }
  settings[key] = mapped;
}

export function makeNode(
  protocolName: string,
  name: string,
  server: string,
  portValue: unknown,
  settings: NodeMap,
  extensions: NodeMap,
  raw: unknown,
  source: NodeSource,
  ordinal: number,
  diagnostics: Diagnostic[],
): ProxyNode | null {
  const protocol = normalizeProtocol(protocolName);
  if (!protocol) {
    diagnostics.push(diagnostic(context(source, source.location ?? "", "native.parse"), "unsupported_protocol", "warning", `Unsupported native protocol: ${protocolName || "(empty)"}.`, "type/protocol"));
    return null;
  }
  const port = Number(portValue);
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) {
    diagnostics.push(diagnostic(context(source, source.location ?? "", "native.parse"), "invalid_endpoint", "error", "Native proxy entry is missing a server or valid port.", "server/port"));
    return null;
  }
  return createProxyNode({
    protocol,
    name: name || `${protocol} ${server}:${port}`,
    server,
    port,
    settings,
    source,
    raw,
    extensions,
    ordinal,
  });
}
