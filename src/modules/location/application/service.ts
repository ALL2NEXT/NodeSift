import type {
  IpRegionLookupMethod, RegionLookupRequest, RegionLookupResult,
} from "../../../shared/model/native-contracts.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import type { NodeRow } from "../../node/api.ts";
import { detectionIps, type NodeTestController, type NodeTestKind } from "../../testing/api.ts";
import { countryCodeFromNodeName, countryNameForCode, normalizeRegionCode, nodeNameTakesPriority, UNKNOWN_REGION_CODE, type RegionLookupMethod, type RegionSummary } from "../domain/region.ts";
import type { RegionSettings } from "../domain/preferences.ts";

export type QueryRegions = (request: RegionLookupRequest) => Promise<RegionLookupResult[]>;

export interface RegionView {
  getCountryCode: (id: string) => string | null;
  getMethods: (kind: "entry" | "exit") => readonly RegionLookupMethod[];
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
    const { entryMethods, entryConcurrency, entryGeoIpDatabasePath } = getSettings();
    countryCodes.clear();
    if (entries.length === 0) {
      regionLookupState = "idle";
      onNodesChanged();
      return;
    }

    regionLookupState = entryMethods.length > 0 ? "running" : "done";
    onNodesChanged();

    const unresolved = new Map(entries.map((entry) => [entry.id, entry]));
    let lookupFailed = false;
    for (const method of entryMethods) {
      if (runId !== regionLookupRunId) return;
      if (unresolved.size === 0) break;

      if (method === "NODE_NAME") {
        for (const [id, entry] of unresolved) {
          const countryCode = countryCodeFromNodeName(
            entry.originalName || entry.name,
          );
          if (!countryCode) continue;
          countryCodes.set(id, countryCode);
          unresolved.delete(id);
        }
        continue;
      }

      const pendingEntries = [...unresolved.values()];
      if (pendingEntries.length === 0) break;
      try {
        const resultById = await byId(method, pendingEntries, entryGeoIpDatabasePath, entryConcurrency);
        if (runId !== regionLookupRunId) return;
        for (const id of unresolved.keys()) {
          const countryCode = resultById.get(id);
          if (!countryCode) continue;
          countryCodes.set(id, countryCode);
          unresolved.delete(id);
        }
      } catch (error) {
        lookupFailed = true;
        appendLog(
          `${method === "LOCAL_GEOIP" ? "本地 GeoIP" : "远程地区 API"}查询失败：${failureFrom(error).message}`,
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
        const selectedMethods = kind === "entry" ? settings.entryMethods : settings.exitMethods;
        const database = kind === "entry" ? settings.entryGeoIpDatabasePath : settings.exitGeoIpDatabasePath;
        const concurrency = kind === "entry" ? settings.entryConcurrency : settings.exitConcurrency;
        const methods = selectedMethods.filter(
          (method): method is Exclude<RegionLookupMethod, "NODE_NAME"> =>
            method !== "NODE_NAME",
        );
        const unresolved = new Set(addresses);
        let lookupFailed = false;

        for (const method of methods) {
          if (runId !== detectedIpRegionLookupRunId) return;
          if (unresolved.size === 0) break;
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
              unresolved.delete(address);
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
    const { entryMethods: entryRegionMethods, exitMethods: exitRegionMethods,
      entryConcurrency: entryRegionConcurrency, exitConcurrency: exitRegionConcurrency,
      entryGeoIpDatabasePath, exitGeoIpDatabasePath } = getSettings();
    const entryRegionEnabled =
      linkDetectionSettings?.entryRegionEnabled ?? true;
    const exitRegionEnabled = linkDetectionSettings?.exitRegionEnabled ?? true;
    const entryIpMethods = entryRegionMethods.filter(
      (method) => method !== "NODE_NAME",
    );
    const exitIpMethods = exitRegionMethods;
    const signature = JSON.stringify([
      entryRegionMethods,
      entryRegionConcurrency,
      exitRegionMethods,
      exitRegionConcurrency,
      entryIpMethods.includes("LOCAL_GEOIP") ? entryGeoIpDatabasePath : "",
      exitIpMethods.includes("LOCAL_GEOIP") ? exitGeoIpDatabasePath : "",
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
    if (!entryIpMethods.length && !exitIpMethods.length) return;

    const nodes = getOutputEntries();
    const names = changedEntryId ? null : new Map(nodes.map(node => [node.id, node.originalName]));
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
      const methods = kind === "entry" ? entryRegionMethods : exitRegionMethods;
      const ipMethods = kind === "entry" ? entryIpMethods : exitIpMethods;
      if (ipMethods.length === 0) continue;
      if (kind === "entry") {
        const nodeNameCode = methods.includes("NODE_NAME")
          ? countryCodeFromNodeName(
              (names ? names.get(entryId) : nodes.find(entry => entry.id === entryId)?.originalName) ?? "",
            )
          : null;
        if (nodeNameCode && nodeNameTakesPriority(methods)) continue;
      }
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
    const methods = kind === "entry" ? settings.entryMethods : settings.exitMethods;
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

    const addresses = detectionIps(result.result, kind);
    const originalName = getOutputEntries().find(entry => entry.id === id)?.originalName ?? "";
    const nodeNameCode = kind === "entry" && methods.includes("NODE_NAME")
      ? countryCodeFromNodeName(originalName)
      : null;
    if (!addresses.length) {
      if (nodeNameCode) {
        return {
          state: "detected",
          codes: [nodeNameCode],
          names: [countryNameForCode(nodeNameCode)],
        };
      }
      return empty("unrecognized");
    }
    const ipMethods = methods.filter(method => method !== "NODE_NAME");
    const nodeNamePriority = methods.indexOf("NODE_NAME");
    const ipRegions = addresses.map(address => ({ address, ...readIpLookup(kind, address) }));
    const knownIpRegions = ipRegions.filter(region =>
      region.code && region.code !== UNKNOWN_REGION_CODE && region.method && methods.includes(region.method),
    );
    const firstIpPriority = knownIpRegions.reduce<number | null>((priority, region) => {
      const current = methods.indexOf(region.method!);
      return priority === null ? current : Math.min(priority, current);
    }, null);
    const pending = ipRegions.some(region => region.pending ||
      (ipMethods.length > 0 && region.state === "not-tested"));
    const chooseNodeName = Boolean(nodeNameCode) && (
      nodeNameTakesPriority(methods) ||
      (!pending && (firstIpPriority === null || nodeNamePriority < firstIpPriority))
    );
    if (chooseNodeName) {
      return {
        state: "detected",
        codes: [nodeNameCode!],
        names: [countryNameForCode(nodeNameCode!)],
      };
    }

    const codes = [...new Set(knownIpRegions.map(region => region.code!))];
    const names = [...new Set(codes.map(countryNameForCode))];
    if (pending) return { state: "pending", names, codes };
    if (codes.length) return { state: "detected", names, codes };
    if (ipRegions.some(region => region.state === "failed")) return empty("failed");
    if (ipMethods.length === 0) return empty(nodeNameCode ? "detected" : "unrecognized");
    if (nodeNameCode) {
      return {
        state: "detected",
        codes: [nodeNameCode],
        names: [countryNameForCode(nodeNameCode)],
      };
    }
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
    getMethods: (kind: "entry" | "exit") => [...(kind === "entry" ? getSettings().entryMethods : getSettings().exitMethods)],
    getIpLookup: readIpLookup,
    getNodeRegionSummary,
  };
}
