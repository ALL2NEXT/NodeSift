import type { RenameNode, RouteRenameSettings } from "./model.ts";

export function buildRouteTags(
  node: RenameNode,
  settings: RouteRenameSettings,
  sequence: number,
): string[] {
  const tags: string[] = [];
  if (settings.protocol) tags.push(node.protocol.toUpperCase());

  if (settings.number && Number.isInteger(sequence) && sequence > 0) tags.push(`#${sequence}`);
  return tags;
}
