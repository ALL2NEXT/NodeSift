
import type { NodeRow } from "../../node/api.ts";
import type { NodeTestController } from "../../testing/api.ts";
import { mountNumberSetting } from "../../../shared/ui/settings-number.ts";
import { mountSegmentedSetting } from "../../../shared/ui/settings-controls.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import { REGION_LOOKUP_CONCURRENCY, type RegionSettings } from "../domain/preferences.ts";
import { REGION_LOOKUP_OPTIONS, type RegionLookupMethod } from "../domain/region.ts";
import { createRegionLookup, type QueryRegions } from "../application/service.ts";
import type { LocationElements } from "./elements.ts";

export interface RegionPanelOptions {
  dom: LocationElements;
  getOutputEntries: () => readonly NodeRow[];
  testing: NodeTestController;
  isRunning: () => boolean;
  renderOutput: () => void;
  scheduleOutputRender: () => void;
  appendLog: (message: string, isError?: boolean) => void;
  showToast: (message: string, isError?: boolean) => void;
}

interface Dependencies {
  initialSettings: RegionSettings;
  query: QueryRegions;
  selectDatabase: () => Promise<string | null>;
  saveEntryRegionMethod: (method: RegionLookupMethod) => void;
  saveExitRegionMethod: (method: RegionLookupMethod) => void;
  saveEntryRegionConcurrency: (concurrency: number) => void;
  saveExitRegionConcurrency: (concurrency: number) => void;
  saveEntryGeoIpDatabasePath: (path: string) => void;
  saveExitGeoIpDatabasePath: (path: string) => void;
}

export function mountRegionPanel({
  dom, getOutputEntries, testing, isRunning, renderOutput,
  scheduleOutputRender, appendLog, showToast,
}: RegionPanelOptions, {
  initialSettings, query, selectDatabase, saveEntryRegionMethod, saveExitRegionMethod,
  saveEntryRegionConcurrency, saveExitRegionConcurrency, saveEntryGeoIpDatabasePath, saveExitGeoIpDatabasePath,
}: Dependencies) {
  const settings = { ...initialSettings };
  const lookup = createRegionLookup({
    getOutputEntries, testing, query, appendLog,
    onNodesChanged: () => renderOutput(),
    onIpChanged: scheduleOutputRender,
    getSettings: () => settings,
  });

  const preferences = (["entry", "exit"] as const).map((side) => {
    const entry = side === "entry";
    const elements = dom[side];
    const methodKey = `${side}Method` as const;
    const concurrencyKey = `${side}Concurrency` as const;
    const databaseKey = `${side}GeoIpDatabasePath` as const;
    const persistMethod = entry ? saveEntryRegionMethod : saveExitRegionMethod;
    const persistConcurrency = entry ? saveEntryRegionConcurrency : saveExitRegionConcurrency;
    const persistDatabase = entry ? saveEntryGeoIpDatabasePath : saveExitGeoIpDatabasePath;
    const options = entry ? REGION_LOOKUP_OPTIONS : REGION_LOOKUP_OPTIONS.filter((option) => option.value !== "NODE_NAME");

    function syncSummary() {
      const method = settings[methodKey];
      const label = options.find((option) => option.value === method)?.title ?? "";
      elements.summary.textContent = method === "NODE_NAME"
        ? label
        : `${label} · 并发 ${settings[concurrencyKey]}`;
    }

    function refreshResults(refreshOutput = false) {
      lookup.queueDetectedIpRegionLookups();
      if (entry && !isRunning() && getOutputEntries().length > 0) void lookup.enrichOutputRegions();
      if (!entry || refreshOutput) renderOutput();
    }

    const concurrency = mountNumberSetting(elements.concurrency, REGION_LOOKUP_CONCURRENCY, settings[concurrencyKey],
      { unit: "个" }, (value) => {
        settings[concurrencyKey] = value;
        persistConcurrency(value);
        syncSummary();
        refreshResults();
      });

    function syncDatabase() {
      const path = settings[databaseKey];
      elements.databaseName.textContent = path.split(/[\\/]/).pop() || "内置 geoip.dat";
      elements.databaseName.title = path || "自动使用安装包内置数据库";
      elements.clearDatabase.disabled = !path;
      elements.databaseOptions.disabled = settings[methodKey] !== "LOCAL_GEOIP";
    }

    function updateDatabase(path: string) {
      settings[databaseKey] = path;
      persistDatabase(path);
      syncDatabase();
      refreshResults(true);
    }

    mountSegmentedSetting(elements.methods, options, settings[methodKey], (method) => {
      settings[methodKey] = method;
      persistMethod(method);
      syncSummary();
      syncDatabase();
      syncConcurrency();
      refreshResults();
    });
    elements.chooseDatabase.addEventListener("click", async () => {
      try {
        const path = await selectDatabase();
        if (path !== null) updateDatabase(path);
      } catch (error) {
        showToast(failureFrom(error).message || "选择 GeoIP 数据库失败", true);
      }
    });
    elements.clearDatabase.addEventListener("click", () => updateDatabase(""));
    syncDatabase();
    syncSummary();

    function syncConcurrency(busy = isRunning() || lookup.isLookupRunning()) {
      concurrency.setDisabled(busy || settings[methodKey] === "NODE_NAME");
    }
    syncConcurrency(false);
    return syncConcurrency;
  });

  return {
    ...lookup,
    refreshInputs(conversionRunning: boolean) {
      const busy = conversionRunning || lookup.isLookupRunning();
      for (const syncConcurrency of preferences) syncConcurrency(busy);
    },
  };
}
