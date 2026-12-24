
import { normalizeIntegerSetting, type IntegerSetting } from "../../../shared/model/numeric-setting.ts";
import { PROXY_PROTOCOL_OPTIONS } from "../../../shared/model/proxy-protocols.ts";
import type { CleaningSettings, NodeCleaningRules } from "./model.ts";

export const CLEANING_THRESHOLD_SETTINGS = {
  tcpingFailureThresholdMs: { min: 1, max: 120_000, defaultValue: 1_000 },
  lossRateFailureThresholdPercent: { min: 0, max: 100, defaultValue: 10 },
  url204FailureThresholdMs: { min: 1, max: 120_000, defaultValue: 1_000 },
  bandwidthFailureThresholdMbps: { min: 1, max: 10_000, defaultValue: 1 },
} satisfies Record<keyof CleaningSettings, IntegerSetting>;

export function normalizeCleaningSettings(input: Partial<Record<keyof CleaningSettings, unknown>> = {}): CleaningSettings {
  return {
    tcpingFailureThresholdMs: normalizeIntegerSetting(input.tcpingFailureThresholdMs, CLEANING_THRESHOLD_SETTINGS.tcpingFailureThresholdMs),
    lossRateFailureThresholdPercent: normalizeIntegerSetting(input.lossRateFailureThresholdPercent, CLEANING_THRESHOLD_SETTINGS.lossRateFailureThresholdPercent),
    url204FailureThresholdMs: normalizeIntegerSetting(input.url204FailureThresholdMs, CLEANING_THRESHOLD_SETTINGS.url204FailureThresholdMs),
    bandwidthFailureThresholdMbps: normalizeIntegerSetting(input.bandwidthFailureThresholdMbps, CLEANING_THRESHOLD_SETTINGS.bandwidthFailureThresholdMbps),
  };
}

const CLEANING_PROTOCOLS = new Set(PROXY_PROTOCOL_OPTIONS.map(({ value }) => value));

export function normalizeNodeCleaningRules(
  input: Partial<Record<keyof NodeCleaningRules, unknown>> & { failedTestsEnabled?: unknown } = {},
): NodeCleaningRules {
  const protocols = Array.isArray(input.protocols)
    ? [...new Set(input.protocols.filter(
        (value): value is NodeCleaningRules["protocols"][number] =>
          typeof value === "string" && CLEANING_PROTOCOLS.has(value as NodeCleaningRules["protocols"][number]),
      ))]
    : [];
  const regions = Array.isArray(input.regions)
    ? [...new Set(input.regions.flatMap((value) => {
        if (typeof value !== "string") return [];
        const code = value.trim().toUpperCase();
        return code === "??" || /^[A-Z]{2}$/.test(code) ? [code] : [];
      }))]
    : [];
  const legacyFailedTestsEnabled = input.failedTestsEnabled === true;
  const failureRule = (value: unknown) =>
    typeof value === "boolean" ? value : legacyFailedTestsEnabled;
  return {
    protocolsEnabled: input.protocolsEnabled === true,
    protocols,
    regionsEnabled: input.regionsEnabled === true,
    regions,
    failedTcpingEnabled: failureRule(input.failedTcpingEnabled),
    failedLossEnabled: failureRule(input.failedLossEnabled),
    failedUrl204Enabled: failureRule(input.failedUrl204Enabled),
    failedBandwidthEnabled: failureRule(input.failedBandwidthEnabled),
    duplicatesEnabled: input.duplicatesEnabled === true,
  };
}
