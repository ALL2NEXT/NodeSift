import type { RenameSettings } from "./model.ts";

export const RENAME_SETTINGS_SCHEMA_VERSION = 6;

export const DEFAULT_RENAME_SETTINGS: RenameSettings = {
  simplifyDirectNodes: false,
  entry: { type: true },
  exit: { type: true },
  route: {
    protocol: true,
    number: false,
  },
};

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoolean(record: RecordValue, key: string, fallback: boolean): boolean {
  return typeof record[key] === "boolean" ? record[key] as boolean : fallback;
}

function normalizeVersioned(value: RecordValue): RenameSettings {
  const entry = isRecord(value.entry) ? value.entry : {};
  const exit = isRecord(value.exit) ? value.exit : {};
  const route = isRecord(value.route) ? value.route : {};
  return {
    simplifyDirectNodes: readBoolean(value, "simplifyDirectNodes", DEFAULT_RENAME_SETTINGS.simplifyDirectNodes),
    entry: {
      type: readBoolean(entry, "type", DEFAULT_RENAME_SETTINGS.entry.type),
    },
    exit: {
      type: readBoolean(exit, "type", DEFAULT_RENAME_SETTINGS.exit.type),
    },
    route: {
      protocol: readBoolean(route, "protocol", DEFAULT_RENAME_SETTINGS.route.protocol),
      number: readBoolean(route, "number", DEFAULT_RENAME_SETTINGS.route.number),
    },
  };
}

function normalizeLegacyRenameSettings(old: RecordValue, legacyLinkType: unknown): RenameSettings {
  const linkType = typeof old.linkType === "boolean"
    ? old.linkType
    : typeof legacyLinkType === "boolean"
      ? legacyLinkType
      : DEFAULT_RENAME_SETTINGS.entry.type;
  return {
    simplifyDirectNodes: DEFAULT_RENAME_SETTINGS.simplifyDirectNodes,
    entry: {
      type: readBoolean(old, "entry", linkType),
    },
    exit: {
      type: readBoolean(old, "exit", linkType),
    },
    route: {
      protocol: DEFAULT_RENAME_SETTINGS.route.protocol,
      number: DEFAULT_RENAME_SETTINGS.route.number,
    },
  };
}

export function normalizeRenameSettings(value: unknown, legacyLinkType?: unknown): RenameSettings {
  const stored = isRecord(value) ? value : {};
  const version = stored.schemaVersion;
  if (typeof version === "number" && version >= 2 && version <= RENAME_SETTINGS_SCHEMA_VERSION) {
    return normalizeVersioned(stored);
  }
  return normalizeLegacyRenameSettings(stored, legacyLinkType);
}
