import { readPreference, writePreference } from "../../../core/storage/preferences.ts";

const CATEGORY_KEY = "nodesift.settings-category";

export function loadSettingsCategory(): string | null {
  try {
    return readPreference(CATEGORY_KEY);
  } catch {
    return null;
  }
}

export function saveSettingsCategory(category: string): void {
  writePreference(CATEGORY_KEY, category);
}
