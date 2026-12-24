import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import { normalizeRenameSettings, RENAME_SETTINGS_SCHEMA_VERSION } from "../domain/preferences.ts";
import type { RenameSettings } from "../domain/model.ts";

const SETTINGS_KEY = "nodesift.batch-rename-settings";
const LEGACY_TEST_SETTINGS_KEY = "nodesift.node-test-settings";

function parsePreference(key: string): unknown {
  const raw = readPreference(key);
  return raw === null ? null : JSON.parse(raw) as unknown;
}

export function loadRenameSettings(): RenameSettings {
  try {
    const stored = parsePreference(SETTINGS_KEY);
    if (stored !== null && typeof stored === "object" &&
        (stored as { schemaVersion?: unknown }).schemaVersion === RENAME_SETTINGS_SCHEMA_VERSION) {
      return normalizeRenameSettings(stored);
    }
    let legacyLinkType: unknown;
    try {
      const legacyTesting = parsePreference(LEGACY_TEST_SETTINGS_KEY);
      if (legacyTesting && typeof legacyTesting === "object") {
        legacyLinkType = (legacyTesting as Record<string, unknown>).linkType;
      }
    } catch {
      // 历史测试设置损坏时，仍可迁移重命名设置。
    }
    const settings = normalizeRenameSettings(stored, legacyLinkType);
    saveRenameSettings(settings);
    return settings;
  } catch {
    return normalizeRenameSettings(null);
  }
}

export function saveRenameSettings(settings: RenameSettings): void {
  writePreference(SETTINGS_KEY, JSON.stringify({
    schemaVersion: RENAME_SETTINGS_SCHEMA_VERSION,
    ...settings,
  }));
}
