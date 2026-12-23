import type { NodeTestResultState } from "../../testing/api.ts";
import type { EntryRenameSettings } from "./model.ts";
import { successfulTestResult } from "./test-result.ts";

export function buildEntryTags(
  id: string,
  settings: EntryRenameSettings,
  getResult: (id: string, kind: "entry") => NodeTestResultState | undefined,
): string[] {
  const tags: string[] = [];

  const link = successfulTestResult(getResult(id, "entry"));
  if (settings.type && link?.cdnTypeDetected === true) {
    if (link.cdnProvider === "Cloudflare") tags.push("CF");
  }
  return tags;
}
