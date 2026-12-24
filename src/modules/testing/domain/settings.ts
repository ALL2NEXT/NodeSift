import type { NodeTestKind } from "../../../shared/model/native-contracts.ts";
import { normalizeIntegerSetting, type IntegerSetting } from "../../../shared/model/numeric-setting.ts";
import type { LinkDetectionSettings } from "./model.ts";

export type EntryDnsMode = "system" | "cloudflare" | "google" | "custom";
export type IpFamilyMode = "all" | "ipv4" | "ipv6";
export type ExitIpFamilyMode = "auto" | "ipv4" | "ipv6";

export interface TestSettings extends LinkDetectionSettings {
  tcpingTimeoutMs: number;
  tcpingConcurrency: number;
  lossAttempts: number;
  lossConcurrency: number;

  url204: string;
  url204Backup: string;
  url204WarmupTimeoutMs: number;
  url204MeasurementTimeoutMs: number;
  url204Concurrency: number;

  bandwidthUrl: string;
  bandwidthDurationMs: number;
  bandwidthStreams: number;
  bandwidthConcurrency: number;

  entryConcurrency: number;
  entryDnsMode: EntryDnsMode;
  entryDnsUrl: string;
  entryIpFamily: IpFamilyMode;
  entryDnsTimeoutMs: number;
  entryDnsRetries: number;
  exitConcurrency: number;
  exitIpFamily: ExitIpFamilyMode;
  exitIpSources: string[];
  exitIpSourcesCustomOrder: boolean;
  exitIpTimeoutMs: number;
  exitIpRetries: number;
}

export const DEFAULT_204_URL = "https://www.google.com/generate_204";
export const DEFAULT_204_BACKUP_URL = "https://www.gstatic.com/generate_204";
export const DEFAULT_BANDWIDTH_URL = "https://speed.cloudflare.com/__down?bytes=25000000";
export const DEFAULT_CUSTOM_DNS_URL = "https://cloudflare-dns.com/dns-query";

export const TEST_CONCURRENCY = {
  tcping: { key: "tcpingConcurrency", min: 1, max: 512, defaultValue: 30 },
  loss: { key: "lossConcurrency", min: 1, max: 512, defaultValue: 30 },
  url204: { key: "url204Concurrency", min: 1, max: 512, defaultValue: 30 },
  bandwidth: { key: "bandwidthConcurrency", min: 1, max: 512, defaultValue: 3 },
  entry: { key: "entryConcurrency", min: 1, max: 512, defaultValue: 30 },
  exit: { key: "exitConcurrency", min: 1, max: 512, defaultValue: 30 },
} as const satisfies Record<NodeTestKind, IntegerSetting & { key: keyof TestSettings }>;

export const TEST_KINDS = Object.keys(TEST_CONCURRENCY) as NodeTestKind[];

export const TEST_NUMBER_SETTINGS = {
  tcpingTimeoutMs: { min: 500, max: 120_000, defaultValue: 2_000 },
  lossAttempts: { min: 1, max: 50, defaultValue: 10 },
  url204WarmupTimeoutMs: { min: 1_000, max: 120_000, defaultValue: 4_000 },
  url204MeasurementTimeoutMs: { min: 1_000, max: 120_000, defaultValue: 1_000 },
  bandwidthDurationMs: { min: 1_000, max: 60_000, defaultValue: 3_000 },
  bandwidthStreams: { min: 1, max: 8, defaultValue: 4 },
  entryDnsTimeoutMs: { min: 1_000, max: 30_000, defaultValue: 5_000 },
  entryDnsRetries: { min: 0, max: 5, defaultValue: 0 },
  exitIpTimeoutMs: { min: 1_000, max: 30_000, defaultValue: 10_000 },
  exitIpRetries: { min: 0, max: 5, defaultValue: 0 },
} satisfies Record<string, IntegerSetting>;

export const EXIT_IP_SOURCES = [
  { value: "ipify_ipv4", title: "ipify IPv4" },
  { value: "ipify_ipv6", title: "ipify IPv6" },
  { value: "ipify_dual", title: "ipify 双栈" },
] as const;
const DEFAULT_EXIT_IP_SOURCE_IDS: string[] = EXIT_IP_SOURCES.map(source => source.value);
export const SETTINGS_SCHEMA_VERSION = 13;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function normalizeSelection(value: unknown, available: readonly string[]): string[] {
  const selected = Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && available.includes(id)))]
    : [];
  return selected.length ? selected : [...available];
}

export function normalizeTestSettings(value: unknown): TestSettings {
  const parsed = { ...asRecord(value) };
  const version = typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1;
  if (version < 2) {
    // 仅迁移与旧默认值相同的字段，保留用户主动修改过的参数。
    if (parsed.tcpingTimeoutMs === 1_000) parsed.tcpingTimeoutMs = TEST_NUMBER_SETTINGS.tcpingTimeoutMs.defaultValue;
  }

  const exitIpSources = normalizeSelection(parsed.exitIpSources, DEFAULT_EXIT_IP_SOURCE_IDS);
  const customOrder = typeof parsed.exitIpSourcesCustomOrder === "boolean"
    ? parsed.exitIpSourcesCustomOrder
    : exitIpSources.length !== DEFAULT_EXIT_IP_SOURCE_IDS.length ||
      exitIpSources.some((source, index) => source !== DEFAULT_EXIT_IP_SOURCE_IDS[index]);

  const number = (key: keyof typeof TEST_NUMBER_SETTINGS, legacy?: unknown) =>
    normalizeIntegerSetting(parsed[key] ?? legacy, TEST_NUMBER_SETTINGS[key]);
  const concurrency = (kind: NodeTestKind) => {
    const rule = TEST_CONCURRENCY[kind];
    return normalizeIntegerSetting(parsed[rule.key], rule);
  };
  return {
    tcpingConcurrency: concurrency("tcping"),
    lossConcurrency: concurrency("loss"),
    url204Concurrency: concurrency("url204"),
    bandwidthConcurrency: concurrency("bandwidth"),
    entryConcurrency: concurrency("entry"),
    exitConcurrency: concurrency("exit"),
    tcpingTimeoutMs: number("tcpingTimeoutMs", parsed.timeoutMs),
    lossAttempts: number("lossAttempts"),
    url204: typeof parsed.url204 === "string" && parsed.url204.trim() ? parsed.url204.trim() : DEFAULT_204_URL,
    url204Backup: typeof parsed.url204Backup === "string" ? parsed.url204Backup.trim() : DEFAULT_204_BACKUP_URL,
    url204WarmupTimeoutMs: number("url204WarmupTimeoutMs"),
    url204MeasurementTimeoutMs: number("url204MeasurementTimeoutMs"),
    bandwidthUrl: typeof parsed.bandwidthUrl === "string" && parsed.bandwidthUrl.trim() ? parsed.bandwidthUrl.trim() : DEFAULT_BANDWIDTH_URL,
    bandwidthDurationMs: number("bandwidthDurationMs"),
    bandwidthStreams: number("bandwidthStreams"),
    entryIpEnabled: parsed.entryIpEnabled !== false,
    entryRegionEnabled: parsed.entryRegionEnabled !== false,
    entryTypeEnabled: parsed.entryTypeEnabled !== false,
    entryDnsMode: parsed.entryDnsMode === "cloudflare" || parsed.entryDnsMode === "google" || parsed.entryDnsMode === "custom" ? parsed.entryDnsMode : "system",
    entryDnsUrl: typeof parsed.entryDnsUrl === "string" && parsed.entryDnsUrl.trim() ? parsed.entryDnsUrl.trim() : DEFAULT_CUSTOM_DNS_URL,
    entryIpFamily: parsed.entryIpFamily === "ipv4" || parsed.entryIpFamily === "ipv6" ? parsed.entryIpFamily : "all",
    entryDnsTimeoutMs: number("entryDnsTimeoutMs"),
    entryDnsRetries: number("entryDnsRetries"),
    exitIpEnabled: parsed.exitIpEnabled !== false,
    exitRegionEnabled: parsed.exitRegionEnabled !== false,
    exitTypeEnabled: parsed.exitTypeEnabled !== false,
    exitIpFamily: parsed.exitIpFamily === "ipv4" || parsed.exitIpFamily === "ipv6" ? parsed.exitIpFamily : "auto",
    exitIpSources,
    exitIpSourcesCustomOrder: customOrder,
    exitIpTimeoutMs: number("exitIpTimeoutMs"),
    exitIpRetries: number("exitIpRetries"),
  };
}
