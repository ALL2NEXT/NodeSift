import type { NodeTestResultState } from "../../testing/api.ts";
import type { ExitRenameSettings } from "./model.ts";
import { successfulTestResult } from "./test-result.ts";

export function buildExitTags(
  id: string,
  settings: ExitRenameSettings,
  getResult: (id: string, kind: "exit") => NodeTestResultState | undefined,
): string[] {
  const tags: string[] = [];

  const link = successfulTestResult(getResult(id, "exit"));
  if (settings.type && link?.cdnTypeDetected === true) {
    if (link.cdnProvider === "Cloudflare") tags.push("CF");
  }
  return tags;
}
