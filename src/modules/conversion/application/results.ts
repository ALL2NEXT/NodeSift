import { createNodeRow, type NodeRow } from "../../node/api.ts";
import type { Diagnostic } from "../../../shared/model/diagnostic.ts";
import type { ConversionResult } from "../domain/pipeline.ts";
import { encodeProxyNode } from "../domain/encoders/encode-node.ts";

export function conversionRows(result: ConversionResult): NodeRow[] {
  const encodingsByNodeId = new Map(
    result.encoded.map((item) => [item.node.id, item]),
  );
  const diagnosticsById = new Map<string, Diagnostic[]>();
  for (const item of result.diagnostics) {
    if (item.nodeId === undefined) continue;
    const diagnostics = diagnosticsById.get(item.nodeId) ?? [];
    diagnostics.push(item);
    diagnosticsById.set(item.nodeId, diagnostics);
  }
  return result.nodes.map((node, index) => {
    const encoding = encodingsByNodeId.get(node.id) ?? encodeProxyNode(node);
    const nodeDiagnostics = [
      ...(diagnosticsById.get(node.id) ?? []),
      ...encoding.diagnostics,
    ];
    const diagnosticsByKey = new Map(
      nodeDiagnostics.map((item) => [
        [item.sourceId, item.stage, item.code, item.location, item.field, item.message].join("\u0000"),
        item,
      ]),
    );
    return createNodeRow(node, index, encoding.uri, encoding.status, [...diagnosticsByKey.values()]);
  });
}

export function shouldRetryAutomaticUserAgent(result: ConversionResult): boolean {
  if (result.stats.parsedNodes > 0) return false;
  return result.diagnostics.some(item =>
    ["unknown_format", "no_native_nodes", "no_proxy_section", "no_uri_nodes"].includes(item.code),
  );
}

export function mergeConversionResults(results: readonly ConversionResult[]): ConversionResult {
  const stats: ConversionResult["stats"] = {
    sourceCount: 0,
    fragmentCount: 0,
    parsedNodes: 0,
    validNodes: 0,
    outputNodes: 0,
    complete: 0,
    lossy: 0,
    invalid: 0,
    unsupported: 0,
    duplicates: 0,
  };
  for (const result of results) {
    stats.sourceCount += result.stats.sourceCount;
    stats.fragmentCount += result.stats.fragmentCount;
    stats.parsedNodes += result.stats.parsedNodes;
    stats.validNodes += result.stats.validNodes;
    stats.outputNodes += result.stats.outputNodes;
    stats.complete += result.stats.complete;
    stats.lossy += result.stats.lossy;
    stats.invalid += result.stats.invalid;
    stats.unsupported += result.stats.unsupported;
    stats.duplicates += result.stats.duplicates;
  }
  return {
    uris: results.flatMap(result => result.uris),
    nodes: results.flatMap(result => result.nodes),
    encoded: results.flatMap(result => result.encoded),
    diagnostics: results.flatMap(result => result.diagnostics),
    sourceStats: results.flatMap(result => result.sourceStats),
    stats,
    cancelled: results.some(result => result.cancelled),
  };
}
