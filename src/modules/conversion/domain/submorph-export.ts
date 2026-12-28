import type { ProxyNode } from "../../../shared/model/proxy-node.ts";

export function exportSubmorph(node: ProxyNode): string | null {
  const uri = node.submorph?.uri;
  if (!uri) return null;
  // VMess embeds the display name in Base64 JSON.
  if (node.protocol === "vmess") {
    return node.name === node.submorph?.proxy.name ? uri : null;
  }
  const url = new URL(uri);
  url.hash = encodeURIComponent(node.name);
  if (node.protocol === "socks5") {
    url.username = encodeURIComponent(String(node.settings.username ?? ""));
    url.password = encodeURIComponent(String(node.settings.password ?? ""));
    return url.href.replace(/^socks:/, "socks5:");
  }
  if (node.protocol === "trojan" && node.settings.tls === false) {
    url.searchParams.set("security", "none");
  }
  if (node.protocol === "trojan" && !node.settings.network) {
    url.searchParams.delete("type");
  }
  if (node.protocol === "hysteria2") url.searchParams.delete("alpn");
  if (node.protocol === "vless") {
    if (!node.settings.encryption) url.searchParams.delete("encryption");
    if (!node.settings.network) url.searchParams.delete("type");
    if (node.settings.udp !== false || node.settings["packet-encoding"] != null) {
      url.searchParams.set(
        "packetEncoding",
        String(node.settings["packet-encoding"] ?? "xudp"),
      );
    }
    if (!node.settings.network) url.searchParams.set("type", "tcp");
  }
  return url.href;
}
