import { normalizeIntegerSetting, type IntegerSetting } from "../../../shared/model/numeric-setting.ts";
import userAgents from "../../../shared/model/subscription-user-agents.json" with { type: "json" };

export interface RemoteRequestSettings {
  userAgent: string | null;
  concurrency: number;
  maxRedirects: number;
  timeoutSeconds: number;
  skipCertificateVerification: boolean;
}

export const FETCH_CONCURRENCY_RULE = { min: 1, max: 512, defaultValue: 10 } satisfies IntegerSetting;
export const REDIRECT_LIMIT = { min: 0, defaultValue: 5 } satisfies IntegerSetting;
export const REMOTE_TIMEOUT_SECONDS = { min: 1, defaultValue: 10 } satisfies IntegerSetting;
export const MIN_REMOTE_BATCH_BYTES = 1024 * 1024;
export const USER_AGENT_PRESETS: Readonly<Record<string, string>> = Object.fromEntries(userAgents);


export function displayUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    const path = url.pathname === "/" || !url.pathname ? "/" : "/…";
    return `${url.protocol}//${url.host}${path}${url.search ? "?…" : ""}`;
  } catch {
    return "无效地址";
  }
}


export function resolveFetchConcurrency(configured: number, totalRequests: number): number {
  return Math.min(totalRequests, normalizeIntegerSetting(configured, FETCH_CONCURRENCY_RULE));
}
