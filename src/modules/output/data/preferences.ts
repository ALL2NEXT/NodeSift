import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import { OUTPUT_COLUMN_MIN_WIDTH } from "../domain/columns.ts";
const OUTPUT_COLUMN_WIDTHS_STORAGE_KEY =
  "nodesift.output-table-column-widths.v2";
const OUTPUT_COLUMN_AUTO_FIT_STORAGE_KEY =
  "nodesift.output-table-auto-fit-enabled.v1";
const OUTPUT_COLUMN_VISIBILITY_STORAGE_KEY =
  "nodesift.output-table-column-visibility.v1";
const OUTPUT_COLUMN_GROUP_VISIBILITY_STORAGE_KEY =
  "nodesift.output-table-column-group-visibility.v1";

export function loadOutputColumnWidths(): Record<string, number> {
  try {
    const storedWidths = readPreference(
      OUTPUT_COLUMN_WIDTHS_STORAGE_KEY,
    );
    if (storedWidths !== null) {
      const parsed: unknown = JSON.parse(storedWidths);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        return Object.fromEntries(
          Object.entries(parsed)
            .filter(
              (entry): entry is [string, number] =>
                typeof entry[1] === "number" &&
                Number.isFinite(entry[1]) &&
                entry[1] > 0,
            )
            .map(([key, width]) => [
              key,
              Math.max(OUTPUT_COLUMN_MIN_WIDTH, width),
            ]),
        );
      }
    }
  } catch {
    return {};
  }
  return {};
}

export function saveOutputColumnWidths(widths: Record<string, number>) {
  writePreference(
    OUTPUT_COLUMN_WIDTHS_STORAGE_KEY,
    JSON.stringify(widths),
  );
}

export function loadOutputColumnAutoFitEnabled(): boolean {
  try {
    const stored = readPreference(OUTPUT_COLUMN_AUTO_FIT_STORAGE_KEY);
    return stored === null ? true : stored === "true";
  } catch {
    return true;
  }
}

export function saveOutputColumnAutoFitEnabled(enabled: boolean) {
  writePreference(OUTPUT_COLUMN_AUTO_FIT_STORAGE_KEY, String(enabled));
}

export function loadOutputColumnVisibility(): Record<string, boolean> {
  try {
    const storedVisibility = readPreference(
      OUTPUT_COLUMN_VISIBILITY_STORAGE_KEY,
    );
    if (storedVisibility !== null) {
      const parsed: unknown = JSON.parse(storedVisibility);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        return Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, boolean] =>
              typeof entry[1] === "boolean",
          ),
        );
      }
    }
  } catch {
    return {};
  }
  return {};
}

export function saveOutputColumnVisibility(
  visibility: Record<string, boolean>,
) {
  writePreference(
    OUTPUT_COLUMN_VISIBILITY_STORAGE_KEY,
    JSON.stringify(visibility),
  );
}

export function loadOutputColumnGroupVisibility(): Record<string, boolean> {
  try {
    const storedVisibility = readPreference(
      OUTPUT_COLUMN_GROUP_VISIBILITY_STORAGE_KEY,
    );
    if (storedVisibility !== null) {
      const parsed: unknown = JSON.parse(storedVisibility);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        return Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, boolean] =>
              typeof entry[1] === "boolean",
          ),
        );
      }
    }
  } catch {
    return {};
  }
  return {};
}

export function saveOutputColumnGroupVisibility(
  visibility: Record<string, boolean>,
) {
  writePreference(
    OUTPUT_COLUMN_GROUP_VISIBILITY_STORAGE_KEY,
    JSON.stringify(visibility),
  );
}
