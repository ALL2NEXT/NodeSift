import type { Diagnostic, ConversionStatus } from "../../../shared/model/diagnostic.ts";
import type { ProxyNode, ProxyProtocol } from "../../../shared/model/proxy-node.ts";

export interface NodeRow {
  readonly id: string;
  readonly name: string;
  readonly originalName: string;
  readonly server: string;
  readonly port: number;
  readonly protocol: ProxyProtocol;
  readonly uri: string | null;
  readonly conversionStatus: ConversionStatus;
  readonly conversionDiagnostics: readonly Diagnostic[];
  readonly node: ProxyNode;
}

export interface CleaningSettings {
  tcpingFailureThresholdMs: number;
  lossRateFailureThresholdPercent: number;
  url204FailureThresholdMs: number;
  bandwidthFailureThresholdMbps: number;
}

export interface NodeCleaningRules {
  protocolsEnabled: boolean;
  protocols: ProxyProtocol[];
  regionsEnabled: boolean;
  regions: string[];
  failedTcpingEnabled: boolean;
  failedLossEnabled: boolean;
  failedUrl204Enabled: boolean;
  failedBandwidthEnabled: boolean;
  duplicatesEnabled: boolean;
}

export function createNodeRow(
  node: ProxyNode,
  index: number,
  uri: string | null,
  conversionStatus: ConversionStatus,
  conversionDiagnostics: readonly Diagnostic[],
): NodeRow {
  return {
    id: node.id + "-" + index,
    name: node.name,
    originalName: node.name,
    server: node.server,
    port: node.port,
    protocol: node.protocol,
    uri,
    conversionStatus,
    conversionDiagnostics,
    node,
  };
}
