import { PROXY_PROTOCOL_OPTIONS } from "../../../shared/model/proxy-protocols.ts";

export const OUTPUT_PROTOCOLS = PROXY_PROTOCOL_OPTIONS;

export const OUTPUT_COLUMN_DEFAULT_WIDTHS: Record<string, number> = {
  index: 52,
  source: 180,
  name: 240,
  protocol: 84,
  securityLayer: 88,
  transport: 96,
  conversionStatus: 120,
  server: 150,
  port: 64,
  entryIp: 138,
  entryIpStack: 84,
  entryIpCount: 96,
  entryRegion: 120,
  entryType: 88,
  exitIp: 138,
  exitIpStack: 84,
  exitIpCount: 96,
  exitRegion: 120,
  exitType: 88,
  rtt: 96,
  loss: 88,
  http: 104,
  average: 112,
  peak: 112,
  perSecond: 112,
};

export const OUTPUT_COLUMN_MIN_WIDTH = 36;
export const OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE = 36;
export const OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD = 200;
export const OUTPUT_TABLE_OVERSCAN_ROWS = 8;

export type OutputColumnGroupId =
  | "basic"
  | "sourceInfo"
  | "linkQuality"
  | "ipQuality";

export const OUTPUT_COLUMN_GROUPS: Array<{
  id: OutputColumnGroupId;
  label: string;
}> = [
  { id: "basic", label: "节点信息" },
  { id: "sourceInfo", label: "来源信息" },
  { id: "linkQuality", label: "性能测试" },
  { id: "ipQuality", label: "拓扑测试" },
];

export const OUTPUT_COLUMN_GROUP_BY_KEY = new Map<string, OutputColumnGroupId>([
  ...["name", "protocol", "securityLayer", "transport", "server", "port"].map(
    (key) => [key, "basic"] as const,
  ),
  ...["index", "source", "conversionStatus"].map(
    (key) => [key, "sourceInfo"] as const,
  ),
  ...["rtt", "loss", "http", "average", "peak", "perSecond"].map(
    (key) => [key, "linkQuality"] as const,
  ),
  ...[
    "entryIp",
    "entryIpStack",
    "entryIpCount",
    "entryRegion",
    "entryType",
    "exitIp",
    "exitIpStack",
    "exitIpCount",
    "exitRegion",
    "exitType",
  ].map((key) => [key, "ipQuality"] as const),
]);
