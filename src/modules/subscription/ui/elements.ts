
import { getElement } from "../../../shared/ui/element.ts";

export function getSubscriptionElements() {
  return {
    remoteFetchOptions: getElement<HTMLFieldSetElement>("remote-fetch-options"),
    userAgentSelect: getElement<HTMLSelectElement>("user-agent-select"),
    customUserAgent: getElement<HTMLInputElement>("custom-user-agent"),
    customUserAgentRow: getElement("custom-user-agent-row"),
    fetchConcurrency: getElement("fetch-concurrency"),
    maxRedirects: getElement("max-redirects"),
    remoteTimeoutSeconds: getElement("remote-timeout-seconds"),
    skipCertificateVerification: getElement<HTMLInputElement>("skip-certificate-verification"),
  };
}

export type SubscriptionElements = ReturnType<typeof getSubscriptionElements>;
