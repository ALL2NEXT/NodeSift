import { getElement } from "../../../shared/ui/element.ts";

export function getNodeElements() {
  return {
    cleanProtocolsOptions: getElement<HTMLFieldSetElement>("clean-protocol-options"),
    cleanProtocolsInvert: getElement<HTMLButtonElement>("clean-protocols-invert"),
    cleanProtocolsSummary: getElement<HTMLOutputElement>("clean-protocols-summary"),
    cleanRegionsSummary: getElement<HTMLOutputElement>("clean-regions-summary"),
    cleanRegionsOptions: getElement<HTMLFieldSetElement>("clean-region-options"),
    cleanRegionsInvert: getElement<HTMLButtonElement>("clean-regions-invert"),
    cleanRegionsSearch: getElement<HTMLInputElement>("clean-region-search"),
    cleanMenu: getElement("clean-menu"),
    cleanMenuItems: getElement("clean-menu-items"),
    cleanBatchOptions: getElement<HTMLFieldSetElement>("clean-batch-options"),
    cleanBatchSummary: getElement<HTMLOutputElement>("clean-batch-summary"),
    cleanConfigured: getElement<HTMLButtonElement>("clean-configured"),
    cleanNodesButton: getElement<HTMLButtonElement>("clean-nodes-button"),
    cleanTcpingThreshold: getElement("clean-tcping-threshold"),
    cleanLossThreshold: getElement("clean-loss-threshold"),
    cleanUrl204Threshold: getElement("clean-url204-threshold"),
    cleanBandwidthThreshold: getElement(
      "clean-bandwidth-threshold",
    ),
  };
}

export type NodeElements = ReturnType<typeof getNodeElements>;
