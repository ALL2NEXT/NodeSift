import type { EncoderContext } from "../context.ts";
import type { NodeMap } from "../../../../../shared/model/proxy-node.ts";
import { bool, fieldKey, integer, map, put } from "../fields.ts";
import { encodeBase64 } from "../../input/text.ts";

export function vmess({ proxy, field, text, query, server, port, name, addTlsQuery, tlsOptions, transportQuery }: EncoderContext): string | null {
  addTlsQuery();
  const { sni, alpn, fingerprint, insecure } = tlsOptions();
  const uuid = text(proxy, "uuid"); if (!uuid) return null;
  const { type: network, xhttpOptions, ...options } = transportQuery();
  const data: NodeMap = { v: "2", ps: name, add: server, port: String(port), id: uuid, aid: integer(field(proxy, "alterId", "alter-id")) || 0, scy: text(proxy, "cipher") || "auto", net: network, type: text(proxy, "headerType", "header_type") || "none" };
  if (options.headerType) data.type = options.headerType;
  if (options.path) data.path = options.path;
  if (options.host) { const hosts = options.host.split(","); data.host = hosts.length === 1 ? hosts[0] : hosts; }
  if (options.serviceName) data.serviceName = options.serviceName;
  if (options.ed) data.ed = Number(options.ed);
  if (options.eh) data.eh = options.eh;
  if (xhttpOptions) data.xhttpOptions = JSON.parse(xhttpOptions);
  if (bool(field(proxy, "tls"))) data.tls = "tls";
  if (sni) data.sni = sni;
  if (alpn) data.alpn = alpn.split(",");
  if (fingerprint) data.fp = fingerprint;
  if (insecure) data.allowInsecure = true;
  const packet = text(proxy, "packet-encoding", "packet_encoding"); if (packet) data.packetEncoding = packet;
  return "vmess://" + encodeBase64(JSON.stringify({ ...data, ...query }));
}

export function vlessOrTrojan({ type, proxy, reader, field, text, query, finish, addTlsQuery, addTls, transportQuery }: EncoderContext): string | null {
  addTlsQuery();
  const credential = text(proxy, type === "vless" ? "uuid" : "password"); if (!credential) return null;
  const reality = map(field(proxy, "reality-opts", "reality_opts"));
  query.security = Object.keys(reality).length ? "reality" : bool(field(proxy, "tls")) || type === "trojan" ? "tls" : "none";
  addTls();
  put(query, "flow", field(proxy, "flow"));
  put(query, "encryption", field(proxy, "encryption"));
  put(query, "packetEncoding", field(proxy, "packet-encoding", "packet_encoding") || (type === "vless" && proxy.udp !== false ? "xudp" : ""));
  put(query, "pbk", field(reality, "public-key", "public_key")); put(query, "sid", field(reality, "short-id", "short_id"));
  put(query, "key_share", field(reality, "key_share", "key-share", "keyShare"));
  if (type === "vless") {
    if (query.security === "reality") {
      const mlkemKey = Object.keys(reality).find(candidate => fieldKey(candidate) === fieldKey("support-x25519mlkem768"));
      const supportMlkem = mlkemKey === undefined ? undefined : bool(reality[mlkemKey]);
      if (supportMlkem !== undefined && mlkemKey !== undefined) {
        reader.markOption(reality, "reality-opts", mlkemKey);
        query["support-x25519mlkem768"] = String(supportMlkem);
      }
    }
    put(query, "headerType", field(proxy, "headerType", "header_type"));
    put(query, "spx", field(reality, "spider-x", "spider_x", "spx"));
  }
  Object.assign(query, transportQuery());
  return finish(type, credential);
}
