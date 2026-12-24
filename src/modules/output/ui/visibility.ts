
import { createSettingCheckbox } from "../../../shared/ui/settings-controls.ts";
import { OUTPUT_COLUMN_GROUPS, OUTPUT_COLUMN_GROUP_BY_KEY, type OutputColumnGroupId } from "../domain/columns.ts";
import type { OutputElements } from "./elements.ts";
import type { OutputTableColumn } from "./column.ts";

export function createColumnVisibility(
  dom: OutputElements,
  initial: Record<string, boolean>,
  initialGroupVisibility: Record<string, boolean>,
  saveOutputColumnVisibility: (visibility: Record<string, boolean>) => void,
  saveOutputColumnGroupVisibility: (visibility: Record<string, boolean>) => void,
  getOutputTableColumns: () => OutputTableColumn[],
  renderOutput: () => void,
) {
  const activeColumnKeys = new Set(getOutputTableColumns().map(({ key }) => key));
  const outputColumnVisibility: Record<string, boolean> = Object.fromEntries(
    Object.entries(initial).filter(([key]) => activeColumnKeys.has(key)),
  );
  outputColumnVisibility.conversionStatus = true;
  const outputColumnGroupVisibility: Record<string, boolean> = Object.fromEntries(
    OUTPUT_COLUMN_GROUPS.map(({ id }) => [id, initialGroupVisibility[id] !== false]),
  );
  if (initialGroupVisibility.performance === false) {
    for (const key of ["rtt", "loss", "http", "average", "peak", "perSecond"])
      outputColumnVisibility[key] = false;
  }
  if (initialGroupVisibility.link === false) {
    for (const key of ["entryIp", "entryRegion", "entryType", "exitIp", "exitRegion", "exitType"])
      outputColumnVisibility[key] = false;
  }
  function groupFor(key: string): OutputColumnGroupId {
    return OUTPUT_COLUMN_GROUP_BY_KEY.get(key) ?? "basic";
  }

  function commitVisibility() {
    saveOutputColumnVisibility(outputColumnVisibility);
    syncSummary();
    renderOutput();
  }

  function getTableVisibility() {
    const visibility = { ...outputColumnVisibility };
    for (const column of getOutputTableColumns()) {
      if (outputColumnGroupVisibility[groupFor(column.key)] === false)
        visibility[column.key] = false;
    }
    return visibility;
  }

  function syncSummary() {
    const columns = getOutputTableColumns();
    const visibility = getTableVisibility();
    for (const group of OUTPUT_COLUMN_GROUPS) {
      const summary = dom.outputColumnSummaries.find(
        (element) => element.dataset.outputColumnSummary === group.id,
      );
      if (!summary) continue;
      const groupColumns = columns.filter((column) => groupFor(column.key) === group.id);
      const visibleCount = groupColumns.filter((column) => visibility[column.key] !== false).length;
      summary.textContent = `已启用 ${visibleCount}/${groupColumns.length} 列`;
    }
  }

  function renderOutputColumnVisibilityOptions() {
    const columns = getOutputTableColumns();
    for (const group of OUTPUT_COLUMN_GROUPS) {
      const container = dom.outputColumnVisibilityGroups.find(
        (element) => element.dataset.outputColumnGroup === group.id,
      );
      if (!container) continue;
      const groupOptions = columns.filter((column) => groupFor(column.key) === group.id).map((column) => {
        const name = column.label;
        const option = createSettingCheckbox(name, outputColumnVisibility[column.key] !== false);
        option.input.disabled = column.key === "conversionStatus";
        option.input.setAttribute("aria-label", `显示${name}列`);
        return { ...option, key: column.key };
      });

      const toggleHost = container.closest(".settings-page-group")?.querySelector<HTMLElement>("[data-output-column-toggle]");
      if (!toggleHost) continue;
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.className = "settings-switch settings-column-group-toggle";
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", `在结果列表显示${group.label}`);
      toggle.title = `在结果列表显示${group.label}`;
      toggle.checked = outputColumnGroupVisibility[group.id] !== false;
      toggle.addEventListener("change", () => {
        outputColumnGroupVisibility[group.id] = toggle.checked;
        saveOutputColumnGroupVisibility(outputColumnGroupVisibility);
        syncSummary();
        renderOutput();
      });
      for (const option of groupOptions) {
        option.input.addEventListener("change", () => {
          outputColumnVisibility[option.key] = option.input.checked;
          commitVisibility();
        });
      }
      toggleHost.replaceChildren(toggle);
      container.replaceChildren(...groupOptions.map((option) => option.label));
    }
    syncSummary();
  }
  return { renderOutputColumnVisibilityOptions, getVisibility: getTableVisibility };
}
