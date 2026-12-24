import { invokeNative } from "../../core/ipc/transport.ts";
import { loadRegionSettings, migrateRegionSettings, saveEntryRegionConcurrency, saveEntryRegionMethod,
  saveExitRegionConcurrency, saveExitRegionMethod,
} from "./data/settings.ts";
import { mountRegionPanel, type RegionPanelOptions } from "./ui/controller.ts";
import { getLocationElements } from "./ui/elements.ts";

export function mountLocation(options: Omit<RegionPanelOptions, "dom">) {
  const initialSettings = loadRegionSettings();
  migrateRegionSettings(initialSettings);
  return mountRegionPanel({ ...options, dom: getLocationElements() }, {
    initialSettings, saveEntryRegionConcurrency, saveEntryRegionMethod,
    saveExitRegionConcurrency, saveExitRegionMethod,
    query: request => invokeNative("lookup_node_regions", request),
  });
}
