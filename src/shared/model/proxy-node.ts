export type NodeMap = Record<string, unknown>;

export type ProxyProtocol =
  | "socks"
  | "socks4"
  | "socks4a"
  | "socks5"
  | "ss"
  | "ssr"
  | "vmess"
  | "vless"
  | "trojan"
  | "hysteria"
  | "hysteria2"
  | "tuic"
  | "anytls"
  | "naive"
  | "wireguard"
  | "masque"
  | "ssh"
  | "http"
  | "snell"
  | "mieru"
  | "shadowquic"
  | "gost-relay"
  | "sudoku"
  | "trusttunnel"
  | "openvpn"
  | "tailscale"
  | "zerotier"
  | "easytier";

export interface TargetIssue {
  field: string | null;
  kind: string;
}

export interface NodeSource {
  readonly sourceId: string;
  readonly sourceName?: string;
  readonly format: string;
  readonly location?: string;
}

/** 统一节点保留协议专属设置、原始节点数据和不能编码的扩展字段。 */
export interface BaseProxyNode<P extends ProxyProtocol, S extends NodeMap> {
  readonly id: string;
  readonly protocol: P;
  readonly name: string;
  readonly server: string;
  readonly port: number;
  readonly settings: Readonly<S>;
  readonly sources: readonly NodeSource[];
  readonly raw: unknown;
  /** Private submorph proxy and share link for worker transfer and lossless rename. Contains credentials. */
  readonly submorph?: {
    /** Native Mihomo proxy mapping returned directly by submorph. */
    proxy: NodeMap;
    uri: string | null;
    chain: boolean;
    uriIssues: TargetIssue[];
    opaque: string[];
  };
  readonly metadata?: Readonly<NodeMap>;
  readonly extensions: Readonly<NodeMap>;
}

export interface VlessSettings extends NodeMap { uuid: string; }
export interface VmessSettings extends NodeMap { uuid: string; }
export interface TrojanSettings extends NodeMap { password: string; }
export interface ShadowsocksSettings extends NodeMap { cipher: string; password: string; }
export interface ShadowsocksRSettings extends NodeMap { cipher: string; password: string; }
export interface HysteriaSettings extends NodeMap { auth?: string; }
export interface Hysteria2Settings extends NodeMap { password: string; }
export interface AnyTlsSettings extends NodeMap { password: string; }
export interface TuicSettings extends NodeMap { uuid: string; }
export interface NaiveSettings extends NodeMap { username: string; password: string; }
export interface WireGuardSettings extends NodeMap { "private-key": string; "public-key": string; }
export interface MasqueSettings extends NodeMap { profile: string; }
export interface SshSettings extends NodeMap { username: string; }
export interface SnellSettings extends NodeMap { psk: string; }
export interface MieruSettings extends NodeMap { username: string; password: string; }

export type ProxyNode =
  | BaseProxyNode<"socks", NodeMap>
  | BaseProxyNode<"socks4", NodeMap>
  | BaseProxyNode<"socks4a", NodeMap>
  | BaseProxyNode<"socks5", NodeMap>
  | BaseProxyNode<"ss", ShadowsocksSettings>
  | BaseProxyNode<"ssr", ShadowsocksRSettings>
  | BaseProxyNode<"vmess", VmessSettings>
  | BaseProxyNode<"vless", VlessSettings>
  | BaseProxyNode<"trojan", TrojanSettings>
  | BaseProxyNode<"hysteria", HysteriaSettings>
  | BaseProxyNode<"hysteria2", Hysteria2Settings>
  | BaseProxyNode<"anytls", AnyTlsSettings>
  | BaseProxyNode<"tuic", TuicSettings>
  | BaseProxyNode<"naive", NaiveSettings>
  | BaseProxyNode<"wireguard", WireGuardSettings>
  | BaseProxyNode<"masque", MasqueSettings>
  | BaseProxyNode<"ssh", SshSettings>
  | BaseProxyNode<"http", NodeMap>
  | BaseProxyNode<"snell", SnellSettings>
  | BaseProxyNode<"mieru", MieruSettings>
  | BaseProxyNode<"shadowquic", NodeMap>
  | BaseProxyNode<"gost-relay", NodeMap>
  | BaseProxyNode<"sudoku", NodeMap>
  | BaseProxyNode<"trusttunnel", NodeMap>
  | BaseProxyNode<"openvpn", NodeMap>
  | BaseProxyNode<"tailscale", NodeMap>
  | BaseProxyNode<"zerotier", NodeMap>
  | BaseProxyNode<"easytier", NodeMap>;

const PROTOCOL_ALIASES: Record<string, ProxyProtocol> = {
  shadowsocks: "ss",
  ss: "ss",
  shadowsocksr: "ssr",
  ssr: "ssr",
  socks: "socks5",
  socks5: "socks5",
  socks5h: "socks5",
  socks4: "socks4",
  socks4a: "socks4a",
  vmess: "vmess",
  vless: "vless",
  trojan: "trojan",
  hysteria: "hysteria",
  hy: "hysteria",
  hysteria2: "hysteria2",
  hy2: "hysteria2",
  anytls: "anytls",
  tuic: "tuic",
  naive: "naive",
  "naive+https": "naive",
  "naive+quic": "naive",
  wireguard: "wireguard",
  wg: "wireguard",
  masque: "masque",
  ssh: "ssh",
  http: "http",
  https: "http",
  snell: "snell",
  mieru: "mieru",
  shadowquic: "shadowquic",
  "gost-relay": "gost-relay",
  sudoku: "sudoku",
  trusttunnel: "trusttunnel",
  openvpn: "openvpn",
  tailscale: "tailscale",
  zerotier: "zerotier",
  easytier: "easytier",
};

export function normalizeProtocol(value: string): ProxyProtocol | null {
  return PROTOCOL_ALIASES[value.trim().toLowerCase()] ?? null;
}

function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function nodeIdFor(
  source: NodeSource,
  protocol: ProxyProtocol,
  server: string,
  port: number,
  name: string,
  ordinal = 0,
): string {
  return hashString(`${source.sourceId}|${source.format}|${source.location ?? ""}|${protocol}|${server}|${port}|${name}|${ordinal}`);
}

export function createProxyNode(input: {
  protocol: string;
  name: string;
  server: string;
  port: number;
  settings: NodeMap;
  source: NodeSource;
  raw: unknown;
  extensions?: NodeMap;
  ordinal?: number;
  metadata?: Readonly<NodeMap>;
}): ProxyNode | null {
  const protocol = normalizeProtocol(input.protocol);
  if (!protocol) return null;
  const name = input.name.trim() || `${protocol} ${input.server}:${input.port}`;
  const settings = { ...input.settings };
  const extensions = { ...input.extensions };
  const region = settings.region ?? extensions.region ?? input.metadata?.region;
  delete settings.region;
  delete extensions.region;
  if (protocol === "hysteria2") {
    settings.password ??= settings.auth ?? settings["auth-str"];
    // Clash treats TLS as intrinsic even for a generic template with tls=false.
    // An explicitly disabled nested TLS object is a different input contract.
    if (/^(clash|mihomo)-/.test(input.source.format) && settings.tls === false) {
      settings.tls = true;
    }
  }
  if (protocol === "masque") {
    settings["private-key"] ??= settings.private_key;
    settings["public-key"] ??= settings.public_key;
  }
  if (protocol === "naive" && settings.username === undefined) settings.username = settings.user;
  if (protocol === "wireguard" || protocol === "masque") {
    settings["private-key"] ??= settings.privateKey;
    settings["public-key"] ??= settings.publicKey;
  }
  if (protocol === "vless" || protocol === "vmess") {
    if (settings.xudp === true && settings.packet_encoding == null) settings["packet-encoding"] ??= "xudp";
  }
  const node = {
    id: nodeIdFor(input.source, protocol, input.server, input.port, name, input.ordinal ?? 0),
    protocol,
    name,
    server: input.server.trim(),
    port: input.port,
    settings,
    ...(region != null ? { metadata: { region } } : {}),
    sources: [input.source],
    raw: input.raw,
    extensions,
  } as ProxyNode;
  return node;
}

export function nodeToMap(node: ProxyNode): NodeMap {
  return {
    ...node.extensions,
    ...node.settings,
    type: node.protocol,
    name: node.name,
    server: node.server,
    port: node.port,
  };
}
