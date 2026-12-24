import { REGION_LOOKUP_CONCURRENCY, type RegionSettings } from "../domain/preferences.ts";
import { readPreference, writePreference } from "../../../core/storage/preferences.ts";
import { normalizeIntegerSetting } from "../../../shared/model/numeric-setting.ts";
import {
  DEFAULT_ENTRY_REGION_METHOD,
  DEFAULT_EXIT_REGION_METHOD,
  REGION_LOOKUP_OPTIONS,
  type RegionLookupMethod,
} from "../domain/region.ts";

const ENTRY_REGION_METHOD_STORAGE_KEY = "nodesift.entry-region-method";
const EXIT_REGION_METHOD_STORAGE_KEY = "nodesift.exit-region-method";
const ENTRY_REGION_METHODS_STORAGE_KEY = "nodesift.entry-region-methods";
const EXIT_REGION_METHODS_STORAGE_KEY = "nodesift.exit-region-methods";
const ENTRY_REGION_CONCURRENCY_STORAGE_KEY = "nodesift.entry-region-concurrency";
const EXIT_REGION_CONCURRENCY_STORAGE_KEY = "nodesift.exit-region-concurrency";
const ENTRY_GEOIP_DATABASE_PATH_STORAGE_KEY =
  "nodesift.entry-geoip-database-path";
const EXIT_GEOIP_DATABASE_PATH_STORAGE_KEY = "nodesift.exit-geoip-database-path";
const LEGACY_REGION_LOOKUP_METHODS_STORAGE_KEY =
  "nodesift.region-lookup-methods";
const LEGACY_REGION_LOOKUP_CONCURRENCY_STORAGE_KEY =
  "nodesift.region-lookup-concurrency";
const LEGACY_GEOIP_DATABASE_PATH_STORAGE_KEY = "nodesift.geoip-database-path";
const LEGACY_DETECTED_IP_REGION_METHODS_STORAGE_KEY =
  "nodesift.detected-ip-region-methods";
const LEGACY_DETECTED_IP_REGION_CONCURRENCY_STORAGE_KEY =
  "nodesift.detected-ip-region-concurrency";
const LEGACY_DETECTED_IP_GEOIP_DATABASE_PATH_STORAGE_KEY =
  "nodesift.detected-ip-geoip-database-path";

const ENTRY_REGION_METHODS: RegionLookupMethod[] = REGION_LOOKUP_OPTIONS.map(
  (option) => option.value,
);
const EXIT_REGION_METHODS: RegionLookupMethod[] = [
  "LOCAL_GEOIP",
  "REMOTE_API",
];
const LEGACY_REGION_LOOKUP_METHODS: RegionLookupMethod[] = [
  "NODE_NAME",
  "LOCAL_GEOIP",
  "REMOTE_API",
];

function isRegionLookupMethod(value: unknown): value is RegionLookupMethod {
  return (
    typeof value === "string" &&
    REGION_LOOKUP_OPTIONS.some((item) => item.value === value)
  );
}

function loadRegionMethodFromStorage(
  storageKey: string,
  availableMethods: readonly RegionLookupMethod[],
  fallback: RegionLookupMethod,
): RegionLookupMethod | null {
  try {
    const stored = readPreference(storageKey);
    if (stored === null) return null;
    const parsed: unknown = JSON.parse(stored);
    return isRegionLookupMethod(parsed) && availableMethods.includes(parsed)
      ? parsed
      : fallback;
  } catch {
    return fallback;
  }
}

function loadRegionMethodsFromStorage(
  storageKey: string,
  availableMethods: readonly RegionLookupMethod[],
  fallback: readonly RegionLookupMethod[],
): RegionLookupMethod[] | null {
  try {
    const stored = readPreference(storageKey);
    if (stored === null) return null;
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed)
      ? [
          ...new Set(
            parsed
              .filter(isRegionLookupMethod)
              .filter((method) => availableMethods.includes(method)),
          ),
        ]
      : [...fallback];
  } catch {
    return [...fallback];
  }
}

function loadRegionMethodFromList(
  storageKey: string,
  availableMethods: readonly RegionLookupMethod[],
  fallback: RegionLookupMethod,
): RegionLookupMethod | null {
  const stored = loadRegionMethodsFromStorage(storageKey, availableMethods, [
    fallback,
  ]);
  if (stored === null) return null;
  return stored[0] ?? fallback;
}

function loadLegacyRegionLookupMethods(): RegionLookupMethod[] {
  return (
    loadRegionMethodsFromStorage(
      LEGACY_REGION_LOOKUP_METHODS_STORAGE_KEY,
      LEGACY_REGION_LOOKUP_METHODS,
      LEGACY_REGION_LOOKUP_METHODS,
    ) ?? [...LEGACY_REGION_LOOKUP_METHODS]
  );
}

function loadLegacyDetectedIpRegionMethods(): RegionLookupMethod[] {
  return (
    loadRegionMethodsFromStorage(
      LEGACY_DETECTED_IP_REGION_METHODS_STORAGE_KEY,
      EXIT_REGION_METHODS,
      EXIT_REGION_METHODS,
    ) ??
    loadLegacyRegionLookupMethods().filter(
      (method) => method !== "NODE_NAME",
    )
  );
}

function loadEntryRegionMethod(): RegionLookupMethod {
  const stored = loadRegionMethodFromStorage(
    ENTRY_REGION_METHOD_STORAGE_KEY,
    ENTRY_REGION_METHODS,
    DEFAULT_ENTRY_REGION_METHOD,
  );
  if (stored !== null) return stored;
  const ordered = loadRegionMethodFromList(
    ENTRY_REGION_METHODS_STORAGE_KEY,
    ENTRY_REGION_METHODS,
    DEFAULT_ENTRY_REGION_METHOD,
  );
  if (ordered !== null) return ordered;
  const legacyNodeMethods = loadLegacyRegionLookupMethods();
  if (legacyNodeMethods.includes("NODE_NAME")) return "NODE_NAME";
  return (
    loadLegacyDetectedIpRegionMethods()[0] ?? DEFAULT_ENTRY_REGION_METHOD
  );
}

function loadExitRegionMethod(): RegionLookupMethod {
  const stored = loadRegionMethodFromStorage(
    EXIT_REGION_METHOD_STORAGE_KEY,
    EXIT_REGION_METHODS,
    DEFAULT_EXIT_REGION_METHOD,
  );
  if (stored !== null) return stored;
  const ordered = loadRegionMethodFromList(
    EXIT_REGION_METHODS_STORAGE_KEY,
    EXIT_REGION_METHODS,
    DEFAULT_EXIT_REGION_METHOD,
  );
  if (ordered !== null) return ordered;
  return (
    loadLegacyDetectedIpRegionMethods()[0] ?? DEFAULT_EXIT_REGION_METHOD
  );
}

function storedRegionConcurrency(storageKey: string): number | null {
  try {
    const raw = readPreference(storageKey);
    if (raw === null) return null;
    return normalizeIntegerSetting(raw, REGION_LOOKUP_CONCURRENCY);
  } catch {
    return REGION_LOOKUP_CONCURRENCY.defaultValue;
  }
}

function loadEntryRegionConcurrency(): number {
  return (
    storedRegionConcurrency(ENTRY_REGION_CONCURRENCY_STORAGE_KEY) ??
    storedRegionConcurrency(
      LEGACY_DETECTED_IP_REGION_CONCURRENCY_STORAGE_KEY,
    ) ??
    storedRegionConcurrency(LEGACY_REGION_LOOKUP_CONCURRENCY_STORAGE_KEY) ??
    REGION_LOOKUP_CONCURRENCY.defaultValue
  );
}

function loadExitRegionConcurrency(): number {
  return (
    storedRegionConcurrency(EXIT_REGION_CONCURRENCY_STORAGE_KEY) ??
    storedRegionConcurrency(
      LEGACY_DETECTED_IP_REGION_CONCURRENCY_STORAGE_KEY,
    ) ??
    REGION_LOOKUP_CONCURRENCY.defaultValue
  );
}

function loadEntryGeoIpDatabasePath(): string {
  try {
    const stored = readPreference(
      ENTRY_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    if (stored !== null) return stored;
    const nodePath = readPreference(
      LEGACY_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    const detectedPath = readPreference(
      LEGACY_DETECTED_IP_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    return nodePath ?? detectedPath ?? "";
  } catch {
    return "";
  }
}

function loadExitGeoIpDatabasePath(): string {
  try {
    const stored = readPreference(
      EXIT_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    if (stored !== null) return stored;
    const detectedPath = readPreference(
      LEGACY_DETECTED_IP_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    const nodePath = readPreference(
      LEGACY_GEOIP_DATABASE_PATH_STORAGE_KEY,
    );
    return detectedPath ?? nodePath ?? "";
  } catch {
    return "";
  }
}

export function loadRegionSettings(): RegionSettings {
  return {
    entryMethod: loadEntryRegionMethod(),
    exitMethod: loadExitRegionMethod(),
    entryConcurrency: loadEntryRegionConcurrency(),
    exitConcurrency: loadExitRegionConcurrency(),
    entryGeoIpDatabasePath: loadEntryGeoIpDatabasePath(),
    exitGeoIpDatabasePath: loadExitGeoIpDatabasePath(),
  };
}

export function saveEntryRegionMethod(method: RegionLookupMethod) {
  writePreference(ENTRY_REGION_METHOD_STORAGE_KEY, JSON.stringify(method));
}

export function saveExitRegionMethod(method: RegionLookupMethod) {
  writePreference(EXIT_REGION_METHOD_STORAGE_KEY, JSON.stringify(method));
}

export function saveEntryRegionConcurrency(concurrency: number) {
  writePreference(
    ENTRY_REGION_CONCURRENCY_STORAGE_KEY,
    String(concurrency),
  );
}

export function saveExitRegionConcurrency(concurrency: number) {
  writePreference(
    EXIT_REGION_CONCURRENCY_STORAGE_KEY,
    String(concurrency),
  );
}

export function saveEntryGeoIpDatabasePath(path: string) {
  writePreference(ENTRY_GEOIP_DATABASE_PATH_STORAGE_KEY, path);
}

export function saveExitGeoIpDatabasePath(path: string) {
  writePreference(EXIT_GEOIP_DATABASE_PATH_STORAGE_KEY, path);
}

export function migrateRegionSettings(settings: RegionSettings) {
  try {
    const entries: Array<[string, string]> = [
      [ENTRY_REGION_METHOD_STORAGE_KEY, JSON.stringify(settings.entryMethod)],
      [EXIT_REGION_METHOD_STORAGE_KEY, JSON.stringify(settings.exitMethod)],
      [ENTRY_REGION_CONCURRENCY_STORAGE_KEY, String(settings.entryConcurrency)],
      [EXIT_REGION_CONCURRENCY_STORAGE_KEY, String(settings.exitConcurrency)],
      [ENTRY_GEOIP_DATABASE_PATH_STORAGE_KEY, settings.entryGeoIpDatabasePath],
      [EXIT_GEOIP_DATABASE_PATH_STORAGE_KEY, settings.exitGeoIpDatabasePath],
    ];
    for (const [key, value] of entries) {
      if (readPreference(key) === null)
        writePreference(key, value);
    }
  } catch {
    // 存储不可用时继续使用启动时读取到的兼容设置。
  }
}
