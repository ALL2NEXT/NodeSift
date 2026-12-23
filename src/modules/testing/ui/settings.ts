
import { getElement as byId } from "../../../shared/ui/element.ts";
import { bindSettingSwitch, bindSettingText, mountSegmentedSetting } from "../../../shared/ui/settings-controls.ts";
import { mountNumberSetting, secondsFromMilliseconds } from "../../../shared/ui/settings-number.ts";
import { mountOrderedChecklist } from "../../../shared/ui/settings-order.ts";
import { createSettingSelectionGroup } from "../../../shared/ui/settings-selection.ts";
import type { LinkDetectionSettings } from "../domain/model.ts";
import { testConcurrency, testEnabled } from "../domain/plans.ts";
import {
  DEFAULT_204_URL, DEFAULT_BANDWIDTH_URL, DEFAULT_CUSTOM_DNS_URL,
  EXIT_IP_SOURCES, TEST_CONCURRENCY, TEST_KINDS, TEST_NUMBER_SETTINGS, UNLOCK_SERVICES, UNLOCK_SERVICE_GROUPS,
  type EntryDnsMode, type ExitIpFamilyMode,
  type IpFamilyMode, type TestSettings,
} from "../domain/settings.ts";

export function bindTestSettings(initial: TestSettings, onChange: (settings: TestSettings) => void) {
  let settings = initial;
  let nodeCount = 0;
  const summary = {
    tcping: byId<HTMLOutputElement>("node-test-tcping-summary"),
    loss: byId<HTMLOutputElement>("node-test-loss-summary"),
    url204: byId<HTMLOutputElement>("node-test-url204-summary"),
    bandwidth: byId<HTMLOutputElement>("node-test-bandwidth-summary"),
    entry: byId<HTMLOutputElement>("node-test-entry-summary"),
    exit: byId<HTMLOutputElement>("node-test-exit-summary"),
    unlock: byId<HTMLOutputElement>("node-test-unlock-summary"),
  };
  const seconds = (milliseconds: number) => `${Number((milliseconds / 1_000).toFixed(1))} 秒`;
  function renderSummaries() {
    summary.tcping.textContent = `超时 ${seconds(settings.tcpingTimeoutMs)} · 并发 ${settings.tcpingConcurrency}`;
    summary.loss.textContent = `探测 ${settings.lossAttempts} 次 · 并发 ${settings.lossConcurrency}`;
    summary.url204.textContent = `预热 ${seconds(settings.url204WarmupTimeoutMs)} · 测量 ${seconds(settings.url204MeasurementTimeoutMs)} · 并发 ${settings.url204Concurrency}`;
    summary.bandwidth.textContent = `时长 ${seconds(settings.bandwidthDurationMs)} · ${settings.bandwidthStreams} 流 · 并发 ${settings.bandwidthConcurrency}`;
    summary.entry.textContent = `并发 ${settings.entryConcurrency} · DNS ${seconds(settings.entryDnsTimeoutMs)} · 重试 ${settings.entryDnsRetries} 次`;
    const family = { auto: "自动", ipv4: "仅 IPv4", ipv6: "仅 IPv6" }[settings.exitIpFamily];
    summary.exit.textContent = `${family} · ${settings.exitIpSources.length} 个来源 · 并发 ${settings.exitConcurrency} · 重试 ${settings.exitIpRetries} 次`;
    summary.unlock.textContent = `服务 ${settings.unlockTestIds.length} 项 · 节点并发 ${settings.unlockConcurrency} · 请求并发 ${settings.unlockRequestConcurrency} · 超时 ${seconds(settings.unlockServiceTimeoutMs)}`;
  }

  const update = (patch: Partial<TestSettings>) => {
    settings = { ...settings, ...patch };
    renderSummaries();
    onChange(settings);
  };

  const timeControls = [
    ["tcpingTimeoutMs", "tcping-timeout", [1_000, 2_000, 5_000]],
    ["url204WarmupTimeoutMs", "url204-warmup-timeout", [2_000, 4_000, 8_000]],
    ["url204MeasurementTimeoutMs", "url204-measurement-timeout", [1_000, 2_000, 5_000]],
    ["bandwidthDurationMs", "bandwidth-duration", []],
    ["entryDnsTimeoutMs", "entry-dns-timeout", [2_000, 5_000, 10_000]],
    ["exitIpTimeoutMs", "exit-ip-timeout", [5_000, 10_000, 20_000]],
    ["unlockServiceTimeoutMs", "service-timeout", [1_000, 3_000, 5_000]],
  ] as const;
  for (const [key, id, presets] of timeControls) {
    mountNumberSetting(byId(`node-test-${id}`), TEST_NUMBER_SETTINGS[key], settings[key],
      { ...secondsFromMilliseconds, presets }, (value) => update({ [key]: value }));
  }

  const countControls = [
    ["bandwidthStreams", "bandwidth-streams", "条"],
    ["entryDnsRetries", "entry-dns-retries", "次"],
    ["exitIpRetries", "exit-ip-retries", "次"],
    ["unlockRequestConcurrency", "unlock-request-concurrency", "个"],
  ] as const;
  for (const [key, id, unit] of countControls) {
    mountNumberSetting(byId(`node-test-${id}`), TEST_NUMBER_SETTINGS[key], settings[key], { unit },
      (value) => update({ [key]: value }));
  }
  mountNumberSetting(
    byId("node-test-loss-attempts"),
    TEST_NUMBER_SETTINGS.lossAttempts,
    settings.lossAttempts,
    { unit: "次" },
    (lossAttempts) => update({ lossAttempts }),
  );

  const concurrencyControls = TEST_KINDS.map((kind) => {
    const rule = TEST_CONCURRENCY[kind];
    return mountNumberSetting(byId(`node-test-${kind}-concurrency`), rule, settings[rule.key], { unit: "个" },
      (value) => update({ [rule.key]: value }), (value) => {
        const effective = testEnabled(kind, settings) ? testConcurrency(kind, { ...settings, [rule.key]: value }, nodeCount) : 0;
        return `预计并发 ${effective} 个 · 调度上限 ${rule.max} 个`;
    });
  });

  const urls = [
    ["url204", "url204", DEFAULT_204_URL],
    ["url204Backup", "url204-backup", ""],
    ["bandwidthUrl", "bandwidth-url", DEFAULT_BANDWIDTH_URL],
    ["entryDnsUrl", "entry-dns-url", DEFAULT_CUSTOM_DNS_URL],
  ] as const;
  for (const [key, id, fallback] of urls) {
    const input = byId<HTMLInputElement>(`node-test-${id}`);
    input.value = settings[key];
    bindSettingText(input, () => {
      input.value = input.value.trim() || fallback;
      if (input.value !== settings[key]) update({ [key]: input.value });
    });
  }

  const customDnsRow = byId("node-test-entry-dns-url-row");
  const dnsMode = byId<HTMLSelectElement>("node-test-entry-dns-mode");
  dnsMode.value = settings.entryDnsMode;
  customDnsRow.hidden = settings.entryDnsMode !== "custom";
  dnsMode.addEventListener("change", () => {
    const entryDnsMode = dnsMode.value as EntryDnsMode;
    customDnsRow.hidden = entryDnsMode !== "custom";
    update({ entryDnsMode });
  });

  const ipFamilies = [
    { value: "ipv4", title: "仅 IPv4" },
    { value: "ipv6", title: "仅 IPv6" },
  ] as const;
  mountSegmentedSetting<IpFamilyMode>(byId("node-test-entry-ip-family"), [
    { value: "all", title: "全部地址" }, ...ipFamilies,
  ], settings.entryIpFamily, (entryIpFamily) => update({ entryIpFamily }));

  mountSegmentedSetting<ExitIpFamilyMode>(byId("node-test-exit-ip-family"), [
    { value: "auto", title: "自动" }, ...ipFamilies,
  ], settings.exitIpFamily, (exitIpFamily) => {
    update({ exitIpFamily });
  });
  mountOrderedChecklist(byId("node-test-exit-ip-sources"), EXIT_IP_SOURCES, settings.exitIpSources, (exitIpSources) => {
    update({ exitIpSources, exitIpSourcesCustomOrder: true });
  }, "至少保留一个出口 IP 查询源");

  const scheduling = {
    entry: byId<HTMLFieldSetElement>("node-test-entry-scheduling"),
    exit: byId<HTMLFieldSetElement>("node-test-exit-scheduling"),
  };
  const switches = [
    ["entryIpEnabled", "entry-ip"],
    ["entryRegionEnabled", "entry-region"],
    ["entryTypeEnabled", "entry-type"],
    ["exitIpEnabled", "exit-ip"],
    ["exitRegionEnabled", "exit-region"],
    ["exitTypeEnabled", "exit-type"],
  ] as const satisfies readonly [keyof LinkDetectionSettings, string][];
  const syncScheduling = () => {
    scheduling.entry.disabled = !testEnabled("entry", settings);
    scheduling.exit.disabled = !testEnabled("exit", settings);
  };
  for (const [key, id] of switches) {
    bindSettingSwitch(byId(`node-test-${id}-enabled`), settings[key], (checked) => {
      update({ [key]: checked });
      syncScheduling();
    });
  }
  syncScheduling();

  const unlockServices = byId("node-test-unlock-services");
  const unlockCount = byId("node-test-unlock-count");
  const syncUnlockCount = () => {
    unlockCount.textContent = `已选 ${settings.unlockTestIds.length}/${UNLOCK_SERVICES.length}`;
  };
  for (const { id, title, services } of UNLOCK_SERVICE_GROUPS) {
    const items = services.map((service) => ({
      value: service.id,
      title: service.name,
      icon: `/icons/services/${service.id}.svg`,
    }));
    const groupIds = new Set(items.map((item) => item.value));
    unlockServices.append(createSettingSelectionGroup(`node-test-unlock-group-${id}`, title, items,
      settings.unlockTestIds.filter((value) => groupIds.has(value)), (selected) => {
        const retained = settings.unlockTestIds.filter((value) => !groupIds.has(value) || selected.includes(value));
        const next = [...new Set([...retained, ...selected])];
        if (!next.length) return "至少保留一项解锁检测服务";
        update({ unlockTestIds: next });
        syncUnlockCount();
      }));
  }
  syncUnlockCount();
  renderSummaries();

  return {
    update,
    refreshEstimates(total: number) {
      nodeCount = total;
      for (const control of concurrencyControls) control.refreshEstimate();
    },
  };
}
