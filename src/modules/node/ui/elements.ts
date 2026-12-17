import { getElement } from "../../../shared/ui/element.ts";

export function getNodeElements() {
  return {
    cleanListMode: getElement("clean-list-mode"),
    cleanProtocolsOptions: getElement<HTMLFieldSetElement>("clean-protocol-options"),
    cleanProtocolsSummary: getElement<HTMLOutputElement>("clean-protocols-summary"),
    cleanRegionsSummary: getElement<HTMLOutputElement>("clean-regions-summary"),
    cleanRegionsOptions: getElement<HTMLFieldSetElement>("clean-region-options"),
    cleanRegionsSearch: getElement<HTMLInputElement>("clean-region-search"),
    cleanMenu: getElement("clean-menu"),
    cleanMenuItems: getElement("clean-menu-items"),
    cleanBatchOptions: getElement<HTMLFieldSetElement>("clean-batch-options"),
    cleanConfigured: getElement<HTMLButtonElement>("clean-configured"),
    cleanNodesButton: getElement<HTMLButtonElement>("clean-nodes-button"),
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
