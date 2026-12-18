import type { RegionView } from "../../location/api.ts";
import type { NodeCollection, NodeRow, RenameEncoder } from "../../node/api.ts";
import type { NodeTestController } from "../../testing/api.ts";
import { buildRenameName } from "../domain/engine.ts";
import type { RenameSettings } from "../domain/model.ts";

export interface RenameInputOptions {
  entries: readonly NodeRow[];
  settings: RenameSettings;
  testing: Pick<NodeTestController, "getResult">;
  regions: Pick<RegionView, "getNodeRegionSummary" | "isNodeLookupRunning">;
}

export interface RenameOperationOptions extends RenameInputOptions {
  nodes: NodeCollection;
  encode: RenameEncoder;
  isConversionRunning: () => boolean;
}

export function buildRenameNames({ entries, settings, testing, regions }: RenameInputOptions): Map<string, string> {
  const names = new Map<string, string>();
  entries.forEach((entry, index) => {
    names.set(entry.id, buildRenameName(entry, settings, testing, regions, index + 1));
  });
  return names;
}

export function renameNodes(options: RenameOperationOptions): number {
  if (options.isConversionRunning() || options.regions.isNodeLookupRunning()) return 0;
  return options.nodes.rename(buildRenameNames(options), options.encode);
}
