export interface OutputTableCellSnapshot {
  text: string;
  note?: string;
  sparklineDataUrl?: string;
  style: OutputTableCellStyleSnapshot;
}

export interface OutputTableCellStyleSnapshot {
  color: string;
  backgroundColor: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  textAlign: string;
  verticalAlign: string;
  padding: Record<"top" | "right" | "bottom" | "left", string>;
  textColor?: string;
  textFontFamily?: string;
  textFontSize?: string;
  textFontWeight?: string;
  textFontStyle?: string;
  borders: Record<"top" | "right" | "bottom" | "left", {
    color: string;
    style: string;
    width: string;
  }>;
}

export interface OutputTableSnapshot {
  headers: OutputTableCellSnapshot[];
  rows: OutputTableCellSnapshot[][];
  footer: OutputTableCellSnapshot[] | null;
  columnWidthsPx: number[];
  headerHeightPx: number;
  rowHeightsPx: number[];
  footerHeightPx: number;
}

export interface OutputExportLimits {
  maxCells?: number;
}
