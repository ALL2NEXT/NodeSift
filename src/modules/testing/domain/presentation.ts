import type { NodeTestKind, NodeTestResponse } from "../../../shared/model/native-contracts.ts";

export function kindLabel(kind: NodeTestKind): string {
  switch (kind) {
    case "tcping": return "TCPing";
    case "loss": return "丢包率测试";
    case "url204": return "204 URL";
    case "bandwidth": return "\u5e26\u5bbd\u6d4b\u8bd5";
    case "entry": return "\u5165\u53e3\u68c0\u6d4b";
    case "exit": return "\u51fa\u53e3\u68c0\u6d4b";
  }
}

export function formatSpeed(mbps: number): string {
  return mbps < 1 ?  `${(mbps * 1_000).toFixed(2)}Kbps` : `${mbps.toFixed(2)}Mbps`;
}

export function detectionIps(result: NodeTestResponse | undefined, kind: "entry" | "exit"): string[] {
  const addresses = kind === "entry" ? result?.entryIps ?? [] : result?.exitIp ? [result.exitIp] : [];
  return [...new Set(addresses.map(address => address.trim()).filter(Boolean))];
}
