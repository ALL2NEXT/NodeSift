import type { NodeTestController } from "../../testing/api.ts";
import { semanticFingerprint } from "./identity.ts";
import type { CleaningSettings, NodeCleaningRules, NodeRow } from "./model.ts";


// 仅按已完成的节点级测试结果清理；各链路指标按配置阈值判定是否不合格。
export function hasFailedTestResult(
  entryId: string,
  getResult: NodeTestController["getResult"],
  settings: CleaningSettings,
  rules: NodeCleaningRules,
): boolean {
  const kinds: Array<"tcping" | "loss" | "url204" | "bandwidth"> = [];
  if (rules.failedTcpingEnabled) kinds.push("tcping");
  if (rules.failedLossEnabled) kinds.push("loss");
  if (rules.failedUrl204Enabled) kinds.push("url204");
  if (rules.failedBandwidthEnabled) kinds.push("bandwidth");

  return kinds.some((kind) => {
    const result = getResult(entryId, kind);
    if (!result) return false;
    if (result.state === "error" || result.result?.success === false)
      return true;
    if (result.state !== "done") return false;
    if (kind === "tcping") {
      return (
        typeof result.result?.latencyMs === "number" &&
        result.result.latencyMs >
          settings.tcpingFailureThresholdMs
      );
    }
    if (kind === "url204") {
      return (
        typeof result.result?.latencyMs === "number" &&
        result.result.latencyMs >
          settings.url204FailureThresholdMs
      );
    }
    if (kind === "loss") {
      const lossRate = result.result?.lossRate;
      return typeof lossRate === "number" && Number.isFinite(lossRate) &&
        lossRate > settings.lossRateFailureThresholdPercent;
    }
    return (
      kind === "bandwidth" &&
      typeof result.result?.downloadMbps === "number" &&
      Number.isFinite(result.result.downloadMbps) &&
      result.result.downloadMbps <
        settings.bandwidthFailureThresholdMbps
    );
  });
}

export function hasFailedTestCleanupRule(rules: NodeCleaningRules): boolean {
  return rules.failedTcpingEnabled || rules.failedLossEnabled ||
    rules.failedUrl204Enabled || rules.failedBandwidthEnabled;
}

// 按语义指纹识别重复节点，并保留每组第一条。
export function duplicateRowIds(rows: readonly NodeRow[]): string[] {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const entry of rows) {
    const fingerprint = semanticFingerprint(entry.node);
    if (seen.has(fingerprint)) duplicates.push(entry.id);
    else seen.add(fingerprint);
  }
  return duplicates;
}

/** 验证清洗已启用至少一项规则，并检查已启用的名单条件是否完整。 */
export function cleaningRulesError(rules: NodeCleaningRules): string | null {
  if (
    !rules.protocolsEnabled &&
    !rules.regionsEnabled &&
    !hasFailedTestCleanupRule(rules) &&
    !rules.duplicatesEnabled
  ) return "请在“节点清洗”的“批量清洗”中至少选择一项规则";
  if (rules.protocolsEnabled && !rules.protocols.length)
    return "协议名单已启用，请至少选择一个协议";
  if (rules.regionsEnabled && !rules.regions.length)
    return "地区名单已启用，请至少选择一个地区";
  return null;
}

/** 按名单模式返回本次手动清洗要删除的节点行 ID。 */
export function cleaningListRowIds(
  rows: readonly NodeRow[],
  getCountryCode: (id: string) => string | null,
  rules: NodeCleaningRules,
): string[] {
  // 白名单要求所有已启用条件都匹配；黑名单命中任一条件就删除。
  const matches = (entry: NodeRow) => {
    const protocolMatches = rules.protocolsEnabled && rules.protocols.includes(entry.protocol);
    const regionMatches = rules.regionsEnabled &&
      rules.regions.includes(getCountryCode(entry.id) ?? "??");
    return rules.mode === "whitelist"
      ? (!rules.protocolsEnabled || protocolMatches) &&
          (!rules.regionsEnabled || regionMatches)
      : protocolMatches || regionMatches;
  };

  return rows
    .filter((entry) => rules.mode === "whitelist" ? !matches(entry) : matches(entry))
    .map((entry) => entry.id);
}
