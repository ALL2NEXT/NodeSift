import type { OutputElements } from "./elements.ts";
import type { NodeRow } from "../../node/api.ts";
import type { OutputTableColumn } from "./column.ts";
import { OUTPUT_COLUMN_MIN_WIDTH, OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD } from "../domain/columns.ts";
import { bindSettingSwitch } from "../../../shared/ui/settings-controls.ts";

// 大列表的离屏测量限制在均匀取样及较长的文本行，避免重新创建整张表。
function autoFitIndices(entries: readonly NodeRow[]): Iterable<number> {
  if (entries.length <= OUTPUT_TABLE_VIRTUALIZATION_THRESHOLD) return entries.keys();
  const samples = new Set<number>();
  const count = 32;
  for (let i = 0; i < count; i++) {
    samples.add(Math.round(i * (entries.length - 1) / (count - 1)));
  }
  let longestName = 0;
  let longestServer = 0;
  let longestSource = 0;
  let maxSourceLength = 0;
  entries.forEach((entry, index) => {
    if (entry.name.length > entries[longestName].name.length) longestName = index;
    if (entry.server.length > entries[longestServer].server.length) longestServer = index;
    let length = 0;
    for (const source of entry.node.sources) length += (source.sourceName || source.sourceId || "").length;
    if (length > maxSourceLength) {
      longestSource = index;
      maxSourceLength = length;
    }
  });
  return samples.add(longestName).add(longestServer).add(longestSource);
}

interface OutputLayoutDependencies {
  dom: OutputElements;
  initialWidths: Record<string, number>;
  saveOutputColumnWidths: (widths: Record<string, number>) => void;
  initialAutoFitEnabled: boolean;
  saveAutoFitEnabled: (enabled: boolean) => void;
  getRenderedOutputColumns: () => OutputTableColumn[];
  getOutputEntries: () => readonly NodeRow[];
  renderOutputTableRow: (
    entry: NodeRow,
    index: number,
  ) => HTMLTableRowElement;
  handleOutputTableScroll: () => void;
  scheduleOutputTableRows: () => void;
}

export function createOutputLayout({
  dom, initialWidths, saveOutputColumnWidths, initialAutoFitEnabled, saveAutoFitEnabled,
  getRenderedOutputColumns,
  getOutputEntries,
  renderOutputTableRow,
  handleOutputTableScroll,
  scheduleOutputTableRows,
}: OutputLayoutDependencies) {
  interface OutputColumnResizeState {
    columnKey: string;
    pointerId: number;
    startX: number;
    startWidth: number;
    handle: HTMLElement;
  }

  const outputColumnWidths = { ...initialWidths };
  let autoFitEnabled = initialAutoFitEnabled;
  let autoFitTimer: number | null = null;
  let outputColumnResizeState: OutputColumnResizeState | null = null;
  function applyOutputColumnWidths() {
    const columns = Array.from(
      dom.outputTableColumns.querySelectorAll<HTMLTableColElement>(
        "col[data-column-key]",
      ),
    );
    let columnsWidth = 0;
    for (const column of columns) {
      const key = column.dataset.columnKey;
      if (!key) continue;
      const width =
        outputColumnWidths[key] ??
        (Number(column.dataset.defaultWidth) || OUTPUT_COLUMN_MIN_WIDTH);
      column.style.width = `${width}px`;
      columnsWidth += width;
    }
    const filler = dom.outputTableColumns.querySelector<HTMLTableColElement>(
      "col.output-table-filler",
    );
    if (filler) filler.style.width = "auto";
    dom.outputTable.style.width = `${Math.max(dom.outputTableWrap.clientWidth, columnsWidth)}px`;
    dom.outputTable
      .querySelectorAll<HTMLElement>(".output-column-resizer")
      .forEach((handle) => {
        const key = handle.dataset.columnKey;
        if (!key) return;
        const width =
          outputColumnWidths[key] ??
          (Number(handle.dataset.defaultWidth) || OUTPUT_COLUMN_MIN_WIDTH);
        handle.setAttribute("aria-valuenow", `${Math.round(width)}`);
        handle.setAttribute("aria-valuemin", `${OUTPUT_COLUMN_MIN_WIDTH}`);
        // 分隔条只报告可访问性范围，不限制实际拖动宽度。
        handle.setAttribute(
          "aria-valuemax",
          `${Math.max(10_000, Math.round(width))}`,
        );
      });
  }

  function resizeOutputColumn(columnKey: string, width: number) {
    if (!getRenderedOutputColumns().some((column) => column.key === columnKey))
      return;
    outputColumnWidths[columnKey] = Math.max(OUTPUT_COLUMN_MIN_WIDTH, width);
    applyOutputColumnWidths();
  }

  // 用隐藏表格测量当前节点列表并保存自适应列宽。
  function autoFitOutputColumnWidths() {
    const entries = getOutputEntries();
    if (!entries.length) return;

    const wrapper = document.createElement("div");
    wrapper.className = "output-table-wrap output-table-autofit-staging";
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.style.position = "fixed";
    wrapper.style.left = "-100000px";
    wrapper.style.top = "0";
    wrapper.style.width = "max-content";
    wrapper.style.height = "max-content";
    wrapper.style.maxWidth = "none";
    wrapper.style.maxHeight = "none";
    wrapper.style.flex = "none";
    wrapper.style.overflow = "visible";
    wrapper.style.visibility = "hidden";
    wrapper.style.pointerEvents = "none";

    const table = dom.outputTable.cloneNode(true) as HTMLTableElement;
    table.style.width = "max-content";
    table.style.minWidth = "0";
    table.style.maxWidth = "none";
    table.style.tableLayout = "auto";
    for (const column of table.querySelectorAll<HTMLTableColElement>(
      "col[data-column-key]",
    )) {
      column.style.removeProperty("width");
    }

    const body = table.tBodies[0];
    if (!body) return;
    const rows = document.createDocumentFragment();
    for (const index of autoFitIndices(entries)) {
      rows.append(renderOutputTableRow(entries[index]!, index));
    }
    body.replaceChildren(rows);
    table
      .querySelectorAll(".output-table-filler")
      .forEach((element) => element.remove());
    table.querySelectorAll<HTMLTableCellElement>("th, td").forEach((cell) => {
      cell.style.overflow = "visible";
    });
    table
      .querySelectorAll<HTMLElement>(
        ".output-table-primary, .output-table-truncate",
      )
      .forEach((element) => {
        element.style.width = "max-content";
        element.style.maxWidth = "none";
        element.style.overflow = "visible";
        element.style.textOverflow = "clip";
      });
    wrapper.append(table);
    document.body.append(wrapper);

    try {
      const columns = Array.from(
        table.querySelectorAll<HTMLTableColElement>("col[data-column-key]"),
      );
      const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
      for (const [index, column] of columns.entries()) {
        const key = column.dataset.columnKey;
        if (!key) continue;
        const measuredWidth =
          headers[index]?.getBoundingClientRect().width ?? 0;
        const fallbackWidth =
          Number(column.dataset.defaultWidth) || OUTPUT_COLUMN_MIN_WIDTH;
        outputColumnWidths[key] = Math.max(
          OUTPUT_COLUMN_MIN_WIDTH,
          Math.ceil(measuredWidth > 0 ? measuredWidth : fallbackWidth),
        );
      }
    } finally {
      wrapper.remove();
    }

    applyOutputColumnWidths();
    saveOutputColumnWidths(outputColumnWidths);
  }

  function scheduleAutoFitOutputColumnWidths() {
    if (!autoFitEnabled) return;
    if (autoFitTimer !== null) window.clearTimeout(autoFitTimer);
    autoFitTimer = window.setTimeout(() => {
      autoFitTimer = null;
      if (autoFitEnabled) autoFitOutputColumnWidths();
    }, 200);
  }

  function bindAutoFitSetting() {
    bindSettingSwitch(dom.outputColumnAutoFitEnabled, autoFitEnabled, (enabled) => {
      autoFitEnabled = enabled;
      saveAutoFitEnabled(enabled);
      if (enabled) {
        scheduleAutoFitOutputColumnWidths();
      } else if (autoFitTimer !== null) {
        window.clearTimeout(autoFitTimer);
        autoFitTimer = null;
      }
    });
  }

  function bindOutputTableColumnResizers() {
    dom.outputTable.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const handle = target.closest<HTMLElement>(".output-column-resizer");
      const columnKey = handle?.dataset.columnKey;
      if (!handle || !columnKey || event.button !== 0) return;
      event.preventDefault();
      const defaultWidth =
        Number(handle.dataset.defaultWidth) || OUTPUT_COLUMN_MIN_WIDTH;
      outputColumnResizeState = {
        columnKey,
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: outputColumnWidths[columnKey] ?? defaultWidth,
        handle,
      };
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // 后续窗口级指针事件仍可继续处理拖动。
      }
      handle.classList.add("is-active");
      document.body.classList.add("resizing-output-columns");
    });

    window.addEventListener("pointermove", (event) => {
      const state = outputColumnResizeState;
      if (!state || event.pointerId !== state.pointerId) return;
      resizeOutputColumn(
        state.columnKey,
        state.startWidth + event.clientX - state.startX,
      );
    });

    const endResize = (event: PointerEvent) => {
      const state = outputColumnResizeState;
      if (!state || event.pointerId !== state.pointerId) return;
      try {
        if (state.handle.hasPointerCapture(event.pointerId))
          state.handle.releasePointerCapture(event.pointerId);
      } catch {
        // 释放失败时不影响结束逻辑。
      }
      state.handle.classList.remove("is-active");
      document.body.classList.remove("resizing-output-columns");
      outputColumnResizeState = null;
      saveOutputColumnWidths(outputColumnWidths);
    };
    window.addEventListener("pointerup", endResize);
    window.addEventListener("pointercancel", endResize);

    dom.outputTable.addEventListener("keydown", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const handle = target.closest<HTMLElement>(".output-column-resizer");
      const columnKey = handle?.dataset.columnKey;
      if (
        !handle ||
        !columnKey ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
      )
        return;
      event.preventDefault();
      const defaultWidth =
        Number(handle.dataset.defaultWidth) || OUTPUT_COLUMN_MIN_WIDTH;
      const step = event.shiftKey ? 20 : 8;
      const delta = event.key === "ArrowLeft" ? -step : step;
      resizeOutputColumn(
        columnKey,
        (outputColumnWidths[columnKey] ?? defaultWidth) + delta,
      );
      saveOutputColumnWidths(outputColumnWidths);
    });

    applyOutputColumnWidths();
    bindAutoFitSetting();
    dom.outputTableWrap.addEventListener("scroll", handleOutputTableScroll, {
      passive: true,
    });
    new ResizeObserver(() => {
      applyOutputColumnWidths();
      scheduleOutputTableRows();
    }).observe(dom.outputTableWrap);
  }


  return {
    bindOutputTableColumnResizers,
    applyOutputColumnWidths,
    scheduleAutoFitOutputColumnWidths,
    getColumnWidths: (columns: readonly { key: string; width: number }[]) =>
      columns.map(column =>
        Math.max(OUTPUT_COLUMN_MIN_WIDTH, outputColumnWidths[column.key] ?? column.width),
      ),
  };
}
