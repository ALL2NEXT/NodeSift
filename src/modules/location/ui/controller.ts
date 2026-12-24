import type { NodeRow } from "../../node/api.ts";
import type { NodeTestController } from "../../testing/api.ts";
import { mountNumberSetting } from "../../../shared/ui/settings-number.ts";
import { mountSegmentedSetting } from "../../../shared/ui/settings-controls.ts";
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
}

interface Dependencies {
  initialSettings: RegionSettings;
  query: QueryRegions;
  saveEntryRegionMethod: (method: RegionLookupMethod) => void;
  saveExitRegionMethod: (method: RegionLookupMethod) => void;
  saveEntryRegionConcurrency: (concurrency: number) => void;
  saveExitRegionConcurrency: (concurrency: number) => void;
}

export function mountRegionPanel({
  dom, getOutputEntries, testing, isRunning, renderOutput,
  scheduleOutputRender, appendLog,
}: RegionPanelOptions, {
  initialSettings, query, saveEntryRegionMethod, saveExitRegionMethod,
  saveEntryRegionConcurrency, saveExitRegionConcurrency,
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
    const persistMethod = entry ? saveEntryRegionMethod : saveExitRegionMethod;
    const persistConcurrency = entry ? saveEntryRegionConcurrency : saveExitRegionConcurrency;
    const options = entry ? REGION_LOOKUP_OPTIONS : REGION_LOOKUP_OPTIONS.filter((option) => option.value !== "NODE_NAME");

    function syncSummary() {
      const method = settings[methodKey];
      const label = options.find((option) => option.value === method)?.title ?? "";
      elements.summary.textContent = method === "NODE_NAME"
        ? label
        : `${label} · 并发 ${settings[concurrencyKey]}`;
    }

    function refreshResults() {
      lookup.queueDetectedIpRegionLookups();
      if (entry && !isRunning() && getOutputEntries().length > 0) void lookup.enrichOutputRegions();
      if (!entry) renderOutput();
    }

    const concurrency = mountNumberSetting(elements.concurrency, REGION_LOOKUP_CONCURRENCY, settings[concurrencyKey],
      { unit: "个" }, (value) => {
        settings[concurrencyKey] = value;
        persistConcurrency(value);
        syncSummary();
        refreshResults();
      });

    mountSegmentedSetting(elements.methods, options, settings[methodKey], (method) => {
      settings[methodKey] = method;
      persistMethod(method);
      syncSummary();
      syncConcurrency();
      refreshResults();
    });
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
