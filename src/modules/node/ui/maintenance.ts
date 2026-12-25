import { mountDropdownMenu } from "../../../shared/ui/menu.ts";
import { createSettingCheckbox } from "../../../shared/ui/settings-controls.ts";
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
import type { CleaningSettings, NodeCleaningRules, NodeRow } from "../domain/model.ts";
import type { NodeElements } from "./elements.ts";
import { CLEANING_THRESHOLD_SETTINGS } from "../domain/preferences.ts";

export interface NodeMaintenanceOptions {
  dom: NodeElements;
  nodes: NodeCollection;
  testing: Pick<NodeTestController, "getResult"> & { removeResults(ids: ReadonlySet<string>): void };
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
  type CleaningRuleFlag =
    | "protocolsEnabled"
    | "regionsEnabled"
    | "failedTcpingEnabled"
    | "failedLossEnabled"
    | "failedUrl204Enabled"
    | "failedBandwidthEnabled"
    | "duplicatesEnabled";
  let cleaningSettings = initialCleaning;
  let cleaningRules = initialRules;
  const actions: ReadonlyArray<{ key: CleaningRuleFlag; label: string; note?: () => string }> = [
    { key: "protocolsEnabled", label: "按协议删除", note: () => `已选 ${cleaningRules.protocols.length} 种协议` },
    { key: "regionsEnabled", label: "按地区删除", note: () => `已选 ${cleaningRules.regions.length} 个地区` },
    { key: "failedTcpingEnabled", label: "删除高 TCPing 延迟节点", note: () => `> ${cleaningSettings.tcpingFailureThresholdMs} ms` },
    { key: "failedLossEnabled", label: "删除高丢包率节点", note: () => `> ${cleaningSettings.lossRateFailureThresholdPercent} %` },
    { key: "failedUrl204Enabled", label: "删除高 204 URL 延迟节点", note: () => `> ${cleaningSettings.url204FailureThresholdMs} ms` },
    { key: "failedBandwidthEnabled", label: "删除低带宽节点", note: () => `< ${cleaningSettings.bandwidthFailureThresholdMbps} Mbps` },
    { key: "duplicatesEnabled", label: "删除重复节点" },
  ];
  const ruleNoteElements = new Map<CleaningRuleFlag, HTMLElement>();
  function renderRuleNotes() {
    for (const { key, note } of actions) {
      const element = ruleNoteElements.get(key);
      if (element && note) element.textContent = note();
    }
  }
  function renderSummaries() {
    dom.cleanBatchSummary.textContent = `已选 ${actions.filter(({ key }) => cleaningRules[key]).length} 项`;
    dom.cleanProtocolsSummary.textContent = `已选 ${cleaningRules.protocols.length} 种`;
    dom.cleanRegionsSummary.textContent = `已选 ${cleaningRules.regions.length} 个地区`;
  }

  const thresholds = [
    [dom.cleanTcpingThreshold, "tcpingFailureThresholdMs", { unit: "ms", step: 100, name: "TCPing 延迟阈值" }],
    [dom.cleanLossThreshold, "lossRateFailureThresholdPercent", { unit: "%", step: 1, name: "丢包率阈值" }],
    [dom.cleanUrl204Threshold, "url204FailureThresholdMs", { unit: "ms", step: 100, name: "204 URL 延迟阈值" }],
    [dom.cleanBandwidthThreshold, "bandwidthFailureThresholdMbps", { unit: "Mbps", step: 1, name: "带宽阈值" }],
  ] as const;
  for (const [row, key, presentation] of thresholds) {
    mountNumberSetting(row, CLEANING_THRESHOLD_SETTINGS[key], cleaningSettings[key], presentation, (value) => {
      cleaningSettings = { ...cleaningSettings, [key]: value };
      saveCleaningSettings(cleaningSettings);
      renderRuleNotes();
    });
  }

  function updateRules(patch: Partial<NodeCleaningRules>) {
    cleaningRules = { ...cleaningRules, ...patch };
    saveCleaningRules(cleaningRules);
    renderSummaries();
    renderRuleNotes();
  }

  function renderOptions<Value extends string>(
    container: HTMLFieldSetElement,
    options: readonly { value: Value; label: string }[],
    selected: readonly Value[],
    onChange: (values: Value[]) => void,
    invertButton: HTMLButtonElement,
    searchInput?: HTMLInputElement,
  ) {
    const items = options.map(({ value, label: caption }) => {
      const option = createSettingCheckbox(caption, selected.includes(value));
      option.input.value = value;
      return { ...option, value };
    });
    const commitChecked = () => onChange(items.filter(({ input }) => input.checked).map(({ value }) => value));
    for (const item of items) {
      item.input.addEventListener("change", commitChecked);
    }
    invertButton.addEventListener("click", () => {
      for (const item of items) item.input.checked = !item.input.checked;
      commitChecked();
    });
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
    dom.cleanProtocolsInvert,
  );
  renderOptions(
    dom.cleanRegionsOptions,
    regionOptions,
    cleaningRules.regions,
    (regions) => updateRules({ regions }),
    dom.cleanRegionsInvert,
    dom.cleanRegionsSearch,
  );
  for (const { key, label, note } of actions) {
    const option = createSettingCheckbox(label, cleaningRules[key], note?.());
    option.input.addEventListener("change", () => updateRules({ [key]: option.input.checked }));
    const noteElement = option.label.querySelector<HTMLElement>(".settings-option-note");
    if (noteElement) ruleNoteElements.set(key, noteElement);
    dom.cleanBatchOptions.append(option.label);
  }
  renderSummaries();

  function cleaningIsBlocked(): boolean {
    return isRunning() || isRegionLookupRunning();
  }

  function refreshButtons(): void {
    dom.cleanNodesButton.disabled = cleaningIsBlocked();
  }

  function cleanNodes(rules: NodeCleaningRules): void {
    if (cleaningIsBlocked()) {
      showToast("请等待当前转换或节点地区识别完成", true);
      return;
    }
    const entries = getOutputEntries();
    if (!entries.length) {
      showToast("当前列表没有可清洗的节点，请先导入节点或调整筛选条件", true);
      return;
    }
    const error = cleaningRulesError(rules);
    if (error) {
      showToast(error, true);
      return;
    }

    const deletedIds = new Set<string>();
    const details: string[] = [];
    let remaining = [...entries];

    if (rules.protocolsEnabled || rules.regionsEnabled) {
      const ids = cleaningListRowIds(remaining, getCountryCode, rules);
      ids.forEach((id) => deletedIds.add(id));
      remaining = remaining.filter((entry) => !deletedIds.has(entry.id));
      details.push(`指定协议/地区 ${ids.length} 个`);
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
    testing.removeResults(deletedIds);
    renderOutput();
    showToast(`清洗完成：${details.join("，")}；共删除 ${deletedIds.size} 个节点`);
  }

  mountDropdownMenu(dom.cleanMenu);
  dom.cleanConfigured.addEventListener("click", () => cleanNodes(cleaningRules));
  for (const { key, label } of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toolbar-menu-item";
    button.setAttribute("role", "menuitem");
    button.textContent = label;
    button.addEventListener("click", () => {
      const rules = { ...cleaningRules };
      for (const { key: flag } of actions) rules[flag] = flag === key;
      cleanNodes(rules);
    });
    dom.cleanMenuItems.append(button);
  }
  return { refreshButtons };
}
