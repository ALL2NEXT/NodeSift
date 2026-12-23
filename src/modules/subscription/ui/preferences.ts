
import { bindSettingSwitch, bindSettingText } from "../../../shared/ui/settings-controls.ts";
import { mountNumberSetting } from "../../../shared/ui/settings-number.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import { FETCH_CONCURRENCY_RULE, REDIRECT_LIMIT, REMOTE_TIMEOUT_SECONDS, resolveFetchConcurrency } from "../domain/policy.ts";
import { remoteRequestSettings, type SubscriptionSettings } from "../domain/preferences.ts";
import type { SubscriptionElements } from "./elements.ts";

export function mountSubscriptionPreferences(
  dom: SubscriptionElements,
  initial: SubscriptionSettings,
  save: (settings: SubscriptionSettings) => void,
  setValidation: (message?: string) => void,
  isValidationVisible: () => boolean,
) {
  let settings = initial;
  let requestCount = 0;
  function renderSummary() {
    dom.settingsSummary.textContent = `并发 ${settings.concurrency} · 超时 ${settings.timeoutSeconds} 秒 · 重定向 ${settings.maxRedirects} 次`;
  }

  function update(patch: Partial<SubscriptionSettings>) {
    settings = { ...settings, ...patch };
    save(settings);
    renderSummary();
    if (isValidationVisible()) setValidation();
  }

  bindSettingSwitch(dom.remoteSubscriptionFetchEnabled, settings.enabled, (enabled) => update({ enabled }));
  bindSettingSwitch(dom.skipCertificateVerification, settings.skipCertificateVerification,
    (skipCertificateVerification) => update({ skipCertificateVerification }));

  dom.userAgentSelect.value = settings.userAgentPreset;
  dom.customUserAgent.value = settings.customUserAgent;
  dom.customUserAgentRow.hidden = settings.userAgentPreset !== "custom";
  dom.userAgentSelect.addEventListener("change", () => {
    update({ userAgentPreset: dom.userAgentSelect.value });
    dom.customUserAgentRow.hidden = settings.userAgentPreset !== "custom";
    if (!dom.customUserAgentRow.hidden) dom.customUserAgent.focus();
  });
  bindSettingText(dom.customUserAgent, () => update({ customUserAgent: dom.customUserAgent.value }));

  mountNumberSetting(dom.maxRedirects, REDIRECT_LIMIT, settings.maxRedirects,
    { unit: "次" }, (maxRedirects) => update({ maxRedirects }));
  mountNumberSetting(dom.remoteTimeoutSeconds, REMOTE_TIMEOUT_SECONDS, settings.timeoutSeconds,
    { unit: "秒", presets: [5, 10, 20] }, (timeoutSeconds) => update({ timeoutSeconds }));
  const concurrency = mountNumberSetting(dom.fetchConcurrency, FETCH_CONCURRENCY_RULE, settings.concurrency,
    { unit: "个" }, (value) => update({ concurrency: value }), (value) => {
      const effective = resolveFetchConcurrency(value, requestCount);
      return `预计并发 ${effective} 个 · 调度上限 ${requestCount} 个（本批请求数）`;
    });
  renderSummary();

  return {
    isEnabled: () => settings.enabled,
    setRequestCount(total: number) {
      requestCount = total;
      concurrency.refreshEstimate();
    },
    read() {
      try {
        return remoteRequestSettings(settings);
      } catch (error) {
        setValidation(failureFrom(error).message);
        throw error;
      }
    },
    setDisabled(disabled: boolean) {
      dom.settingsGroup.disabled = disabled;
      dom.remoteFetchOptions.disabled = disabled || !settings.enabled;
    },
  };
}
