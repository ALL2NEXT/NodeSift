import { encodeProxyNode } from "../modules/conversion/api.ts";
import { createConversionRunner, mountConversion } from "../modules/conversion/composition.ts";
import { mountExport } from "../modules/export/composition.ts";
import { mountImport } from "../modules/import/composition.ts";
import {
  countryNameForCode, REGION_CODES, UNKNOWN_REGION_CODE, type RegionView,
} from "../modules/location/api.ts";
import { mountLocation } from "../modules/location/composition.ts";
import { createNodeCollection } from "../modules/node/api.ts";
import { prepareNodeMaintenance } from "../modules/node/composition.ts";
import { prepareRename } from "../modules/rename/composition.ts";
import { mountOutput } from "../modules/output/composition.ts";
import { mountSettings } from "../modules/settings/composition.ts";
import { mountSubscription } from "../modules/subscription/composition.ts";
import { mountTesting } from "../modules/testing/composition.ts";
import { getElement } from "../shared/ui/element.ts";
import { createStatusUi } from "./ui/status.ts";

function mountApp() {
  const nodes = createNodeCollection();
  // Cleaning reads the legacy bandwidth threshold before testing upgrades its stored schema.
  const mountMaintenance = prepareNodeMaintenance();
  const mountRename = prepareRename();
  let refreshExportButtons = () => {};
  const status = createStatusUi(isRunning, () => refreshExportButtons());
  const runner = createConversionRunner(
    () => new Worker(new URL("../workers/conversion.worker.ts", import.meta.url), { type: "module" }),
  );
  const subscriptions = mountSubscription({
    ...status,
    shouldRetryContent: runner.shouldRetryContent,
  });
  const input = mountImport({
    ...status, isRunning,
    detectInput: runner.detectInput,
    additionalOpenButtons: [getElement<HTMLButtonElement>("empty-import-button")],
    onConvert: () => { void conversion.startConversion(); },
  });
  const regionOptions = REGION_CODES.map((code) => ({
    value: code,
    label: `${countryNameForCode(code)} · ${code}`,
  }));
  const output = mountOutput({
    getNodes: nodes.list,
    getTesting: () => testing,
    getRegions: (): RegionView => regions,
    onRendered: refreshResultControls,
  });
  const testing: ReturnType<typeof mountTesting> = mountTesting({
    showToast: status.showToast,
    getEntries: output.getOutputEntries,
    onResultsChanged: (id, kinds) => {
      if (id === undefined) {
        output.scheduleRender();
        return;
      }
      for (const kind of kinds ?? []) {
        if (kind === "entry" || kind === "exit") regions.queueDetectedIpRegionLookups(id, kind);
      }
      output.scheduleRowUpdate(id);
    },
    onTestStarted: (label) => {
      output.scheduleRender();
      status.setProcessingStatus(`正在执行${label}`, "running");
    },
    onTestProgress: (done, total, label) => {
      status.updateNodeTestProgress(done, total, label);
      status.setProcessingStatus(
        label,
        label.startsWith("正在执行") ? "running" : "done",
      );
    },
  });
  const regions = mountLocation({
    getOutputEntries: nodes.list,
    testing,
    isRunning,
    renderOutput: output.render,
    scheduleOutputRender: output.scheduleRender,
    appendLog: status.appendLog,
  });
  const maintenance = mountMaintenance({
    nodes, testing, isRunning,
    isRegionLookupRunning: regions.isNodeLookupRunning,
    getOutputEntries: output.getOutputEntries,
    getCountryCode: (id) => regions.getCountryCode(id) ?? UNKNOWN_REGION_CODE,
    regionOptions,
    renderOutput: output.render,
    showToast: status.showToast,
  });
  const exporter = mountExport({
    ...output,
    createWorker: () =>
      new Worker(new URL("../workers/export.worker.ts", import.meta.url), { type: "module" }),
    showToast: status.showToast,
    getRunLogContent: status.getLogContent,
  });
  refreshExportButtons = exporter.refreshButtons;
  const conversion = mountConversion({
    ...status,
    readImportInput: input.readImportInput,
    readRemoteSettings: subscriptions.preferences.read,
    fetcher: subscriptions.fetcher,
    convert: runner.convert,
    onConversionReset() {
      runner.clearProbeCache();
      testing.clearResults();
      nodes.replace([]);
      regions.resetLookupState();
    },
    onConversionResult(rows) {
      nodes.replace(rows);
      output.render();
      void regions.enrichOutputRegions();
    },
    onConversionFinished: runner.clearProbeCache,
    setBusy(busy) {
      input.setDisabled(busy);
      subscriptions.preferences.setDisabled(busy);
      conversion.refreshButton(busy);
      regions.refreshInputs(busy);
      maintenance.refreshButtons();
      rename.refresh();
      status.setProcessingStatus(busy ? "处理中" : "", busy ? "running" : "idle");
    },
    setProcessingStatus(label, state) {
      status.setProcessingStatus(label, state);
      if ((label === "全部完成" || label === "部分完成") && output.getOutputEntries().length > 0)
        input.closeDialog();
    },
    onRunningChange: output.render,
  });

  const rename = mountRename({
    nodes, testing, regions,
    encode: (node) => {
      const { uri, status: conversionStatus, diagnostics } = encodeProxyNode(node);
      return { uri, conversionStatus, conversionDiagnostics: diagnostics };
    },
    isConversionRunning: isRunning,
    getOutputEntries: output.getOutputEntries,
    renderOutput: output.render,
    showToast: status.showToast,
  });

  function isRunning(): boolean {
    return conversion.isRunning();
  }

  function refreshResultControls() {
    status.setNodeCount(nodes.list().length);
    testing.refreshButtons();
    regions.refreshInputs(isRunning());
    exporter.refreshButtons();
    maintenance.refreshButtons();
    rename.refresh();
  }

  mountSettings(() => {
    output.showColumnSettings();
  });
  output.render();
  output.bind();
}

mountApp();
