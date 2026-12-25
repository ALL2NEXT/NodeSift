import type { Diagnostic } from "../../../../../shared/model/diagnostic.ts";
import { normalizeProtocol } from "../../../../../shared/model/proxy-node.ts";
import type { NodeMap, NodeSource, ProxyNode } from "../../../../../shared/model/proxy-node.ts";
import { configProtocolName } from "../protocol.ts";
import { childLocation as childPath } from "../types.ts";
import {
  addUnknownExtensions, boolean, list, makeNode, mapTransport, move, moveAlias,
  networkName, object, objects, scalar, set, type RecordValue,
} from "./common.ts";

function mapTls(settings: NodeMap, extensions: NodeMap, rawTls: unknown): void {
  const tls = object(rawTls);
  if (!Object.keys(tls).length) return;
  set(settings, "tls", boolean(tls.enabled));
  move(tls, settings, "server_name", "servername");
  move(tls, settings, "alpn");
  move(tls, settings, "insecure", "skip-cert-verify");
  for (const key of [
    "certificate", "certificate_public_key_sha256", "fragment", "fragment_fallback_delay", "record_fragment",
    "min_version", "max_version",
  ]) move(tls, settings, key, key === "min_version" ? "tls-min-version" : key === "max_version" ? "tls-max-version" : key);

  const utls = object(tls.utls);
  if (boolean(utls.enabled) === true) move(utls, settings, "fingerprint", "client-fingerprint");
  addUnknownExtensions(utls, new Set(["enabled", "fingerprint"]), extensions, "tls.utls");

  const reality = object(tls.reality);
  if (boolean(reality.enabled) === true || Object.keys(reality).length > 0) {
    settings["reality-opts"] = {
      ...(reality.public_key !== undefined ? { "public-key": reality.public_key } : {}),
      ...(reality.short_id !== undefined ? { "short-id": reality.short_id } : {}),
      ...(reality.key_share !== undefined ? { key_share: reality.key_share } : reality.keyShare !== undefined ? { key_share: reality.keyShare } : {}),
    };
  }
  addUnknownExtensions(reality, new Set(["enabled", "public_key", "short_id", "key_share", "keyShare"]), extensions, "tls.reality");

  const ech = object(tls.ech);
  if (Object.keys(ech).length) {
    settings["ech-opts"] = {
      ...(ech.enabled !== undefined ? { enabled: ech.enabled } : {}),
      ...(ech.config !== undefined ? { config: ech.config } : {}),
      ...(ech.query_server_name !== undefined ? { "query-server-name": ech.query_server_name } : {}),
    };
  }
  addUnknownExtensions(ech, new Set(["enabled", "config", "query_server_name"]), extensions, "tls.ech");

  const known = new Set([
    "enabled", "server_name", "alpn", "insecure", "certificate", "certificate_public_key_sha256", "fragment",
    "fragment_fallback_delay", "record_fragment", "min_version", "max_version", "utls", "reality", "ech",
  ]);
  addUnknownExtensions(tls, known, extensions, "tls");
}

export function normalizeSingBox(
  raw: RecordValue,
  source: NodeSource,
  ordinal: number,
  maxNodes: number,
  diagnostics: Diagnostic[],
): ProxyNode[] {
  // 先保留原生设置，再映射通用字段；未识别字段由扩展映射记录并参与损失判断。
  const rawType = scalar(raw.type).toLowerCase();
  const version = scalar(raw.version).toLowerCase();
  const protocolName = configProtocolName(rawType, version);
  const protocol = normalizeProtocol(protocolName);
  const name = scalar(raw.name ?? raw.tag);
  const settings: NodeMap = { ...raw };
  const extensions: NodeMap = {};
  for (const key of ["type", "version", "name", "tag", "server", "server_port", "port", "tls", "transport", "peers", "obfs", "server_ports"]) delete settings[key];
  if (raw.method !== undefined && protocol === "ss") settings.cipher = settings.cipher ?? raw.method;
  moveAlias(settings, "private_key", "private-key");
  moveAlias(settings, "public_key", "public-key");
  moveAlias(settings, "pre_shared_key", "pre-shared-key");
  moveAlias(settings, "local_address", "address");
  moveAlias(settings, "alter_id", "alterId");
  moveAlias(settings, "packet_encoding", "packet-encoding");
  moveAlias(settings, "idle_session_check_interval", "idle-session-check-interval");
  moveAlias(settings, "idle_session_timeout", "idle-session-timeout");
  moveAlias(settings, "min_idle_session", "min-idle-session");
  moveAlias(settings, "max_idle_session", "max-idle-session");
  moveAlias(settings, "zero_rtt_handshake", "reduce-rtt");
  moveAlias(settings, "network_list", "network-list");
  moveAlias(settings, "idle_timeout", "idle-timeout");
  moveAlias(settings, "keep_alive_period", "keep-alive-period");
  if (protocol === "masque" && settings.profile === undefined) settings.profile = "cloudflare";

  if (source.format.startsWith("sing-box") && raw.network != null) {
    // sing-box network selects allowed traffic. transport.type selects framing.
    const networks = list(raw.network);
    if (networks.length === 1 && networks[0] === "tcp") settings.udp = false;
    else if (networks.length === 1 && networks[0] === "udp") settings["network-list"] = ["udp"];
    else if (!(networks.length === 2 && networks.includes("tcp") && networks.includes("udp"))) {
      settings["network-list"] = networks;
    }
    delete settings.network;
  }
  if (typeof raw.tls === "boolean") settings.tls = raw.tls;
  else mapTls(settings, extensions, raw.tls);
  const transport = object(raw.transport);
  if (Object.keys(transport).length) {
    mapTransport(settings, extensions, scalar(transport.type), transport);
    if (networkName(scalar(transport.type) || "tcp") === "tcp") {
      addUnknownExtensions(transport, new Set(["type"]), extensions, "transport.tcp");
    }
  }
  const obfs = object(raw.obfs);
  if (Object.keys(obfs).length) {
    set(settings, "obfs", obfs.type);
    set(settings, "obfs-password", obfs.password);
    addUnknownExtensions(obfs, new Set(["type", "password"]), extensions, "obfs");
  }
  if (raw.server_ports !== undefined) {
    settings.ports = list(raw.server_ports).map(value => scalar(value).replace(/:/g, "-")).filter(Boolean).join(",");
  }
  if (protocol === "hysteria2" && raw.auth !== undefined && settings.password === undefined) settings.password = raw.auth;

  const baseServer = scalar(raw.server ?? (protocol === "wireguard" ? "" : raw.address));
  const basePort = raw.server_port ?? raw.port;
  const peers = protocol === "wireguard" ? objects(raw.peers) : [];
  if (peers.length) {
    const nodes: ProxyNode[] = [];
    peers.forEach((peer, peerIndex) => {
      if (nodes.length >= maxNodes) return;
      const peerSettings: NodeMap = { ...settings };
      const peerExtensions = { ...extensions };
      move(peer, peerSettings, "public_key", "public-key");
      move(peer, peerSettings, "pre_shared_key", "pre-shared-key");
      move(peer, peerSettings, "reserved");
      move(peer, peerSettings, "persistent_keepalive_interval", "persistent_keepalive_interval");
      if (peer.keepalive !== undefined && peerSettings.persistent_keepalive_interval === undefined) {
        peerSettings.persistent_keepalive_interval = peer.keepalive;
      }
      addUnknownExtensions(peer, new Set([
        "address", "server", "port", "server_port", "public_key", "pre_shared_key", "reserved",
        "keepalive", "persistent_keepalive_interval",
      ]), peerExtensions, `peers[${peerIndex}]`);
      const endpoint = scalar(peer.address ?? peer.server);
      const peerPort = peer.port ?? peer.server_port ?? basePort;
      const peerSource = { ...source, location: childPath(source, `peers[${peerIndex}]`) };
      const node = makeNode(protocolName, name, endpoint || baseServer, peerPort, peerSettings, peerExtensions, { ...raw, peer }, peerSource, ordinal + peerIndex, diagnostics);
      if (node) nodes.push(node);
    });
    return nodes;
  }
  if (protocol === "wireguard") {
    move(raw, settings, "peer_public_key", "public-key");
    move(raw, settings, "public_key", "public-key");
    move(raw, settings, "pre_shared_key", "pre-shared-key");
  }
  const node = makeNode(protocolName, name, baseServer, basePort, settings, extensions, raw, source, ordinal, diagnostics);
  return node ? [node] : [];
}
