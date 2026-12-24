import { detectionIps, type NodeTestController } from "../../testing/api.ts";
import type { RegionSummary, RegionView } from "../../location/api.ts";
import type { RenameNode, RenameSettings } from "./model.ts";
import { buildEntryTags } from "./entry.ts";
import { buildExitTags } from "./exit.ts";
import { buildRouteTags } from "./route.ts";
import { successfulTestResult } from "./test-result.ts";

const RENAMED_REGION_NAMES: Readonly<Record<string, string>> = {
  CN: "大陆",
  HK: "香港",
  TW: "台湾",
  MO: "澳门",
};

const RENAMED_REGION_ALIASES: Readonly<Record<string, string>> = {
  中国: "大陆",
  中國: "大陆",
  中国大陆: "大陆",
  中國大陸: "大陆",
  中国香港: "香港",
  中國香港: "香港",
  中国台湾: "台湾",
  中國台灣: "台湾",
  中國臺灣: "台湾",
  中国澳门: "澳门",
  中國澳門: "澳门",
};

export function buildRenameName(
  node: RenameNode,
  settings: RenameSettings,
  testing: Pick<NodeTestController, "getResult">,
  regions: Pick<RegionView, "getNodeRegionSummary">,
  sequence: number,
): string {
  const simplify = settings.simplifyDirectNodes && hasMatchingIps(node.id, testing.getResult);
  const exitSegment = buildSideSegment(
    regions.getNodeRegionSummary(node.id, "exit"),
    "未知出口",
    buildExitTags(node.id, settings.exit, testing.getResult),
  );
  let link = exitSegment;
  if (!simplify) {
    const entrySegment = buildSideSegment(
      regions.getNodeRegionSummary(node.id, "entry"),
      "未知入口",
      buildEntryTags(node.id, settings.entry, testing.getResult),
    );
    link = `${entrySegment} → ${exitSegment}`;
  }
  const routeSegment = cleanSegment(buildRouteTags(node, settings.route, sequence));
  return routeSegment ? `${link} | ${routeSegment}` : link;
}

function hasMatchingIps(id: string, getResult: NodeTestController["getResult"]): boolean {
  const exitIps = detectionIps(successfulTestResult(getResult(id, "exit")), "exit");
  if (!exitIps.length) return false;
  const entryIps = new Set(detectionIps(successfulTestResult(getResult(id, "entry")), "entry"));
  return exitIps.some(exitIp => entryIps.has(exitIp));
}

function buildSideSegment(region: RegionSummary, fallback: string, tags: readonly string[]): string {
  const regionName = region.state === "detected"
    ? cleanSegment(region.names.map((name, index) => {
        const code = region.codes[index]?.trim().toUpperCase();
        return (code && RENAMED_REGION_NAMES[code]) || RENAMED_REGION_ALIASES[name] || name;
      }))
    : "";
  const label = regionName || fallback;
  const tagText = cleanSegment(tags);
  return tagText ? `${label} ${tagText}` : label;
}

function cleanSegment(tags: readonly string[]): string {
  const seen = new Set<string>();
  return tags.map(tag => tag
    .replace(/\s+/g, " ")
    .trim())
    .filter(tag => {
      if (!tag || seen.has(tag)) return false;
      seen.add(tag);
      return true;
    })
    .join(" ");
}
