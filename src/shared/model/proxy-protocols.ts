import type { ProxyProtocol } from "./proxy-node.ts";

/** 各界面共用的代理协议选项。 */
export const PROXY_PROTOCOL_OPTIONS: ReadonlyArray<{
  value: ProxyProtocol;
  label: string;
}> = [
  { value: "vless", label: "VLESS" },
  { value: "vmess", label: "VMess" },
  { value: "trojan", label: "Trojan" },
  { value: "ss", label: "Shadowsocks" },
  { value: "ssr", label: "ShadowsocksR" },
  { value: "hysteria", label: "Hysteria" },
  { value: "hysteria2", label: "Hysteria2" },
  { value: "tuic", label: "TUIC" },
  { value: "anytls", label: "AnyTLS" },
  { value: "wireguard", label: "WireGuard" },
  { value: "naive", label: "NaiveProxy" },
  { value: "masque", label: "MASQUE" },
  { value: "snell", label: "Snell" },
  { value: "ssh", label: "SSH" },
  { value: "http", label: "HTTP" },
  { value: "socks5", label: "SOCKS5" },
  { value: "socks", label: "SOCKS" },
  { value: "socks4", label: "SOCKS4" },
  { value: "socks4a", label: "SOCKS4a" },
  { value: "mieru", label: "Mieru" },
  { value: "shadowquic", label: "ShadowQUIC" },
  { value: "gost-relay", label: "GOST Relay" },
  { value: "sudoku", label: "Sudoku" },
  { value: "trusttunnel", label: "TrustTunnel" },
  { value: "openvpn", label: "OpenVPN" },
  { value: "tailscale", label: "Tailscale" },
  { value: "zerotier", label: "ZeroTier" },
  { value: "easytier", label: "EasyTier" },
];
