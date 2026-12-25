import { targetSemantics } from "../../../shared/model/target-semantics.ts";
import type { NodeRow } from "../../node/api.ts";

type LossyConversionLogEntry = Pick<NodeRow,
  "id" | "name" | "server" | "port" | "protocol" | "uri" | "conversionStatus" | "conversionDiagnostics" | "node"
>;

export interface LossyConversionLogOptions {
  scope: "all";
  generatedAt?: string;
}

type SafeJsonValue =
  | string
  | number
  | boolean
  | null
  | SafeJsonValue[]
  | { [key: string]: SafeJsonValue };

const SENSITIVE_KEY = /^(?:.*(?:password|passwd|pwd|uuid|token|secret|privatekey|credential|username|apikey|accesskey|cookie).*|auth(?:|str|token|key|password|orization|entication)|user|userpass|login)$/i;
const OMITTED_KEY = /^(?:raw.*|.*uri)$/i;
const URI_VALUE = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;

function sanitizeString(value: string): string {
  return value.replace(URI_VALUE, "[URI omitted]");
}

function toJsonValue(
  value: unknown,
  seen: WeakSet<object>,
  key?: string,
): SafeJsonValue {
  const normalizedKey = key?.toLowerCase().replace(/[-_]/g, "");
  if (normalizedKey && SENSITIVE_KEY.test(normalizedKey)) return "[REDACTED]";
  if (normalizedKey && OMITTED_KEY.test(normalizedKey)) return "[OMITTED]";
  if (value === null) return null;
  if (typeof value === "string") return sanitizeString(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "undefined") return "[undefined]";
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    const safe = value.map((item) => toJsonValue(item, seen));
    seen.delete(value);
    return safe;
  }
  const safe = Object.fromEntries(
    Object.entries(value).map(([childKey, childValue]) => [
      childKey,
      toJsonValue(childValue, seen, childKey),
    ]),
  );
  seen.delete(value);
  return safe;
}

function toJsonRecord(value: Record<string, unknown>): {
  [key: string]: SafeJsonValue;
} {
  const safe = toJsonValue(value, new WeakSet<object>());
  return typeof safe === "object" && safe !== null && !Array.isArray(safe)
    ? safe
    : {};
}

export function buildLossyConversionLog(
  entries: LossyConversionLogEntry[],
  options: LossyConversionLogOptions,
) {
  // Keep informational decisions in aggregate only. No repeated metadata or
  // credentials, and no core diagnostics in the URI loss count.
  const categoryCounts = { metadata: 0, default: 0, disabled: 0, unsupported: 0, semantic_loss: 0, invalid: 0 };
  for (const entry of entries) {
    for (const decision of targetSemantics(entry.node, "uri")) {
      if (decision.category === "metadata" || decision.category === "default" || decision.category === "disabled") {
        categoryCounts[decision.category]++;
      }
    }
    for (const item of entry.conversionDiagnostics) {
      if (item.target && item.target !== "uri" || item.severity === "info") continue;
      if (item.category === "invalid" || item.category === "semantic_loss" || item.category === "unsupported") {
        categoryCounts[item.category]++;
      }
    }
  }
  const lossyEntries = entries.filter(
    (entry) => entry.conversionStatus === "lossy",
  );
  const nodes = lossyEntries.map((entry) => {
    const diagnostics = entry.conversionDiagnostics.filter(
      (item) => item.code === "field_not_encoded" && (!item.target || item.target === "uri"),
    );
    const unencodedFields = [
      ...new Set(diagnostics.map((item) => item.field).filter((field): field is string => !!field)),
    ].sort();
    return {
      id: sanitizeString(entry.id),
      name: sanitizeString(entry.name),
      protocol: entry.protocol,
      server: sanitizeString(entry.server),
      port: entry.port,
      sources: entry.node.sources.map((source) => ({
        sourceId: sanitizeString(source.sourceId),
        format: sanitizeString(source.format),
        ...(source.location ? { location: sanitizeString(source.location) } : {}),
      })),
      unencodedFields,
      diagnostics: diagnostics.map((item) => ({
        sourceId: sanitizeString(item.sourceId),
        stage: sanitizeString(item.stage),
        target: item.target ?? "uri",
        category: item.category ?? "semantic_loss",
        origin: item.origin ?? "nodesift",
        code: sanitizeString(item.code),
        severity: item.severity,
        message: sanitizeString(item.message),
        ...(item.location ? { location: sanitizeString(item.location) } : {}),
        ...(item.field ? { field: sanitizeString(item.field) } : {}),
        ...(item.compatibility ? { compatibility: item.compatibility } : {}),
      })),
      settings: toJsonRecord(entry.node.settings),
      extensions: toJsonRecord(entry.node.extensions),
    };
  });
  const unencodedFields = [
    ...new Set(nodes.flatMap((node) => node.unencodedFields)),
  ].sort();

  return {
    schemaVersion: 3,
    target: "uri",
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    scope: options.scope,
    summary: {
      lossyNodeCount: nodes.length,
      categoryCounts,
      distinctUnencodedFieldCount: unencodedFields.length,
      unencodedFields,
    },
    nodes,
  };
}
