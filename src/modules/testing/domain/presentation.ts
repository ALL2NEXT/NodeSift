import type {
  IpFamilyStatus,
  IpStack,
  NodeTestKind,
  NodeTestResponse,
} from "../../../shared/model/native-contracts.ts";

export interface IpDetectionView {
  readonly ipv4: readonly string[];
  readonly ipv6: readonly string[];
  readonly addresses: readonly string[];
  readonly ipv4Status: IpFamilyStatus;
  readonly ipv6Status: IpFamilyStatus;
  readonly stack: IpStack;
  readonly count: number;
}

const IP_FAMILY_STATUSES: readonly IpFamilyStatus[] = [
  "detected",
  "empty",
  "timeout",
  "failed",
  "not-tested",
];

export function kindLabel(kind: NodeTestKind): string {
  switch (kind) {
    case "tcping": return "TCPing";
    case "loss": return "丢包率测试";
    case "url204": return "204 URL";
    case "bandwidth": return "带宽测试";
    case "entry": return "入口检测";
    case "exit": return "出口检测";
  }
}

export function formatSpeed(mbps: number): string {
  return mbps < 1 ? `${(mbps * 1_000).toFixed(2)}Kbps` : `${mbps.toFixed(2)}Mbps`;
}

export function normalizeIpAddress(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  if (raw.includes(":")) {
    let host: string;
    try {
      host = new URL(`http://[${raw}]/`).hostname;
    } catch {
      return null;
    }
    if (!host.startsWith("[") || !host.endsWith("]")) return null;
    const normalized = host.slice(1, -1).toLowerCase();
    return normalized || null;
  }
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets.join(".");
}

export function normalizeIpFamily(value: string): 4 | 6 | null {
  const address = normalizeIpAddress(value);
  if (!address) return null;
  return address.includes(":") ? 6 : 4;
}

function ipFamilyStatus(value: IpFamilyStatus | undefined, addresses: readonly string[]): IpFamilyStatus {
  if (value && IP_FAMILY_STATUSES.includes(value)) return value;
  return addresses.length ? "detected" : "not-tested";
}

export function ipDetectionView(result: NodeTestResponse | undefined): IpDetectionView {
  const ipv4: string[] = [];
  const ipv6: string[] = [];
  const collect = (values: readonly string[] | undefined, expectedFamily: 4 | 6) => {
    const target = expectedFamily === 4 ? ipv4 : ipv6;
    for (const value of values ?? []) {
      const address = normalizeIpAddress(value);
      if (!address) continue;
      const family = address.includes(":") ? 6 : 4;
      if (family !== expectedFamily || target.includes(address)) continue;
      target.push(address);
    }
  };
  collect(result?.ipv4, 4);
  collect(result?.ipv6, 6);
  const count = ipv4.length + ipv6.length;
  const stack: IpStack = ipv4.length && ipv6.length
    ? "dual"
    : ipv4.length ? "ipv4" : ipv6.length ? "ipv6" : "unknown";
  return {
    ipv4,
    ipv6,
    addresses: [...ipv4, ...ipv6],
    ipv4Status: ipFamilyStatus(result?.ipv4Status, ipv4),
    ipv6Status: ipFamilyStatus(result?.ipv6Status, ipv6),
    stack,
    count,
  };
}

export function ipStackOf(result: NodeTestResponse | undefined): IpStack {
  const view = ipDetectionView(result);
  if (view.stack !== "unknown") return view.stack;
  return result?.ipStack ?? "unknown";
}

export function detectionIps(result: NodeTestResponse | undefined, _kind?: "entry" | "exit"): string[] {
  return [...ipDetectionView(result).addresses];
}

export function ipFamilyStatusLabel(status: IpFamilyStatus): string {
  switch (status) {
    case "detected": return "已获取";
    case "empty": return "无记录";
    case "timeout": return "超时";
    case "failed": return "检测失败";
    case "not-tested": return "未检测";
  }
}

export function ipStackLabel(stack: IpStack): string {
  switch (stack) {
    case "dual": return "双栈（IPv4 + IPv6）";
    case "ipv4": return "IPv4";
    case "ipv6": return "IPv6";
    case "unknown": return "未知";
  }
}
