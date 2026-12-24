import { invokeNative } from "../../core/ipc/transport.ts";
import { open } from "../../core/desktop/dialog.ts";
import { loadRegionSettings, migrateRegionSettings, saveEntryRegionConcurrency, saveEntryRegionMethod,
  saveEntryGeoIpDatabasePath, saveExitRegionConcurrency, saveExitRegionMethod, saveExitGeoIpDatabasePath,
} from "./data/settings.ts";
import { mountRegionPanel, type RegionPanelOptions } from "./ui/controller.ts";
import { getLocationElements } from "./ui/elements.ts";

export function mountLocation(options: Omit<RegionPanelOptions, "dom">) {
  const initialSettings = loadRegionSettings();
  migrateRegionSettings(initialSettings);
  return mountRegionPanel({ ...options, dom: getLocationElements() }, {
    initialSettings, saveEntryRegionConcurrency, saveEntryRegionMethod, saveEntryGeoIpDatabasePath,
    saveExitRegionConcurrency, saveExitRegionMethod, saveExitGeoIpDatabasePath,
    query: request => invokeNative("lookup_node_regions", request),
    selectDatabase: () => open({
      multiple: false, directory: false,
      filters: [{ name: "Xray / V2Ray GeoIP 数据库", extensions: ["dat"] }],
    }),
  });
}
