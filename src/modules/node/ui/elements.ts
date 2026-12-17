import { getElement } from "../../../shared/ui/element.ts";

export function getNodeElements() {
  return {
    cleanListMode: getElement("clean-list-mode"),
    cleanProtocolsEnabled: getElement<HTMLInputElement>("clean-protocols-enabled"),
    cleanProtocolsOptions: getElement<HTMLFieldSetElement>("clean-protocol-options"),
    cleanRegionsEnabled: getElement<HTMLInputElement>("clean-regions-enabled"),
    cleanProtocolsSummary: getElement<HTMLOutputElement>("clean-protocols-summary"),
    cleanRegionsSummary: getElement<HTMLOutputElement>("clean-regions-summary"),
    cleanRegionsOptions: getElement<HTMLFieldSetElement>("clean-region-options"),
    cleanRegionsSearch: getElement<HTMLInputElement>("clean-region-search"),
    cleanMenu: getElement("clean-menu"),
    cleanMenuItems: getElement("clean-menu-items"),
    cleanConfigured: getElement<HTMLButtonElement>("clean-configured"),
    cleanNodesButton: getElement<HTMLButtonElement>("clean-nodes-button"),
    cleanFailedTcpingEnabled: getElement<HTMLInputElement>("clean-failed-tcping-enabled"),
    cleanFailedLossEnabled: getElement<HTMLInputElement>("clean-failed-loss-enabled"),
    cleanFailedUrl204Enabled: getElement<HTMLInputElement>("clean-failed-url204-enabled"),
    cleanFailedBandwidthEnabled: getElement<HTMLInputElement>("clean-failed-bandwidth-enabled"),
    cleanDuplicatesEnabled: getElement<HTMLInputElement>("clean-duplicates-enabled"),
    cleanTcpingThreshold: getElement("clean-tcping-threshold"),
    cleanLossThreshold: getElement("clean-loss-threshold"),
    cleanUrl204Threshold: getElement("clean-url204-threshold"),
    cleanBandwidthThreshold: getElement(
      "clean-bandwidth-threshold",
    ),
    cleanTcpingSummary: getElement<HTMLOutputElement>("clean-tcping-summary"),
    cleanLossSummary: getElement<HTMLOutputElement>("clean-loss-summary"),
    cleanUrl204Summary: getElement<HTMLOutputElement>("clean-url204-summary"),
    cleanBandwidthSummary: getElement<HTMLOutputElement>("clean-bandwidth-summary"),
  };
}

export type NodeElements = ReturnType<typeof getNodeElements>;
