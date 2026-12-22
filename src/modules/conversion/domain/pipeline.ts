import { diagnostic } from "../../../shared/model/diagnostic.ts";
import type { Diagnostic } from "../../../shared/model/diagnostic.ts";
import { deduplicateProxyNodes } from "../../node/api.ts";
import { encodeProxyNode } from "./encoders/encode-node.ts";
import type { EncodedProxyNode } from "./encoders/encode-node.ts";
import { preprocessInput, DEFAULT_PREPROCESS_LIMITS } from "./input/preprocessor.ts";
import type { PreprocessLimits } from "./input/preprocessor.ts";
import type { NodeSource, ProxyNode } from "../../../shared/model/proxy-node.ts";
import { parseContent } from "./parsers/registry.ts";

export interface SourceDocument {
  sourceId: string;
  sourceName?: string;
  content: string;
  format?: string;
  diagnostics?: Diagnostic[];
}

export interface ConversionOptions {
  deduplicate?: boolean;
  limits?: Partial<PreprocessLimits>;
  signal?: AbortSignal;
}

export type ConversionRunner = (sources: SourceDocument[], options?: ConversionOptions) => Promise<ConversionResult>;

export interface SourceStats {
  sourceId: string;
  fragmentCount: number;
  parsedNodes: number;
  outputNodes: number;
  warnings: number;
  errors: number;
}

export interface ConversionStats {
  sourceCount: number;
  fragmentCount: number;
  parsedNodes: number;
  validNodes: number;
  outputNodes: number;
  complete: number;
  lossy: number;
  invalid: number;
  unsupported: number;
  duplicates: number;
}

export interface ConversionResult {
  uris: string[];
  nodes: ProxyNode[];
  encoded: EncodedProxyNode[];
  diagnostics: Diagnostic[];
  sourceStats: SourceStats[];
  stats: ConversionStats;
  cancelled: boolean;
}

// 每个来源独立预处理和解析；节点总数仍受整批输入的统一上限约束。
function sourceContext(source: SourceDocument): NodeSource {
  return {
    sourceId: source.sourceId,
    ...(source.sourceName ? { sourceName: source.sourceName } : {}),
    format: source.format ?? "auto",
  };
}

function createSourceStat(sourceId: string, fragmentCount: number, parsedNodes: number): SourceStats {
  return { sourceId, fragmentCount, parsedNodes, outputNodes: 0, warnings: 0, errors: 0 };
}

function finishConversion(
  sources: SourceDocument[],
  options: ConversionOptions,
  diagnostics: Diagnostic[],
  sourceStats: SourceStats[],
  parsed: ProxyNode[],
  cancelled: boolean,
): ConversionResult {
  const deduped = deduplicateProxyNodes(parsed, options.deduplicate !== false);
  diagnostics.push(...deduped.diagnostics);
  const encoded = deduped.nodes.map(encodeProxyNode);
  for (const item of encoded) diagnostics.push(...item.diagnostics);
  const uris = encoded
    .map(item => item.uri)
    .filter((uri): uri is string => typeof uri === "string" && uri.trim().length > 0);

  const encodedCounts = new Map<string, number>();
  for (const item of encoded) {
    if (!item.uri) continue;
    for (const sourceId of new Set(item.node.sources.map(source => source.sourceId))) {
      encodedCounts.set(sourceId, (encodedCounts.get(sourceId) ?? 0) + 1);
    }
  }
  const diagnosticCounts = new Map<string, { warnings: number; errors: number }>();
  for (const item of diagnostics) {
    const count = diagnosticCounts.get(item.sourceId) ?? { warnings: 0, errors: 0 };
    if (item.severity === "warning") count.warnings++;
    if (item.severity === "error") count.errors++;
    diagnosticCounts.set(item.sourceId, count);
  }
  for (const stat of sourceStats) {
    stat.outputNodes = encodedCounts.get(stat.sourceId) ?? 0;
    stat.warnings = diagnosticCounts.get(stat.sourceId)?.warnings ?? 0;
    stat.errors = diagnosticCounts.get(stat.sourceId)?.errors ?? 0;
  }

  return {
    uris,
    nodes: deduped.nodes,
    encoded,
    diagnostics,
    sourceStats,
    cancelled,
    stats: {
      sourceCount: sources.length,
      fragmentCount: sourceStats.reduce((sum, item) => sum + item.fragmentCount, 0),
      parsedNodes: parsed.length,
      validNodes: encoded.filter(item => item.status !== "invalid" && item.status !== "unsupported").length,
      outputNodes: uris.length,
      complete: encoded.filter(item => item.status === "complete").length,
      lossy: encoded.filter(item => item.status === "lossy").length,
      invalid: encoded.filter(item => item.status === "invalid").length,
      unsupported: encoded.filter(item => item.status === "unsupported").length,
      duplicates: deduped.duplicateCount,
    },
  };
}

function recordCancellation(diagnostics: Diagnostic[], sourceId: string): void {
  diagnostics.push(diagnostic({ sourceId, stage: "pipeline" }, "cancelled", "warning", "Conversion was cancelled."));
}

function* convertSteps(sources: SourceDocument[], options: ConversionOptions): Generator<void, ConversionResult> {
  const limits = { ...DEFAULT_PREPROCESS_LIMITS, ...(options.limits ?? {}) };
  const diagnostics: Diagnostic[] = [];
  const sourceStats: SourceStats[] = [];
  const parsed: ProxyNode[] = [];
  let cancelled = false;
  let nodeLimitReported = false;

  for (const source of sources) {
    if (source.diagnostics?.length) diagnostics.push(...source.diagnostics);
    if (options.signal?.aborted) {
      cancelled = true;
      recordCancellation(diagnostics, source.sourceId);
      sourceStats.push(createSourceStat(source.sourceId, 0, 0));
      continue;
    }
    if (parsed.length >= limits.maxNodes) {
      if (!nodeLimitReported) {
        diagnostics.push(diagnostic({ sourceId: source.sourceId, stage: "pipeline" }, "node_limit", "warning", `Node count was capped at ${limits.maxNodes}.`));
        nodeLimitReported = true;
      }
      sourceStats.push(createSourceStat(source.sourceId, 0, 0));
      continue;
    }

    const preprocessed = preprocessInput(source.content, source.sourceId, limits);
    diagnostics.push(...preprocessed.diagnostics);
    const nodeSource = sourceContext(source);
    let parsedForSource = 0;
    for (const [fragmentIndex, fragment] of preprocessed.fragments.entries()) {
      yield;
      if (options.signal?.aborted) {
        cancelled = true;
        recordCancellation(diagnostics, source.sourceId);
        break;
      }
      const available = Math.max(0, limits.maxNodes - parsed.length);
      if (!available) {
        diagnostics.push(diagnostic({ sourceId: source.sourceId, stage: "pipeline" }, "node_limit", "warning", `Node count was capped at ${limits.maxNodes}.`));
        nodeLimitReported = true;
        break;
      }
      const result = parseContent(fragment, { ...nodeSource, location: `fragment[${fragmentIndex}]` }, available);
      diagnostics.push(...result.diagnostics);
      const accepted = result.nodes.slice(0, available);
      parsedForSource += accepted.length;
      parsed.push(...accepted);
      if (accepted.length < result.nodes.length) {
        diagnostics.push(diagnostic({ sourceId: source.sourceId, stage: "pipeline" }, "node_limit", "warning", `Node count was capped at ${limits.maxNodes}.`));
        nodeLimitReported = true;
        break;
      }
    }
    sourceStats.push(createSourceStat(source.sourceId, preprocessed.fragments.length, parsedForSource));
  }

  return finishConversion(sources, options, diagnostics, sourceStats, parsed, cancelled);
}

export function convertSources(sources: SourceDocument[], options: ConversionOptions = {}): ConversionResult {
  const steps = convertSteps(sources, options);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export async function convertSourcesAsync(sources: SourceDocument[], options: ConversionOptions = {}): Promise<ConversionResult> {
  const steps = convertSteps(sources, options);
  let next = steps.next();
  while (!next.done) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    // Keep cancellation responsive without paying a browser timer per URI.
    const until = performance.now() + 8;
    do { next = steps.next(); } while (!next.done && performance.now() < until);
  }
  return next.value;
}

export function convertSource(source: SourceDocument, options: ConversionOptions = {}): ConversionResult {
  return convertSources([source], options);
}

export function convertText(content: string, sourceId = "local", options: ConversionOptions = {}): ConversionResult {
  return convertSource({ sourceId, sourceName: sourceId, content }, options);
}
