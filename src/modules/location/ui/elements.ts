
import { getElement } from "../../../shared/ui/element.ts";

function getRegionElements(side: "entry" | "exit") {
  return {
    methods: getElement<HTMLElement>(`${side}-region-method`),
    concurrency: getElement(`${side}-region-concurrency`),
    summary: getElement<HTMLOutputElement>(`${side}-region-summary`),
    databaseOptions: getElement<HTMLFieldSetElement>(`${side}-geoip-database-options`),
    databaseName: getElement(`${side}-geoip-database-name`),
    chooseDatabase: getElement<HTMLButtonElement>(`choose-${side}-geoip-database`),
    clearDatabase: getElement<HTMLButtonElement>(`clear-${side}-geoip-database`),
  };
}

export function getLocationElements() {
  return { entry: getRegionElements("entry"), exit: getRegionElements("exit") };
}

export type LocationElements = ReturnType<typeof getLocationElements>;
