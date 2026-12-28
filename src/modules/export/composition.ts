import { createOutputActions, type OutputActionsDependencies } from "./application/actions.ts";
import { writeWorkbookInWorker } from "./data/worker-client.ts";
import { getExportElements } from "./ui/elements.ts";
import { mountDropdownMenu } from "../../shared/ui/menu.ts";

export function mountExport(
  options: Omit<OutputActionsDependencies, "setExportInProgress" | "writeWorkbook"> & {
    createWorker: () => Worker;
  },
) {
  const dom = getExportElements();
  mountDropdownMenu(document.getElementById("export-menu")!);
  let exporting = false;
  function refreshButtons() {
    dom.exportTableButton.disabled = exporting;
    dom.exportTablePngButton.disabled = exporting;
    dom.exportRunLogButton.disabled = exporting;
    dom.exportLossyLogButton.disabled = exporting;
  }
  const { createWorker, ...dependencies } = options;
  const actions = createOutputActions({
    ...dependencies,
    writeWorkbook: snapshot => writeWorkbookInWorker(createWorker, snapshot),
    setExportInProgress(inProgress) {
      exporting = inProgress;
      refreshButtons();
    },
  });
  dom.copyButton.addEventListener("click", () => void actions.copyOutput());
  dom.saveButton.addEventListener("click", () => void actions.saveOutput());
  dom.exportTableButton.addEventListener("click", () => void actions.saveOutputTableAsExcel());
  dom.exportTablePngButton.addEventListener("click", () => void actions.saveOutputTableAsPng());
  dom.exportRunLogButton.addEventListener("click", () => void actions.saveRunLog());
  dom.exportLossyLogButton.addEventListener("click", () => void actions.saveLossyConversionLog());
  return { refreshButtons };
}
