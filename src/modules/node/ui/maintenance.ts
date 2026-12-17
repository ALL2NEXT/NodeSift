import { mountDropdownMenu } from "../../../shared/ui/menu.ts";
import { bindSettingSwitch, createSettingCheckbox, mountSegmentedSetting } from "../../../shared/ui/settings-controls.ts";
import { PROXY_PROTOCOL_OPTIONS } from "../../../shared/model/proxy-protocols.ts";
import type { NodeTestController } from "../../testing/api.ts";
import { mountNumberSetting } from "../../../shared/ui/settings-number.ts";
import type { NodeCollection } from "../application/collection.ts";
import {
  cleaningListRowIds,
  cleaningRulesError,
  duplicateRowIds,
  hasFailedTestCleanupRule,
  hasFailedTestResult,
} from "../domain/maintenance.ts";
import type { CleaningListMode, CleaningSettings, NodeCleaningRules, NodeRow } from "../domain/model.ts";
import type { NodeElements } from "./elements.ts";
import { CLEANING_THRESHOLD_SETTINGS } from "../domain/preferences.ts";

export interface NodeMaintenanceOptions {
  dom: NodeElements;
  nodes: NodeCollection;
  testing: NodeTestController;
  isRunning: () => boolean;
  isRegionLookupRunning: () => boolean;
  getOutputEntries: () => readonly NodeRow[];
  getCountryCode: (id: string) => string | null;
  regionOptions: readonly { value: string; label: string }[];
  renderOutput: () => void;
  showToast: (message: string, isError?: boolean) => void;
}

export function mountNodeMaintenance(
  {
    dom, nodes, testing, isRunning, isRegionLookupRunning, getOutputEntries,
    getCountryCode, regionOptions, renderOutput, showToast,
  }: NodeMaintenanceOptions,
  {
    initialCleaning,
    saveCleaningSettings,
    initialRules,
    saveCleaningRules,
  }: {
    initialCleaning: CleaningSettings;
    saveCleaningSettings: (settings: CleaningSettings) => void;
    initialRules: NodeCleaningRules;
    saveCleaningRules: (rules: NodeCleaningRules) => void;
  },
) {
  let cleaningSettings = initialCleaning;
  let cleaningRules = initialRules;
  function renderSummaries() {
    dom.cleanProtocolsSummary.textContent = `已选 ${cleaningRules.protocols.length} 种`;
    dom.cleanRegionsSummary.textContent = `已选 ${cleaningRules.regions.length} 个地区`;
    dom.cleanTcpingSummary.textContent = `超过 ${cleaningSettings.tcpingFailureThresholdMs.toLocaleString("zh-CN")} ms`;
    dom.cleanLossSummary.textContent = `超过 ${cleaningSettings.lossRateFailureThresholdPercent}%`;
    dom.cleanUrl204Summary.textContent = `超过 ${cleaningSettings.url204FailureThresholdMs.toLocaleString("zh-CN")} ms`;
    dom.cleanBandwidthSummary.textContent = `低于 ${cleaningSettings.bandwidthFailureThresholdMbps.toLocaleString("zh-CN")} Mbps`;
  }

  const thresholds = [
    [dom.cleanTcpingThreshold, "tcpingFailureThresholdMs", { unit: "ms", sliderMin: 100, sliderMax: 5_000, sliderStep: 100 }],
    [dom.cleanLossThreshold, "lossRateFailureThresholdPercent", { unit: "%", sliderMin: 0, sliderMax: 100, sliderStep: 1 }],
    [dom.cleanUrl204Threshold, "url204FailureThresholdMs", { unit: "ms", sliderMin: 100, sliderMax: 5_000, sliderStep: 100 }],
    [dom.cleanBandwidthThreshold, "bandwidthFailureThresholdMbps", { unit: "Mbps", sliderMax: 20 }],
  ] as const;
  for (const [row, key, presentation] of thresholds) {
    mountNumberSetting(row, CLEANING_THRESHOLD_SETTINGS[key], cleaningSettings[key], { ...presentation, precise: true }, (value) => {
      cleaningSettings = { ...cleaningSettings, [key]: value };
      saveCleaningSettings(cleaningSettings);
      renderSummaries();
    });
  }

  function updateRules(patch: Partial<NodeCleaningRules>) {
    cleaningRules = { ...cleaningRules, ...patch };
    saveCleaningRules(cleaningRules);
    renderSummaries();
  }

  function renderOptions<Value extends string>(
    container: HTMLFieldSetElement,
    options: readonly { value: Value; label: string }[],
    selected: readonly Value[],
    onChange: (values: Value[]) => void,
    searchInput?: HTMLInputElement,
  ) {
    const items = options.map(({ value, label: caption }) => {
      const option = createSettingCheckbox(caption, selected.includes(value));
      option.input.value = value;
      return { ...option, value };
    });
    for (const item of items) {
      item.input.addEventListener("change", () => {
        onChange(items.filter(({ input }) => input.checked).map(({ value }) => value));
      });
    }
    const renderVisibleOptions = () => {
      const query = searchInput?.value.trim().toLocaleLowerCase() ?? "";
      const visible = query
        ? items.filter(({ label, value }) => `${label.textContent} ${value}`.toLocaleLowerCase().includes(query))
        : items;
      const empty = document.createElement("p");
      empty.className = "settings-description";
      empty.textContent = "没有匹配的国家或地区。";
      container.replaceChildren(
        ...(searchInput ? [searchInput] : []),
        ...visible.map(({ label }) => label),
        ...(query && visible.length === 0 ? [empty] : []),
      );
    };
    if (searchInput) searchInput.oninput = renderVisibleOptions;
    renderVisibleOptions();
  }

  renderOptions(
    dom.cleanProtocolsOptions,
    PROXY_PROTOCOL_OPTIONS,
    cleaningRules.protocols,
    (protocols) => updateRules({ protocols }),
  );
  renderOptions(
    dom.cleanRegionsOptions,
    regionOptions,
    cleaningRules.regions,
    (regions) => updateRules({ regions }),
    dom.cleanRegionsSearch,
  );
  mountSegmentedSetting<CleaningListMode>(
    dom.cleanListMode,
    [
      { value: "whitelist", title: "白名单" },
      { value: "blacklist", title: "黑名单" },
    ],
    cleaningRules.mode,
    (mode) => updateRules({ mode }),
  );
  bindSettingSwitch(dom.cleanProtocolsEnabled, cleaningRules.protocolsEnabled,
    (protocolsEnabled) => updateRules({ protocolsEnabled }));
  bindSettingSwitch(dom.cleanRegionsEnabled, cleaningRules.regionsEnabled,
    (regionsEnabled) => updateRules({ regionsEnabled }));
  bindSettingSwitch(dom.cleanFailedTcpingEnabled, cleaningRules.failedTcpingEnabled,
    (failedTcpingEnabled) => updateRules({ failedTcpingEnabled }));
  bindSettingSwitch(dom.cleanFailedLossEnabled, cleaningRules.failedLossEnabled,
    (failedLossEnabled) => updateRules({ failedLossEnabled }));
  bindSettingSwitch(dom.cleanFailedUrl204Enabled, cleaningRules.failedUrl204Enabled,
    (failedUrl204Enabled) => updateRules({ failedUrl204Enabled }));
  bindSettingSwitch(dom.cleanFailedBandwidthEnabled, cleaningRules.failedBandwidthEnabled,
    (failedBandwidthEnabled) => updateRules({ failedBandwidthEnabled }));
  bindSettingSwitch(dom.cleanDuplicatesEnabled, cleaningRules.duplicatesEnabled,
    (duplicatesEnabled) => updateRules({ duplicatesEnabled }));
  renderSummaries();

  function cleaningIsBlocked(): boolean {
    return isRunning() || isRegionLookupRunning() || testing.isRunning();
  }

  function refreshButtons(): void {
    const disabled = getOutputEntries().length === 0 || cleaningIsBlocked();
    dom.cleanNodesButton.disabled = disabled;
  }

  function cleanNodes(rules: NodeCleaningRules): void {
    if (cleaningIsBlocked()) {
      showToast("请等待当前转换、地区识别或节点测试完成", true);
      return;
    }
    const error = cleaningRulesError(rules);
    if (error) {
      showToast(error, true);
      return;
    }

    const deletedIds = new Set<string>();
    const details: string[] = [];
    let remaining = [...getOutputEntries()];

    if (rules.protocolsEnabled || rules.regionsEnabled) {
      const ids = cleaningListRowIds(remaining, getCountryCode, rules);
      ids.forEach((id) => deletedIds.add(id));
      remaining = remaining.filter((entry) => !deletedIds.has(entry.id));
      details.push(`${rules.mode === "whitelist" ? "白名单" : "黑名单"} ${ids.length} 个`);
    }

    if (hasFailedTestCleanupRule(rules)) {
      const ids = remaining
        .filter((entry) => hasFailedTestResult(entry.id, testing.getResult, cleaningSettings, rules))
        .map((entry) => entry.id);
      ids.forEach((id) => deletedIds.add(id));
      remaining = remaining.filter((entry) => !deletedIds.has(entry.id));
      details.push(`测试不合格 ${ids.length} 个`);
    }

    if (rules.duplicatesEnabled) {
      const ids = duplicateRowIds(remaining);
      ids.forEach((id) => deletedIds.add(id));
      details.push(`重复节点 ${ids.length} 个`);
    }

    if (deletedIds.size === 0) {
      showToast(`清洗完成，没有节点需要删除（${details.join("，")}）`);
      return;
    }

    nodes.remove([...deletedIds]);
    renderOutput();
    showToast(`清洗完成：${details.join("，")}；共删除 ${deletedIds.size} 个节点`);
  }

  mountDropdownMenu(dom.cleanMenu);
  dom.cleanConfigured.addEventListener("click", () => cleanNodes(cleaningRules));
  const actions = [
    ["protocolsEnabled", "协议名单"],
    ["regionsEnabled", "地区名单"],
    ["failedTcpingEnabled", "TCPing 不合格"],
    ["failedLossEnabled", "丢包率不合格"],
    ["failedUrl204Enabled", "204 URL 不合格"],
    ["failedBandwidthEnabled", "带宽不合格"],
    ["duplicatesEnabled", "删除重复节点"],
  ] as const;
  for (const [key, label] of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toolbar-menu-item";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.addEventListener("click", () => {
      const rules = { ...cleaningRules };
      for (const [flag] of actions) rules[flag] = flag === key;
      cleanNodes(rules);
    });
    dom.cleanMenuItems.append(button);
  }
  return { refreshButtons };
}
