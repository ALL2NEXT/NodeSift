export type NodeTestKind = "tcping" | "loss" | "url204" | "bandwidth" | "entry" | "exit";

export type TestCore = "sing-box" | "xray";

export interface NodeProxyTestProfile {
  core: TestCore;
  outbound?: Record<string, unknown>;
  endpoint?: Record<string, unknown>;
}

export interface NodeTestRequest {
  server: string;
  port: number;
  kind: NodeTestKind;
  core?: TestCore | null;
  outbound?: Record<string, unknown> | null;
  endpoint?: Record<string, unknown> | null;
  url?: string | null;
  backupUrl?: string | null;
  timeoutMs?: number | null;
  lossAttempts?: number | null;
  entryDnsUrl?: string | null;
  entryDnsRetries?: number | null;
  detectCdnType?: boolean | null;
  exitIpRetries?: number | null;
  warmupTimeoutMs?: number | null;
  measurementTimeoutMs?: number | null;
  durationMs?: number | null;
  bandwidthStreams?: number | null;
}

export interface NodeTestGroupRequest {
  probes: NodeTestRequest[];
}

export type IpFamilyStatus = "detected" | "empty" | "timeout" | "failed" | "not-tested";
export type IpStack = "dual" | "ipv4" | "ipv6" | "unknown";

export interface NodeTestResponse {
  readonly success: boolean;
  readonly latencyMs?: number;
  readonly latencyMinMs?: number;
  readonly latencyMaxMs?: number;
  readonly latencyJitterMs?: number;
  readonly lossRate?: number;
  readonly lossAttempts?: number;
  readonly lossSuccesses?: number;
  readonly latencySamplesMs?: readonly number[];
  readonly downloadMbps?: number;
  readonly downloadMaxMbps?: number;
  readonly downloadJitterMbps?: number;
  readonly downloadSamples?: ReadonlyArray<{ readonly durationMs: number; readonly mbps: number }>;
  readonly statusCode?: number;
  readonly ipv4?: readonly string[];
  readonly ipv6?: readonly string[];
  readonly ipv4Status?: IpFamilyStatus;
  readonly ipv6Status?: IpFamilyStatus;
  readonly ipStack?: IpStack;
  readonly ipCount?: number;
  readonly detectionTimeMs?: number;
  readonly ipv4Error?: string;
  readonly ipv6Error?: string;
  readonly cdnTypeDetected?: boolean;
  readonly cdnProvider?: string;
  readonly error?: string;
}

export interface NodeTestGroupProbeResult {
  readonly kind: NodeTestKind;
  readonly response: NodeTestResponse;
}

export interface NodeTestGroupResponse {
  readonly results: readonly NodeTestGroupProbeResult[];
}

export interface FetchedSubscription {
  content: string;
  finalUrl: string;
  contentType: string | null;
  subscriptionUserInfo: string | null;
  bytes: number;
  usedUserAgent: string;
}

export interface SubscriptionRequest {
  url: string;
  userAgent?: string | null;
  requestId?: string | null;
  skipCertificateVerification?: boolean | null;
  maxRedirects?: number | null;
  timeoutSeconds?: number | null;
}

export type IpRegionLookupMethod = "LOCAL_GEOIP" | "REMOTE_API";
export interface RegionLookupRequest {
  nodes: Array<{ id: string; server: string }>;
  lookupMethod: IpRegionLookupMethod;
  geoIpDatabasePath: string | null;
  concurrency: number;
}
export interface RegionLookupResult {
  id: string;
  countryCode: string | null;
}

type FilePath = { path: string };
type TextFile = FilePath & { content: string };
type BinaryFile = FilePath & { contentBase64: string };
type Command<Args, Response> = { args: Args; response: Response };

export interface NativeCommands {
  fetch_subscription: Command<SubscriptionRequest, FetchedSubscription>;
  cancel_subscription: Command<{ requestId: string }, boolean>;
  read_text_file: Command<FilePath, string>;
  save_text_file: Command<TextFile, string>;
  save_xlsx_file: Command<BinaryFile, string>;
  save_png_file: Command<BinaryFile, string>;
  save_diagnostics_file: Command<TextFile, string>;
  capture_full_screens: Command<undefined, string[]>;
  lookup_node_regions: Command<RegionLookupRequest, RegionLookupResult[]>;
  run_node_test: Command<{ request: NodeTestRequest }, NodeTestResponse>;
  run_node_test_group: Command<{ request: NodeTestGroupRequest }, NodeTestGroupResponse>;
}
