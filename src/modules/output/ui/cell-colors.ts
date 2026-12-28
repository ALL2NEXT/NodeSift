import { tableCellColors, type RGBColor } from "../domain/cell-colors.ts";

export function setTableCellColor(cell: HTMLTableCellElement, color: RGBColor) {
  const colors = tableCellColors(color);
  cell.style.backgroundColor = colors.backgroundColor;
  cell.style.color = colors.color;
}
