import type { NodeRow } from "../../node/api.ts";

export interface OutputTableColumn {
  key: string;
  label: string;
  width: number;
  className?: string;
  renderCell: (entry: NodeRow, index: number) => HTMLTableCellElement;
  renderFooter?: (entries: readonly NodeRow[]) => HTMLTableCellElement;
}

export function textCell(
  text: string,
  className = "",
  title?: string,
): HTMLTableCellElement {
  const cell = document.createElement("td");
  cell.className = className;
  cell.textContent = text;
  if (title) cell.title = title;
  return cell;
}
