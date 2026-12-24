import type {
  IpRegionLookupMethod, RegionLookupRequest, RegionLookupResult,
} from "../../../shared/model/native-contracts.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import type { NodeRow } from "../../node/api.ts";
import { detectionIps, type NodeTestController, type NodeTestKind } from "../../testing/api.ts";
import { countryCodeFromNodeName, countryNameForCode, normalizeRegionCode, UNKNOWN_REGION_CODE, type RegionLookupMethod, type RegionSummary } from "../domain/region.ts";
import type { RegionSettings } from "../domain/preferences.ts";

export type QueryRegions = (request: RegionLookupRequest) => Promise<RegionLookupResult[]>;

export interface RegionView {
  getCountryCode: (id: string) => string | null;
  getMethod: (kind: "entry" | "exit") => RegionLookupMethod;
  getIpLookup: (kind: "entry" | "exit", address: string) => {
    code: string | null | undefined;
    method: RegionLookupMethod | undefined;
    pending: boolean;
    state: RegionSummary["state"];
  };
  getNodeRegionSummary: (id: string, kind: "entry" | "exit") => RegionSummary;
  isNodeLookupRunning: () => boolean;
  isLookupRunning: () => boolean;
}

export function createRegionLookup({
  getOutputEntries, getSettings, testing, query, onNodesChanged, onIpChanged, appendLog,
}: {
  getOutputEntries: () => readonly NodeRow[];
  getSettings: () => RegionSettings;
  testing: Pick<NodeTestController, "getResult" | "getLinkDetectionSettings">;
  query: QueryRegions;
  onNodesChanged: () => void;
  onIpChanged: () => void;
  appendLog: (message: string, isError?: boolean) => void;
}) {
  const countryCodes = new Map<string, string>();
  let regionLookupState: "idle" | "running" | "done" | "error" = "idle";
  let regionLookupRunId = 0;
  const detectedIpRegionCodes = new Map<string, string | null>();
  const detectedIpRegionStates = new Map<string, RegionSummary["state"]>();
  const detectedIpRegionMethodsByKey = new Map<string, RegionLookupMethod>();
  const queuedDetectedIpRegions = new Map<
    string,
    { kind: "entry" | "exit"; address: string }
  >();
  const pendingDetectedIpRegions = new Set<string>();
  const reportedDetectedIpRegionErrors = new Set<RegionLookupMethod>();
  let detectedIpRegionLookupTask: Promise<void> | null = null;
  let detectedIpRegionLookupTimer: number | null = null;
  let detectedIpRegionLookupSignature = "";
  let detectedIpRegionLookupRunId = 0;

  async function byId(
    method: IpRegionLookupMethod,
    nodes: RegionLookupRequest["nodes"],
    database: string,
    concurrency: number,
  ) {
    const results = await query({ nodes: nodes.map(({ id, server }) => ({ id, server })), lookupMethod: method, concurrency,
      geoIpDatabasePath: method === "LOCAL_GEOIP" ? database : null });
    return new Map(results.map(({ id, countryCode }) => [id, normalizeRegionCode(countryCode)]));
  }

  function detectedIpRegionKey(
    kind: "entry" | "exit",
    address: string,
  ): string {
    return `${kind}:${address}`;
  }

  async function enrichOutputRegions() {
    const runId = ++regionLookupRunId;
    const entries = getOutputEntries();
    const { entryMethod, entryConcurrency, entryGeoIpDatabasePath } = getSettings();
    countryCodes.clear();
    if (entries.length === 0) {
      regionLookupState = "idle";
      onNodesChanged();
      return;
    }

    regionLookupState = "running";
    onNodesChanged();

    let lookupFailed = false;
    if (entryMethod === "NODE_NAME") {
      for (const entry of entries) {
        const countryCode = countryCodeFromNodeName(
          entry.originalName || entry.name,
        );
        if (countryCode) countryCodes.set(entry.id, countryCode);
      }
    } else {
      try {
        const resultById = await byId(entryMethod, [...entries], entryGeoIpDatabasePath, entryConcurrency);
        if (runId !== regionLookupRunId) return;
        for (const entry of entries) {
          const countryCode = resultById.get(entry.id);
          if (countryCode) countryCodes.set(entry.id, countryCode);
        }
      } catch (error) {
        if (runId !== regionLookupRunId) return;
        lookupFailed = true;
        appendLog(
          `${entryMethod === "LOCAL_GEOIP" ? "本地 GeoIP" : "远程地区 API"}查询失败：${failureFrom(error).message}`,
          true,
        );
      }
    }

    if (runId !== regionLookupRunId) return;
    regionLookupState = lookupFailed ? "error" : "done";
    onNodesChanged();
  }

  // 按入口和出口各自启用的查询来源批量查询 IP 地区。
  async function lookupQueuedDetectedIpRegions(runId: number) {
    while (
      runId === detectedIpRegionLookupRunId &&
      queuedDetectedIpRegions.size > 0
    ) {
      const jobs = [...queuedDetectedIpRegions.values()].slice(0, 128);
      for (const job of jobs)
        queuedDetectedIpRegions.delete(
          detectedIpRegionKey(job.kind, job.address),
        );

      for (const kind of ["entry", "exit"] as const) {
        const addresses = [
          ...new Set(
            jobs.filter((job) => job.kind === kind).map((job) => job.address),
          ),
        ];
        if (addresses.length === 0) continue;
        const settings = getSettings();
        const method = kind === "entry" ? settings.entryMethod : settings.exitMethod;
        if (method === "NODE_NAME") {
          for (const address of addresses) {
            const key = detectedIpRegionKey(kind, address);
            detectedIpRegionCodes.set(key, null);
            detectedIpRegionStates.set(key, "unrecognized");
            pendingDetectedIpRegions.delete(key);
          }
          continue;
        }
        const database = kind === "entry" ? settings.entryGeoIpDatabasePath : settings.exitGeoIpDatabasePath;
        const concurrency = kind === "entry" ? settings.entryConcurrency : settings.exitConcurrency;
        const unresolved = new Set(addresses);
        let lookupFailed = false;

        try {
          const nodes = Array.from(unresolved, address => ({ id: address, server: address }));
          const resultById = await byId(method, nodes, database, concurrency);
          if (runId !== detectedIpRegionLookupRunId) return;
          for (const address of unresolved) {
            const countryCode = resultById.get(address);
            if (!countryCode) continue;
            const key = detectedIpRegionKey(kind, address);
            detectedIpRegionCodes.set(key, countryCode);
            detectedIpRegionMethodsByKey.set(key, method);
          }
        } catch (error) {
          if (runId !== detectedIpRegionLookupRunId) return;
          lookupFailed = true;
          if (!reportedDetectedIpRegionErrors.has(method)) {
            reportedDetectedIpRegionErrors.add(method);
            const methodLabel =
              method === "LOCAL_GEOIP" ? "本地 GeoIP" : "远程地区 API";
            const sideLabel = kind === "entry" ? "入口" : "出口";
            appendLog(
              `${methodLabel}查询${sideLabel} IP 地区失败：${failureFrom(error).message}`,
              true,
            );
          }
        }

        if (runId !== detectedIpRegionLookupRunId) return;
        for (const address of addresses) {
          const key = detectedIpRegionKey(kind, address);
          if (!detectedIpRegionCodes.has(key))
            detectedIpRegionCodes.set(key, null);
          detectedIpRegionStates.set(
            key,
            detectedIpRegionCodes.get(key) ? "detected" : lookupFailed ? "failed" : "unrecognized",
          );
          pendingDetectedIpRegions.delete(key);
        }
      }
      onIpChanged();
    }
  }

  function scheduleDetectedIpRegionLookup() {
    if (
      queuedDetectedIpRegions.size === 0 ||
      detectedIpRegionLookupTask ||
      detectedIpRegionLookupTimer !== null
    )
      return;
    detectedIpRegionLookupTimer = setTimeout(() => {
      detectedIpRegionLookupTimer = null;
      if (queuedDetectedIpRegions.size === 0 || detectedIpRegionLookupTask)
        return;
      const runId = detectedIpRegionLookupRunId;
      detectedIpRegionLookupTask = lookupQueuedDetectedIpRegions(runId)
        .catch((error) =>
          appendLog(
            `入口/出口 IP 地区查询失败：${failureFrom(error).message}`,
            true,
          ),
        )
        .finally(() => {
          detectedIpRegionLookupTask = null;
          scheduleDetectedIpRegionLookup();
        });
    }, 100);
  }

  function queueDetectedIpRegionLookups(
    changedEntryId?: string,
    changedKind?: NodeTestKind,
  ) {
    const linkDetectionSettings = testing.getLinkDetectionSettings();
    const { entryMethod, exitMethod, entryConcurrency, exitConcurrency,
      entryGeoIpDatabasePath, exitGeoIpDatabasePath } = getSettings();
    const entryRegionEnabled =
      linkDetectionSettings?.entryRegionEnabled ?? true;
    const exitRegionEnabled = linkDetectionSettings?.exitRegionEnabled ?? true;
    const entryIpMethod = entryMethod === "NODE_NAME" ? null : entryMethod;
    const exitIpMethod = exitMethod === "NODE_NAME" ? null : exitMethod;
    const signature = JSON.stringify([
      entryMethod,
      entryConcurrency,
      exitMethod,
      exitConcurrency,
      entryIpMethod === "LOCAL_GEOIP" ? entryGeoIpDatabasePath : "",
      exitIpMethod === "LOCAL_GEOIP" ? exitGeoIpDatabasePath : "",
      entryRegionEnabled,
      exitRegionEnabled,
    ]);
    if (signature !== detectedIpRegionLookupSignature) {
      detectedIpRegionLookupSignature = signature;
      detectedIpRegionLookupRunId += 1;
      detectedIpRegionCodes.clear();
      detectedIpRegionStates.clear();
      detectedIpRegionMethodsByKey.clear();
      queuedDetectedIpRegions.clear();
      pendingDetectedIpRegions.clear();
      reportedDetectedIpRegionErrors.clear();
    }
    if (!entryIpMethod && !exitIpMethod) return;

    const nodes = getOutputEntries();
    const candidates: Array<{ entryId: string; kind: "entry" | "exit" }> = [];
    if (changedEntryId && changedKind === "entry" && entryRegionEnabled) {
      candidates.push({ entryId: changedEntryId, kind: changedKind });
    } else if (changedEntryId && changedKind === "exit" && exitRegionEnabled) {
      candidates.push({ entryId: changedEntryId, kind: changedKind });
    } else if (!changedEntryId) {
      for (const entry of nodes) {
        if (entryRegionEnabled)
          candidates.push({ entryId: entry.id, kind: "entry" });
        if (exitRegionEnabled)
          candidates.push({ entryId: entry.id, kind: "exit" });
      }
    }

    for (const { entryId, kind } of candidates) {
      const state = testing.getResult(entryId, kind);
      if (state?.state !== "done" || !state.result?.success) continue;
      const ipMethod = kind === "entry" ? entryIpMethod : exitIpMethod;
      if (!ipMethod) continue;
      for (const address of detectionIps(state.result, kind)) {
        const key = detectedIpRegionKey(kind, address);
        if (detectedIpRegionCodes.has(key) || pendingDetectedIpRegions.has(key))
          continue;
        queuedDetectedIpRegions.set(key, { kind, address });
        pendingDetectedIpRegions.add(key);
        detectedIpRegionStates.set(key, "pending");
      }
    }

    scheduleDetectedIpRegionLookup();
  }

  function readIpLookup(kind: "entry" | "exit", address: string) {
    const key = detectedIpRegionKey(kind, address);
    const pending = pendingDetectedIpRegions.has(key);
    return {
      code: detectedIpRegionCodes.get(key),
      method: detectedIpRegionMethodsByKey.get(key),
      pending,
      state: detectedIpRegionStates.get(key) ?? (pending ? "pending" : "not-tested" as const),
    };
  }

  function getNodeRegionSummary(id: string, kind: "entry" | "exit"): RegionSummary {
    const settings = getSettings();
    const method = kind === "entry" ? settings.entryMethod : settings.exitMethod;
    const detectionSettings = testing.getLinkDetectionSettings();
    const enabled = kind === "entry"
      ? detectionSettings.entryRegionEnabled ?? true
      : detectionSettings.exitRegionEnabled ?? true;
    const empty = (state: RegionSummary["state"]): RegionSummary => ({ state, names: [], codes: [] });
    if (!enabled) return empty("not-tested");

    const result = testing.getResult(id, kind);
    if (!result) return empty("not-tested");
    if (result.state === "running") return empty("pending");
    if (result.state === "unavailable") return empty("unavailable");
    if (result.state === "error" || result.result?.success === false) return empty("failed");
    if (result.state !== "done" || result.result?.success !== true) return empty("not-tested");

    const originalName = getOutputEntries().find(entry => entry.id === id)?.originalName ?? "";
    if (method === "NODE_NAME") {
      const nodeNameCode = kind === "entry" ? countryCodeFromNodeName(originalName) : null;
      if (nodeNameCode) {
        return {
          state: "detected",
          codes: [nodeNameCode],
          names: [countryNameForCode(nodeNameCode)],
        };
      }
      return empty("unrecognized");
    }

    const addresses = detectionIps(result.result, kind);
    const ipRegions = addresses.map(address => ({ address, ...readIpLookup(kind, address) }));
    const knownIpRegions = ipRegions.filter(region =>
      region.code && region.code !== UNKNOWN_REGION_CODE && region.method === method,
    );
    const pending = ipRegions.some(region => region.pending || region.state === "not-tested");
    const codes = [...new Set(knownIpRegions.map(region => region.code!))];
    const names = [...new Set(codes.map(countryNameForCode))];
    if (pending) return { state: "pending", names, codes };
    if (codes.length) return { state: "detected", names, codes };
    if (ipRegions.some(region => region.state === "failed")) return empty("failed");
    return empty("unrecognized");
  }

  return {
    enrichOutputRegions,
    queueDetectedIpRegionLookups,
    isNodeLookupRunning: () => regionLookupState === "running",
    isLookupRunning: () => regionLookupState === "running" ||
      detectedIpRegionLookupTask !== null || detectedIpRegionLookupTimer !== null ||
      queuedDetectedIpRegions.size > 0 || pendingDetectedIpRegions.size > 0,
    resetLookupState() {
      regionLookupRunId++;
      countryCodes.clear();
      regionLookupState = "idle";
    },
    getCountryCode: (id: string) => countryCodes.get(id) ?? null,
    getMethod: (kind: "entry" | "exit") => kind === "entry" ? getSettings().entryMethod : getSettings().exitMethod,
    getIpLookup: readIpLookup,
    getNodeRegionSummary,
  };
}
