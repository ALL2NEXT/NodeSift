import { normalizeIntegerSetting } from "../../../shared/model/numeric-setting.ts";
import { ConversionError } from "../../../shared/util/failure.ts";
import {
  FETCH_CONCURRENCY_RULE, REDIRECT_LIMIT, REMOTE_TIMEOUT_SECONDS, USER_AGENT_PRESETS,
  type RemoteRequestSettings,
} from "./policy.ts";

export interface SubscriptionSettings {
  userAgentPreset: string;
  customUserAgent: string;
  skipCertificateVerification: boolean;
  maxRedirects: number;
  timeoutSeconds: number;
  concurrency: number;
}

export function normalizeSubscriptionSettings(value: unknown): SubscriptionSettings {
  const stored = value && typeof value === "object" ? value as Partial<SubscriptionSettings> : {};
  const preset = stored.userAgentPreset;
  return {
    userAgentPreset: typeof preset === "string" && (preset === "custom" || Object.prototype.hasOwnProperty.call(USER_AGENT_PRESETS, preset)) ? preset : "auto",
    customUserAgent: typeof stored.customUserAgent === "string" ? stored.customUserAgent : "",
    skipCertificateVerification: stored.skipCertificateVerification !== false,
    maxRedirects: normalizeIntegerSetting(stored.maxRedirects, REDIRECT_LIMIT),
    timeoutSeconds: normalizeIntegerSetting(stored.timeoutSeconds, REMOTE_TIMEOUT_SECONDS),
    concurrency: normalizeIntegerSetting(stored.concurrency, FETCH_CONCURRENCY_RULE),
  };
}

export function remoteRequestSettings(settings: SubscriptionSettings): RemoteRequestSettings {
  const { userAgentPreset, customUserAgent, concurrency,
    maxRedirects, timeoutSeconds, skipCertificateVerification } = settings;
  let userAgent = USER_AGENT_PRESETS[userAgentPreset] ?? null;
  if (userAgentPreset === "custom") {
    userAgent = customUserAgent.trim();
    if (!userAgent || /[\r\n]/.test(userAgent)) {
      throw new ConversionError("invalid_user_agent", userAgent ? "User-Agent 不能包含换行。" : "自定义 User-Agent 不能为空。");
    }
  }
  return { userAgent, maxRedirects, timeoutSeconds, skipCertificateVerification, concurrency };
}
