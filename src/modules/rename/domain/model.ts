import type { NodeRow } from "../../node/api.ts";

export type RenameNode = Pick<NodeRow, "id" | "protocol">;

export interface EntryRenameSettings {
  type: boolean;
}

export interface ExitRenameSettings {
  type: boolean;
  unlockSummary: boolean;
}

export interface RouteRenameSettings {
  protocol: boolean;
  number: boolean;
}

export interface RenameSettings {
  simplifyDirectNodes: boolean;
  entry: EntryRenameSettings;
  exit: ExitRenameSettings;
  route: RouteRenameSettings;
}

