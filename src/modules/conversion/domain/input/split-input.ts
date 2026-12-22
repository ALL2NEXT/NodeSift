import { MAX_BATCH_INPUT_BYTES } from "../../../../shared/model/limits.ts";
import { DEFAULT_PREPROCESS_LIMITS } from "./preprocessor.ts";
import { subscriptionUrls } from "../xform.ts";
import { extractUris, isJsonContent, isYamlContent, subscriptionFragmentsLimited } from "./text.ts";

export interface DetectedImportInput {
  urls: string[];
  local: string[];
  truncated: boolean;
  fragmentsTruncated: boolean;
  uriLimitReached: boolean;
  decodedTooLarge: number;
  depthLimited: boolean;
  inputTooLarge: boolean;
}

function normalizeRemoteUrl(value: string) {
  if (value.length > 8192 || /[\r\n]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

export function detectSubscriptionInput(value: string): DetectedImportInput {
  const urls = new Set<string>(), local: string[] = [];
  const candidates: string[] = [];
  let remainingUris = DEFAULT_PREPROCESS_LIMITS.maxNodes;
  let uriLimitReached = false;
  const inputTooLarge = new TextEncoder().encode(value).byteLength > MAX_BATCH_INPUT_BYTES;
  if (inputTooLarge) {
    return {
      urls: [] as string[], local, truncated: true, fragmentsTruncated: false, uriLimitReached: false,
      decodedTooLarge: 0, depthLimited: false, inputTooLarge,
    };
  }
  const expanded = subscriptionFragmentsLimited(value, {
    maxDepth: DEFAULT_PREPROCESS_LIMITS.maxRecursionDepth,
    maxFragments: DEFAULT_PREPROCESS_LIMITS.maxFragments,
    maxDecodedBytes: DEFAULT_PREPROCESS_LIMITS.maxDecodedBytes,
  });
  for (const fragment of expanded.fragments) {
    if (isJsonContent(fragment) || isYamlContent(fragment)) { local.push(fragment); continue; }
    if (remainingUris <= 0) {
      uriLimitReached = extractUris(fragment, 1).length > 0;
      break;
    }
    const found = extractUris(fragment, remainingUris + 1);
    if (found.length > remainingUris) uriLimitReached = true;
    for (const uri of found.slice(0, remainingUris)) {
      if (/^https?:\/\//i.test(uri)) {
        const url = normalizeRemoteUrl(uri);
        if (url) candidates.push(url);
      } else local.push(uri);
    }
    remainingUris -= Math.min(found.length, remainingUris);
  }
  for (const url of subscriptionUrls(candidates.join("\n"), DEFAULT_PREPROCESS_LIMITS.maxNodes)) urls.add(url);
  return {
    urls: [...urls],
    local,
    truncated: expanded.truncated || uriLimitReached,
    fragmentsTruncated: expanded.truncated,
    uriLimitReached,
    decodedTooLarge: expanded.decodedTooLarge,
    depthLimited: expanded.depthLimited,
    inputTooLarge,
  };
}
