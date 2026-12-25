import type { NodeMap } from "../../../../shared/model/proxy-node.ts";
import { bool, fieldKey, integer, list, map, put, type FieldReader } from "./fields.ts";

export function transport(proxy: NodeMap, reader: FieldReader): Record<string, string> & { type: string } {
  const { field, text, copyPath, markOption, markTree } = reader;
  const raw = text(proxy, "network").toLowerCase();
  let type = ["", "tcp", "raw", "none"].includes(raw) ? "tcp" : raw === "h2" ? "http" : raw === "http-upgrade" ? "httpupgrade" : raw;
  const query: Record<string, string> = {};
  let opts: NodeMap = {};
  if (type === "ws") {
    opts = map(field(proxy, "ws-opts", "ws_opts"));
    if (bool(field(opts, "v2ray-http-upgrade", "v2ray_http_upgrade"))) type = "httpupgrade";
    query.path = text(opts, "path") || text(proxy, "ws-path", "ws_path") || "/";
    put(query, "host", list(field(map(field(opts, "headers")), "Host")).join(","));
    if (type === "ws") {
      put(query, "ed", integer(field(opts, "max-early-data", "max_early_data")));
      put(query, "eh", field(opts, "early-data-header-name", "early_data_header_name"));
    }
  } else if (type === "grpc") {
    opts = map(field(proxy, "grpc-opts", "grpc_opts"));
    put(query, "serviceName", field(opts, "grpc-service-name", "service-name", "service_name"));
  } else if (type === "http") {
    if (proxy["http-opts"] && !proxy["h2-opts"]) {
      type = "tcp";
      query.headerType = "http";
    }
    opts = map(field(proxy, "h2-opts", "h2_opts", "http-opts", "http_opts"));
    query.path = list(field(opts, "path"))[0] || "/";
    put(query, "host", (list(field(opts, "host")).length ? list(field(opts, "host")) : list(field(map(field(opts, "headers")), "Host"))).join(","));
  } else if (type === "httpupgrade" || type === "xhttp") {
    opts = map(type === "xhttp" ? field(proxy, "xhttp-opts", "xhttp_opts") : field(proxy, "http-upgrade-opts", "http_upgrade_opts"));
    if (type === "xhttp") {
      const topModeKey = Object.keys(proxy).find(candidate => fieldKey(candidate) === fieldKey("mode"));
      const topMode = topModeKey === undefined ? undefined : proxy[topModeKey];
      if (topModeKey !== undefined && topMode !== undefined && opts.mode === undefined) {
        const original = opts;
        opts = { ...opts, mode: topMode };
        copyPath(original, opts);
        markOption(proxy, "", topModeKey);
      }
    }
    put(query, "path", field(opts, "path") || (type === "httpupgrade" ? "/" : ""));
    const hosts = list(field(opts, "host"));
    if (!hosts.length) hosts.push(...list(field(map(field(opts, "headers")), "Host")));
    put(query, "host", hosts.join(","));
    if (type === "xhttp" && Object.keys(opts).length) {
      query.xhttpOptions = JSON.stringify(opts);
      markTree(opts);
    }
  }
  return { type, ...query };
}
