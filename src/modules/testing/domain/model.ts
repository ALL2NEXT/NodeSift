import type { NodeTestKind, NodeTestResponse } from "../../../shared/model/native-contracts.ts";
import type { ProxyNode } from "../../../shared/model/proxy-node.ts";

export interface NodeTestResultState {
  readonly state: "running" | "done" | "error" | "unavailable" | "cancelled";
  readonly result?: NodeTestResponse;
  readonly error?: string;
}

export interface LinkDetectionSettings {
  entryIpEnabled: boolean;
  entryRegionEnabled: boolean;
  entryTypeEnabled: boolean;
  exitIpEnabled: boolean;
  exitRegionEnabled: boolean;
  exitTypeEnabled: boolean;
}

export interface NodeTestController {
  getResult(entryId: string, kind: NodeTestKind): NodeTestResultState | undefined;
  getLinkDetectionSettings(): LinkDetectionSettings;
  isRunning(): boolean;
}

export interface NodeTestEntry {
  id: string;
  server: string;
  port: number;
  node: ProxyNode;
}
