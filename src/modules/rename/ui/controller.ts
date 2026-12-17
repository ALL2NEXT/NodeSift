import type { RegionView } from "../../location/api.ts";
import type { NodeCollection, NodeRow, RenameEncoder } from "../../node/api.ts";
import type { NodeTestController } from "../../testing/api.ts";
import { bindSettingSwitch } from "../../../shared/ui/settings-controls.ts";
import { renameNodes } from "../application/rename.ts";
import type { RenameSettings } from "../domain/model.ts";
import type { RenameElements } from "./elements.ts";
import { buildRenamePreview } from "./preview.ts";

export interface RenameControllerOptions {
  dom: RenameElements;
  settings: RenameSettings;
  saveSettings: (settings: RenameSettings) => void;
  nodes: NodeCollection;
  testing: NodeTestController;
  regions: RegionView;
  encode: RenameEncoder;
  isConversionRunning: () => boolean;
  getOutputEntries: () => readonly NodeRow[];
  renderOutput: () => void;
  showToast: (message: string, isError?: boolean) => void;
}

export function mountRenameController({
  dom, settings: initialSettings, saveSettings, nodes, testing, regions, encode,
  isConversionRunning, getOutputEntries, renderOutput, showToast,
}: RenameControllerOptions) {
  let settings = initialSettings;

  function isBusy(): boolean {
    return isConversionRunning() || testing.isRunning() || regions.isLookupRunning();
  }

  function updatePreview(): void {
    dom.preview.textContent = buildRenamePreview(settings);
  }

  function refresh(): void {
    dom.button.disabled = isBusy();
  }

  function updateSettings(next: RenameSettings): void {
    settings = next;
    saveSettings(settings);
    updatePreview();
  }

  function bindFields<Group extends "entry" | "exit" | "route">(
    group: Group,
    inputs: Record<keyof RenameSettings[Group], HTMLInputElement>,
  ): void {
    for (const field in inputs) {
      const input = inputs[field];
      input.checked = settings[group][field] === true;
      input.addEventListener("change", () => {
        updateSettings({
          ...settings,
          [group]: { ...settings[group], [field]: input.checked },
        });
      });
    }
  }

  function batchRenameCurrentOutput(): void {
    if (isBusy()) {
      showToast("请等待当前转换、地区识别或节点测试完成", true);
      return;
    }
    const entries = getOutputEntries();
    if (!entries.length) {
      showToast("当前列表没有可重命名的节点，请先导入节点或调整筛选条件", true);
      return;
    }
    const renamed = renameNodes({ entries, settings, nodes, testing, regions, encode, isConversionRunning });
    if (renamed === 0) {
      showToast("当前节点列表中的名称没有变化", true);
      return;
    }
    renderOutput();
    showToast(`批量重命名完成：${renamed}/${entries.length} 个节点`);
  }

  bindFields("entry", { type: dom.entryType, tcping: dom.entryTcping });
  bindFields("exit", { type: dom.exitType, unlockSummary: dom.exitUnlock });
  bindFields("route", {
    protocol: dom.routeProtocol,
    url204: dom.route204,
    averageSpeed: dom.routeAverageSpeed,
    peakSpeed: dom.routePeakSpeed,
    number: dom.routeNumber,
  });
  bindSettingSwitch(dom.simplifyDirectNodes, settings.simplifyDirectNodes, (simplifyDirectNodes) => {
    updateSettings({ ...settings, simplifyDirectNodes });
  });
  dom.button.addEventListener("click", batchRenameCurrentOutput);
  updatePreview();
  refresh();
  return { refresh };
}
