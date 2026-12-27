import type { NodeRow } from "../../node/api.ts";
import type { OutputTableColumn } from "./column.ts";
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
  let fullRenderPending = false;
  const mountedRows = new Map<string, { index: number; row: HTMLTableRowElement }>();
  const changedRows = new Set<string>();
  const topSpacer = createOutputTableSpacer();
  const bottomSpacer = createOutputTableSpacer();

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

  function createOutputTableSpacer(): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.className = "output-table-virtual-spacer";
    row.setAttribute("aria-hidden", "true");
    const cell = document.createElement("td");
    cell.style.padding = "0";
    cell.style.border = "0";
    cell.style.lineHeight = "0";
    cell.style.fontSize = "0";
    row.append(cell);
    return row;
  }

  function updateSpacer(row: HTMLTableRowElement, height: number) {
    if (!height) {
      row.remove();
      return;
    }
    const cell = row.cells[0];
    cell.colSpan = renderedOutputColumns.length + 1;
    cell.style.height = row.style.height = `${height}px`;
    if (row.parentNode) return;
    if (row === topSpacer) dom.outputTableBody.prepend(row);
    else dom.outputTableBody.append(row);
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
    const maxScrollTop = Math.max(
      0,
      headerHeight +
        entries.length * rowHeight -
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

    const sameRange = start === renderedOutputRowRange.start && end === renderedOutputRowRange.end;
    if (!force && sameRange && !changedRows.size) return;

    const body = dom.outputTableBody;
    if (force) {
      body.replaceChildren();
      mountedRows.clear();
      fullRenderPending = false;
    } else if (!sameRange) {
      // 滚动时保留两个窗口重叠的行，只移除离开窗口的行。
      for (const [id, { index, row }] of mountedRows) {
        if (index < start || index >= end) {
          mountedRows.delete(id);
          row.remove();
        }
      }
    }
    if (force || !sameRange) {
      updateSpacer(topSpacer, start * rowHeight);
      updateSpacer(bottomSpacer, (entries.length - end) * rowHeight);
    }
    let previous = start > 0 ? topSpacer : null;
    for (let index = start; index < end; index++) {
      const entry = entries[index]!;
      const mounted = mountedRows.get(entry.id);
      if (mounted && !changedRows.has(entry.id)) {
        previous = mounted.row;
        continue;
      }
      const row = renderOutputTableRow(entry, index);
      if (mounted) mounted.row.replaceWith(row);
      else if (previous) previous.after(row);
      else body.prepend(row);
      mountedRows.set(entry.id, { index, row });
      previous = row;
    }
    changedRows.clear();
    renderedOutputRowRange = { start, end };
  }

  function flushOutputTable() {
    outputTableRowsFrame = null;
    if (fullRenderPending) renderOutput();
    else renderOutputTableRows();
  }

  function scheduleOutputTableRows() {
    if (outputTableRowsFrame !== null) return;
    outputTableRowsFrame = requestAnimationFrame(flushOutputTable);
  }

  function scheduleRowUpdate(id: string) {
    if (fullRenderPending || !mountedRows.has(id)) return;
    changedRows.add(id);
    scheduleOutputTableRows();
  }

  function handleOutputTableScroll() {
    const scrollTop = dom.outputTableWrap.scrollTop;
    if (scrollTop === outputTableLastScrollTop) return;
    outputTableLastScrollTop = scrollTop;
    scheduleOutputTableRows();
  }

  function scheduleOutputRender() {
    fullRenderPending = true;
    scheduleOutputTableRows();
  }

  function withTableForExport<T>(capture: (table: HTMLTableElement) => T): T | null {
    if (outputTableRowsFrame !== null) {
      cancelAnimationFrame(outputTableRowsFrame);
      flushOutputTable();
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
    renderOutputTableRows,
    renderOutputTableRow,
    scheduleOutputTableRows,
    handleOutputTableScroll,
    scheduleOutputRender,
    scheduleRowUpdate,
    withTableForExport,
  };
}
