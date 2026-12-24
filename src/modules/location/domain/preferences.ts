import type { RegionLookupMethod } from "./region.ts";
import type { IntegerSetting } from "../../../shared/model/numeric-setting.ts";

export const REGION_LOOKUP_CONCURRENCY = { min: 1, max: 512, defaultValue: 8 } satisfies IntegerSetting;

export interface RegionSettings {
  entryMethods: RegionLookupMethod[];
  exitMethods: RegionLookupMethod[];
  entryConcurrency: number;
  exitConcurrency: number;
  entryGeoIpDatabasePath: string;
  exitGeoIpDatabasePath: string;
}
