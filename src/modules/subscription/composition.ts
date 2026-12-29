import { invokeNative } from "../../core/ipc/transport.ts";
import { createSubscriptionFetcher, type ProbeSubscriptionContent } from "./application/fetcher.ts";
import { loadSubscriptionSettings, saveSubscriptionSettings } from "./data/settings.ts";
import { getSubscriptionElements } from "./ui/elements.ts";
import { mountSubscriptionPreferences } from "./ui/preferences.ts";

export function mountSubscription({
  shouldRetryContent, appendLog,
}: {
  shouldRetryContent: ProbeSubscriptionContent;
  appendLog: (message: string) => void;
}) {
  return {
    fetcher: createSubscriptionFetcher({
      request: args => invokeNative("fetch_subscription", args),
      cancel: requestId => invokeNative("cancel_subscription", { requestId }),
      shouldRetryContent, appendLog,
    }),
    preferences: mountSubscriptionPreferences(
      getSubscriptionElements(),
      loadSubscriptionSettings(),
      saveSubscriptionSettings,
    ),
  };
}
