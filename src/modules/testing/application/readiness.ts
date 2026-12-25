import type { Diagnostic } from "../../../shared/model/diagnostic.ts";
import { buildNodeProxyTestProfile } from "../../../core/engine/profile.ts";
import type { NodeProxyTestProfile, NodeTestKind } from "../../../shared/model/native-contracts.ts";
import type { ProxyNode } from "../../../shared/model/proxy-node.ts";
import { kindLabel } from "../domain/presentation.ts";

export interface NodeTestReadiness {
  available: boolean;
  profile?: NodeProxyTestProfile;
  reason?: string;
  diagnostics?: Diagnostic[];
}

function isValidServerAddress(value: string): boolean {
  const server = value.trim();
  if (!server || /[\s/?#@]/.test(server)) return false;
  const host = server.includes(":") && !server.startsWith("[")
    ? `[${server}]`
    : server;
  try {
    return Boolean(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

export function assessNodeTestReadiness(
  kind: NodeTestKind,
  node: ProxyNode,
): NodeTestReadiness {
  if (!isValidServerAddress(node.server)) {
    return {
      available: false,
      reason: "节点缺少有效的服务器地址，无法执行该项测试",
    };
  }
  if (kind !== "entry" && (!Number.isInteger(node.port) || node.port < 1 || node.port > 65535)) {
    return { available: false, reason: `节点端口无效，无法执行${kindLabel(kind)}` };
  }
  if (kind === "tcping" || kind === "loss" || kind === "entry") return { available: true };

  const result = buildNodeProxyTestProfile(node);
  if (!result.profile) {
    return {
      available: false,
      diagnostics: result.diagnostics,
      reason: result.error ?? "无法生成节点测试配置",
    };
  }
  return { available: true, profile: result.profile, diagnostics: result.diagnostics };
}
