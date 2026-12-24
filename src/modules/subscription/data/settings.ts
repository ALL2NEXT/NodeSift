import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import { normalizeSubscriptionSettings, type SubscriptionSettings } from "../domain/preferences.ts";

const SETTINGS_KEY = "nodesift.subscription-settings";

export function loadSubscriptionSettings(): SubscriptionSettings {
  try {
    const raw = readPreference(SETTINGS_KEY);
    const stored: unknown = raw === null ? null : JSON.parse(raw);
    if (stored && typeof stored === "object" && ("concurrencyMode" in stored || "concurrencyValues" in stored)) {
      const legacy = stored as { concurrency?: unknown; concurrencyValues?: { fixed?: unknown } };
      const settings = normalizeSubscriptionSettings({ ...stored, concurrency: legacy.concurrency ?? legacy.concurrencyValues?.fixed });
      saveSubscriptionSettings(settings);
      return settings;
    }
    return normalizeSubscriptionSettings(stored);
  } catch {
    return normalizeSubscriptionSettings(null);
  }
}

export function saveSubscriptionSettings(settings: SubscriptionSettings): void {
  writePreference(SETTINGS_KEY, JSON.stringify(settings));
}
