import type { OutputTableSnapshot } from "../../../shared/model/table-export.ts";

export type ExportWorkerRequest = {
  type: "xlsx";
  id: string;
  snapshot: OutputTableSnapshot;
};

export type ExportWorkerResponse =
  | { id: string; contentBase64: string; bytes: number }
  | { id: string; error: string };
