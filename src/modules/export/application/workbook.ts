import type { OutputTableSnapshot } from "../../../shared/model/table-export.ts";
import { writeOutputTableWorkbook } from "../data/table-excel.ts";

export function writeWorkbookBytes(snapshot: OutputTableSnapshot): Promise<Uint8Array> {
  return writeOutputTableWorkbook(snapshot);
}
