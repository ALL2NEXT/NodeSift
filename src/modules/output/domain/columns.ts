import { PROXY_PROTOCOL_OPTIONS } from "../../../shared/model/proxy-protocols.ts";

export const OUTPUT_PROTOCOLS = PROXY_PROTOCOL_OPTIONS;

export const OUTPUT_COLUMN_DEFAULT_WIDTHS: Record<string, number> = {
  index: 52,
  name: 240,
  protocol: 84,
  securityLayer: 88,
  transport: 96,
  conversionStatus: 120,
  server: 150,
  port: 58,
  entryIp: 138,
  entryRegion: 112,
  entryType: 76,
  exitIp: 138,
  exitRegion: 112,
  exitType: 76,
  rtt: 92,
  loss: 82,
  http: 104,
  average: 112,
  peak: 112,
  perSecond: 112,
};

export const OUTPUT_COLUMN_MIN_WIDTH = 36;
export const OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE = 41;
export const OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD = 200;
export const OUTPUT_TABLE_OVERSCAN_ROWS = 8;

export type OutputColumnGroupId =
  | "basic"
  | "linkQuality"
  | "ipQuality";

export const OUTPUT_COLUMN_GROUPS: Array<{
  id: OutputColumnGroupId;
  label: string;
}> = [
  { id: "basic", label: "基础信息" },
  { id: "linkQuality", label: "链路质量测试" },
  { id: "ipQuality", label: "IP 质量测试" },
];

export const OUTPUT_COLUMN_GROUP_BY_KEY = new Map<string, OutputColumnGroupId>([
  ...["index", "name", "protocol", "securityLayer", "transport", "conversionStatus", "server", "port"].map(
    (key) => [key, "basic"] as const,
  ),
  ...["rtt", "loss", "http", "average", "peak", "perSecond"].map(
    (key) => [key, "linkQuality"] as const,
  ),
  ...[
    "entryIp",
    "entryRegion",
    "entryType",
    "exitIp",
    "exitRegion",
    "exitType",
  ].map((key) => [key, "ipQuality"] as const),
]);
