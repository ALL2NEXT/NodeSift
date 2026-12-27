import type { ProxyNode } from "../../../shared/model/proxy-node.ts";

export interface ProtocolLayers {
  security: string | null;
  transport: string | null;
}

type NodeSettings = Readonly<Record<string, unknown>>;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function scalar(value: unknown): string {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value).trim().toLowerCase()
    : "";
}

function normalizeSecurity(value: unknown): string | null {
  const security = scalar(value);
  if (security === "reality") return "reality";
  if (security === "tls" || security === "xtls") return "tls";
  return null;
}

function normalizeTransport(value: unknown): string | null {
  const transport = scalar(value);
  if (!transport) return null;
  return ({
    raw: "tcp",
    none: "tcp",
    websocket: "ws",
    gun: "grpc",
    http: "h2",
    h2: "h2",
    "http-upgrade": "httpupgrade",
    httpupgrade: "httpupgrade",
    splithttp: "xhttp",
    "split-http": "xhttp",
    mkcp: "kcp",
  } as Record<string, string>)[transport] ?? transport;
}

function queryValue(value: unknown, key: string): string | null {
  if (typeof value !== "string") return null;
  const query = value.split("?", 2)[1]?.split("#", 1)[0];
  if (!query) return null;
  return new URLSearchParams(query).get(key);
}

function queryFlag(value: unknown, key: string): boolean {
  return ["1", "true", "yes", "on"].includes(queryValue(value, key)?.trim().toLowerCase() ?? "");
}

function hasReality(settings: NodeSettings): boolean {
  return Object.prototype.hasOwnProperty.call(settings, "reality-opts") || normalizeSecurity(settings.security) === "reality";
}

function tlsEnabled(settings: NodeSettings): boolean {
  const tls = settings.tls;
  return tls === true || ["true", "1", "yes", "on"].includes(scalar(tls));
}

function shadowsocksLayers(settings: NodeSettings): ProtocolLayers {
  const plugin = scalar(settings.plugin);
  if (!plugin) return { security: null, transport: "tcp" };

  const options = record(settings["plugin-opts"] ?? settings.plugin_opts);
  if (plugin.startsWith("v2ray-plugin")) {
    const mode = scalar(options.mode) || "ws";
    return { security: null, transport: normalizeTransport(mode) };
  }
  if (plugin.startsWith("shadow-tls")) return { security: "tls", transport: "tcp" };
  if (plugin === "obfs" || plugin.startsWith("obfs-local") || plugin.startsWith("simple-obfs")) {
    const obfs = scalar(options.mode ?? options.obfs);
    return {
      security: null,
      transport: obfs === "http" || obfs === "tls" ? obfs : "plugin",
    };
  }
  return { security: null, transport: "plugin" };
}

/** 按 Android 节点列表的规则，从规范化设置中提取安全层和传输方式。 */
export function getProtocolLayers(node: ProxyNode): ProtocolLayers {
  const settings = node.settings as NodeSettings;
  const raw = record(node.raw);
  const rawTls = raw.tls;
  const rawTransport = raw.net ?? raw.network;
  const security = hasReality(settings)
    ? "reality"
    : tlsEnabled(settings) || scalar(rawTls) === "tls" || rawTls === true
      ? "tls"
      : null;
  const transport = normalizeTransport(settings.network ?? rawTransport) ?? "tcp";

  switch (node.protocol) {
    case "vless":
      return { security: security ?? "none", transport };
    case "vmess":
      return {
        security: normalizeSecurity(rawTls) ?? security ?? "none",
        transport: normalizeTransport(rawTransport) ?? transport,
      };
    case "trojan":
      return { security: security ?? "tls", transport };
    case "hysteria2":
    case "hysteria":
      return { security: "tls", transport: "quic" };
    case "anytls":
      return { security: "tls", transport: "tcp" };
    case "tuic":
    case "masque":
      return { security: "tls", transport: "quic" };
    case "naive":
      return { security: "tls", transport: queryFlag(node.raw, "quic") ? "quic" : "h2" };
    case "wireguard":
      return { security: null, transport: "udp" };
    case "ss":
      return shadowsocksLayers(settings);
    case "ssr":
      return { security: null, transport: "tcp" };
    case "socks":
    case "socks4":
    case "socks4a":
    case "socks5":
    case "ssh":
    case "snell":
      return { security: "none", transport: "tcp" };
    case "http":
      return { security: tlsEnabled(settings) ? "tls" : "none", transport: "tcp" };
    case "mieru":
      return { security: null, transport: normalizeTransport(settings.transport) ?? "tcp" };
    case "shadowquic":
      return { security: "tls", transport: "quic" };
    case "openvpn":
    case "tailscale":
    case "zerotier":
    case "easytier":
      return { security: null, transport: "udp" };
    case "gost-relay":
    case "sudoku":
    case "trusttunnel":
      return { security, transport };
    default:
      return { security, transport };
  }
}
