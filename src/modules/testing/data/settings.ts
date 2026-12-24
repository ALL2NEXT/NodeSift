import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import type { NodeTestKind } from "../../../shared/model/native-contracts.ts";
import { normalizeIntegerSetting } from "../../../shared/model/numeric-setting.ts";
import { normalizeTestSettings, SETTINGS_SCHEMA_VERSION, TEST_CONCURRENCY, TEST_KINDS, type TestSettings } from "../domain/settings.ts";

const SETTINGS_KEY = "nodesift.node-test-settings";

function migrateConcurrency(parsed: Record<string, unknown>): Record<string, unknown> {
  const migrated = { ...parsed };
  const remembered = parsed.concurrencyValues as Partial<Record<NodeTestKind, { count?: unknown }>> | undefined;
  for (const kind of TEST_KINDS) {
    const rule = TEST_CONCURRENCY[kind];
    const activeCount = parsed[`${rule.key}Mode`] === "count" ? parsed[rule.key] : undefined;
    const linkCount = (kind === "entry" || kind === "exit") && parsed.linkTypeConcurrencyMode === "count"
      ? parsed.linkTypeConcurrency : undefined;
    // 按优先级恢复有效的固定数量。最早的单一并发字段适用于全部检测。
    migrated[rule.key] = [activeCount, remembered?.[kind]?.count, linkCount, parsed.concurrency].reduceRight<number>(
      (fallback, value) => normalizeIntegerSetting(value, { ...rule, defaultValue: fallback }), rule.defaultValue,
    );
  }
  return migrated;
}

export function loadSettings(): TestSettings {
  try {
    const raw = readPreference(SETTINGS_KEY);
    if (!raw) return normalizeTestSettings(null);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return normalizeTestSettings(null);
    const stored = parsed as Record<string, unknown>;
    const version = stored.schemaVersion;
    if (typeof version === "number" && version >= SETTINGS_SCHEMA_VERSION) return normalizeTestSettings(stored);
    const settings = normalizeTestSettings(migrateConcurrency(stored));
    saveSettings(settings);
    return settings;
  } catch {
    return normalizeTestSettings(null);
  }
}

export function saveSettings(settings: TestSettings): void {
  writePreference(SETTINGS_KEY, JSON.stringify({ ...settings, schemaVersion: SETTINGS_SCHEMA_VERSION }));
}
