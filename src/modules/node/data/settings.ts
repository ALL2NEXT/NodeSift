
import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import { PROXY_PROTOCOL_OPTIONS } from "../../../shared/model/proxy-protocols.ts";
import { ISO_COUNTRY_CODES, UNKNOWN_REGION_CODE } from "../../../shared/model/region-codes.ts";
import type { CleaningSettings, NodeCleaningRules } from "../domain/model.ts";
import { normalizeCleaningSettings, normalizeNodeCleaningRules } from "../domain/preferences.ts";

const CLEANING_SETTINGS_STORAGE_KEY = "nodesift.cleaning-settings";
const CLEANING_RULES_STORAGE_KEY = "nodesift.node-cleaning-list-rules.v1";
const LEGACY_NODE_TEST_SETTINGS_STORAGE_KEY = "nodesift.node-test-settings";
const LEGACY_OUTPUT_FILTER_STORAGE_KEY = "nodesift.output-filter";
const LEGACY_OUTPUT_FILTER_ENABLED_STORAGE_KEY = "nodesift.output-filter-enabled.v1";

export function loadCleaningSettings(): CleaningSettings {
  try {
    const stored = readPreference(CLEANING_SETTINGS_STORAGE_KEY);
    if (stored !== null) {
      const parsed: unknown = JSON.parse(stored);
      if (typeof parsed === "object" && parsed !== null) {
        return normalizeCleaningSettings(parsed as Partial<CleaningSettings>);
      }
    }

    const legacy = readPreference(LEGACY_NODE_TEST_SETTINGS_STORAGE_KEY);
    if (legacy !== null) {
      const parsed: unknown = JSON.parse(legacy);
      if (typeof parsed === "object" && parsed !== null) {
        const legacyThreshold = (parsed as Record<string, unknown>).bandwidthAutoDeleteThresholdMbps;
        if (legacyThreshold !== undefined) {
          const settings = normalizeCleaningSettings({
            bandwidthFailureThresholdMbps: legacyThreshold,
          });
          saveCleaningSettings(settings);
          return settings;
        }
      }
    }
  } catch {
    // 使用默认清洗阈值继续运行。
  }
  return normalizeCleaningSettings();
}

export function saveCleaningSettings(settings: CleaningSettings) {
  writePreference(CLEANING_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

function migrateCleaningListMode(parsed: Record<string, unknown>): Record<string, unknown> {
  if (parsed.mode !== "whitelist") return parsed;
  const next = { ...parsed };
  if (parsed.protocolsEnabled === true) {
    const selected = new Set(Array.isArray(parsed.protocols) ? parsed.protocols : []);
    next.protocols = PROXY_PROTOCOL_OPTIONS
      .map(({ value }) => value)
      .filter((value) => !selected.has(value));
  }
  if (parsed.regionsEnabled === true) {
    const selected = new Set(Array.isArray(parsed.regions) ? parsed.regions : []);
    next.regions = [...ISO_COUNTRY_CODES, UNKNOWN_REGION_CODE].filter((code) => !selected.has(code));
  }
  delete next.mode;
  return next;
}

function migrateLegacyOutputFilter(): NodeCleaningRules | null {
  try {
    const stored = readPreference(LEGACY_OUTPUT_FILTER_STORAGE_KEY);
    if (stored === null) return null;
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    const rawProtocols = Array.isArray(candidate.protocols) ? candidate.protocols : [];
    const rawRegions = Array.isArray(candidate.countries) ? candidate.countries : [];
    const protocolsEnabled = typeof candidate.protocolsEnabled === "boolean"
      ? candidate.protocolsEnabled
      : rawProtocols.length > 0;
    const regionsEnabled = typeof candidate.countriesEnabled === "boolean"
      ? candidate.countriesEnabled
      : rawRegions.length > 0;
    const filterEnabled = readPreference(LEGACY_OUTPUT_FILTER_ENABLED_STORAGE_KEY) !== "false";
    const rules = normalizeNodeCleaningRules(migrateCleaningListMode({
      mode: protocolsEnabled || regionsEnabled ? "whitelist" : "blacklist",
      protocolsEnabled: filterEnabled && protocolsEnabled,
      protocols: rawProtocols,
      regionsEnabled: filterEnabled && regionsEnabled,
      regions: rawRegions,
    }));
    saveNodeCleaningRules(rules);
    return rules;
  } catch {
    return null;
  }
}

export function loadNodeCleaningRules(): NodeCleaningRules {
  try {
    const stored = readPreference(CLEANING_RULES_STORAGE_KEY);
    if (stored !== null) {
      const parsed: unknown = JSON.parse(stored);
      if (typeof parsed === "object" && parsed !== null)
        return normalizeNodeCleaningRules(migrateCleaningListMode(parsed as Record<string, unknown>));
    }
  } catch {
    // 无效规则使用迁移结果或默认值。
  }
  return migrateLegacyOutputFilter() ?? normalizeNodeCleaningRules();
}

export function saveNodeCleaningRules(rules: NodeCleaningRules) {
  writePreference(CLEANING_RULES_STORAGE_KEY, JSON.stringify(rules));
}
