import { getElement } from "../../../shared/ui/element.ts";

export function getOutputElements() {
  return {
    outputColumnVisibilityGroups: Array.from(
      document.querySelectorAll<HTMLDivElement>("[data-output-column-group]"),
    ),
    outputColumnAutoFitEnabled: getElement<HTMLInputElement>(
      "output-column-auto-fit-enabled",
    ),
    outputEmptyState: getElement<HTMLDivElement>("output-empty-state"),
    outputTableWrap: getElement<HTMLDivElement>("output-table-wrap"),
    outputTable: getElement<HTMLTableElement>("output-table"),
    outputTableColumns: getElement<HTMLElement>("output-table-columns"),
    outputTableHead: getElement<HTMLTableSectionElement>("output-table-head"),
    outputTableBody: getElement<HTMLTableSectionElement>("output-table-body"),
    outputTableFoot: getElement<HTMLTableSectionElement>("output-table-foot"),
  };
}

export type OutputElements = ReturnType<typeof getOutputElements>;
