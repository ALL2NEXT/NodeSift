import type { NodeRow } from "../../node/api.ts";
import { textCell, type OutputTableColumn } from "./column.ts";
import type { OutputElements } from "./elements.ts";
import {
  OUTPUT_TABLE_OVERSCAN_ROWS,
  OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE,
  OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD,
} from "../domain/columns.ts";

interface OutputTableViewDependencies {
  dom: OutputElements;
  outputTableColumns: () => OutputTableColumn[];
  getColumnVisibility: () => Readonly<Record<string, boolean>>;
  applyColumnWidths: () => void;
  getOutputEntries: () => readonly NodeRow[];
  renderOutput: () => void;
}

export function createOutputTableView({
  dom, outputTableColumns, getColumnVisibility, applyColumnWidths,
  getOutputEntries, renderOutput,
}: OutputTableViewDependencies) {
  let renderedOutputColumns: OutputTableColumn[] = [];
  let renderedOutputColumnSignature = "";
  let renderedOutputRowRange = { start: -1, end: -1 };
  let outputTableRowsFrame: number | null = null;
  let outputTableLastScrollTop = 0;
  let outputRenderFrame: number | null = null;

  function renderOutputTableHeader(): boolean {
    const visibility = getColumnVisibility();
    const columns = outputTableColumns().filter(
      (column) => visibility[column.key] !== false,
    );
    const signature = JSON.stringify(
      columns.map(({ key, label, width }) => [key, label, width]),
    );
    if (signature === renderedOutputColumnSignature) return false;

    renderedOutputColumns = columns;
    renderedOutputColumnSignature = signature;

    const colElements = renderedOutputColumns.map((column) => {
      const col = document.createElement("col");
      col.dataset.columnKey = column.key;
      col.dataset.defaultWidth = `${column.width}`;
      return col;
    });
    const fillerCol = document.createElement("col");
    fillerCol.className = "output-table-filler";
    dom.outputTableColumns.replaceChildren(...colElements, fillerCol);

    const headerRow = document.createElement("tr");
    for (const column of renderedOutputColumns) {
      const header = document.createElement("th");
      header.scope = "col";
      header.className = column.className ?? "";
      header.dataset.columnKey = column.key;
      header.textContent = column.label;
      const handle = document.createElement("span");
      handle.className = "output-column-resizer";
      handle.dataset.columnKey = column.key;
      handle.dataset.defaultWidth = `${column.width}`;
      handle.setAttribute("role", "separator");
      handle.setAttribute("aria-orientation", "vertical");
      handle.setAttribute("aria-label", `调整${column.label}列宽`);
      handle.tabIndex = 0;
      header.append(handle);
      headerRow.append(header);
    }
    const fillerHeader = document.createElement("th");
    fillerHeader.className = "output-table-filler";
    fillerHeader.setAttribute("aria-hidden", "true");
    headerRow.append(fillerHeader);
    dom.outputTableHead.replaceChildren(headerRow);

    applyColumnWidths();
    return true;
  }

  function renderOutputTableFooter(entries: readonly NodeRow[]) {
    if (entries.length === 0) {
      dom.outputTableFoot.replaceChildren();
    } else {
      const summaryRow = document.createElement("tr");
      for (const column of renderedOutputColumns) {
        let cell: HTMLTableCellElement;
        if (column.key === "name")
          cell = textCell("节点统计", "output-table-summary-label");
        else if (column.renderFooter) cell = column.renderFooter(entries);
        else cell = textCell("", "output-table-summary-empty");
        cell.dataset.columnKey = column.key;
        summaryRow.append(cell);
      }
      const filler = document.createElement("td");
      filler.className = "output-table-filler";
      filler.setAttribute("aria-hidden", "true");
      summaryRow.append(filler);
      dom.outputTableFoot.replaceChildren(summaryRow);
    }
  }

  function renderOutputTableRow(
    entry: NodeRow,
    index: number,
  ): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.dataset.nodeId = entry.id;
    const cells = renderedOutputColumns.map((column) => {
      const cell = column.renderCell(entry, index);
      cell.dataset.columnKey = column.key;
      if (column.className) cell.classList.add(...column.className.split(/\s+/).filter(Boolean));
      return cell;
    });
    row.append(...cells);
    const fillerCell = document.createElement("td");
    fillerCell.className = "output-table-filler";
    fillerCell.setAttribute("aria-hidden", "true");
    row.append(fillerCell);
    return row;
  }

  function createOutputTableSpacer(height: number): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.className = "output-table-virtual-spacer";
    row.setAttribute("aria-hidden", "true");
    row.style.height = `${height}px`;
    const cell = document.createElement("td");
    cell.colSpan = renderedOutputColumns.length + 1;
    cell.style.height = `${height}px`;
    cell.style.padding = "0";
    cell.style.border = "0";
    cell.style.lineHeight = "0";
    cell.style.fontSize = "0";
    row.append(cell);
    return row;
  }

  function renderOutputTableRows(force = false) {
    const entries = getOutputEntries();
    const rowHeight =
      dom.outputTableBody
        .querySelector<HTMLTableRowElement>("tr[data-node-id]")
        ?.getBoundingClientRect().height || OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE;
    const headerHeight =
      dom.outputTableHead.rows[0]?.getBoundingClientRect().height ||
      OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE;
    const virtualized = entries.length > OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD;
    const footerHeight =
      dom.outputTableFoot.rows[0]?.getBoundingClientRect().height || 0;
    const maxScrollTop = Math.max(
      0,
      headerHeight +
        entries.length * rowHeight +
        footerHeight -
        dom.outputTableWrap.clientHeight,
    );
    if (dom.outputTableWrap.scrollTop > maxScrollTop)
      dom.outputTableWrap.scrollTop = maxScrollTop;
    const bodyScrollTop = Math.max(
      0,
      dom.outputTableWrap.scrollTop - headerHeight,
    );
    const firstVisible = Math.floor(bodyScrollTop / rowHeight);
    const lastVisible = Math.ceil(
      (bodyScrollTop + dom.outputTableWrap.clientHeight) / rowHeight,
    );
    const start =
      virtualized && entries.length > 0
        ? Math.min(
            entries.length - 1,
            Math.max(0, firstVisible - OUTPUT_TABLE_OVERSCAN_ROWS),
          )
        : 0;
    const end = virtualized
      ? Math.min(
          entries.length,
          Math.max(start + 1, lastVisible + OUTPUT_TABLE_OVERSCAN_ROWS),
        )
      : entries.length;

    if (
      !force &&
      start === renderedOutputRowRange.start &&
      end === renderedOutputRowRange.end
    )
      return;

    const fragment = document.createDocumentFragment();
    if (start > 0) fragment.append(createOutputTableSpacer(start * rowHeight));
    for (let index = start; index < end; index++) {
      fragment.append(renderOutputTableRow(entries[index]!, index));
    }
    if (end < entries.length)
      fragment.append(
        createOutputTableSpacer((entries.length - end) * rowHeight),
      );
    dom.outputTableBody.replaceChildren(fragment);
    renderedOutputRowRange = { start, end };
  }

  function scheduleOutputTableRows() {
    if (outputTableRowsFrame !== null) return;
    outputTableRowsFrame = requestAnimationFrame(() => {
      outputTableRowsFrame = null;
      renderOutputTableRows();
    });
  }

  function handleOutputTableScroll() {
    const scrollTop = dom.outputTableWrap.scrollTop;
    if (scrollTop === outputTableLastScrollTop) return;
    outputTableLastScrollTop = scrollTop;
    scheduleOutputTableRows();
  }

  function scheduleOutputRender() {
    if (outputRenderFrame !== null) return;
    outputRenderFrame = requestAnimationFrame(() => {
      outputRenderFrame = null;
      renderOutput();
    });
  }

  function withTableForExport<T>(capture: (table: HTMLTableElement) => T): T | null {
    if (outputRenderFrame !== null) {
      cancelAnimationFrame(outputRenderFrame);
      outputRenderFrame = null;
      renderOutput();
    }
    const entries = getOutputEntries();
    if (entries.length <= OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD)
      return capture(dom.outputTable);

    const wrapper = document.createElement("div");
    wrapper.className = "output-table-wrap output-table-export-staging";
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.style.position = "fixed";
    wrapper.style.left = "-100000px";
    wrapper.style.top = "0";
    wrapper.style.visibility = "hidden";
    wrapper.style.pointerEvents = "none";
    wrapper.style.width = `${Math.max(dom.outputTableWrap.clientWidth, dom.outputTable.scrollWidth)}px`;
    wrapper.style.height = `${Math.max(dom.outputTableWrap.clientHeight, (entries.length + 2) * OUTPUT_TABLE_ROW_HEIGHT_ESTIMATE + 60)}px`;
    wrapper.style.overflow = "visible";

    const table = dom.outputTable.cloneNode(true) as HTMLTableElement;
    const body = table.tBodies[0];
    if (!body) return null;
    const rows = document.createDocumentFragment();
    entries.forEach((entry, index) =>
      rows.append(renderOutputTableRow(entry, index)),
    );
    body.replaceChildren(rows);
    wrapper.append(table);
    document.body.append(wrapper);
    try {
      return capture(table);
    } finally {
      wrapper.remove();
    }
  }
  return {
    getRenderedOutputColumns: () => renderedOutputColumns,
    renderOutputTableHeader,
    renderOutputTableFooter,
    renderOutputTableRows,
    renderOutputTableRow,
    scheduleOutputTableRows,
    handleOutputTableScroll,
    scheduleOutputRender,
    withTableForExport,
  };
}
