import { getElement } from "../../../shared/ui/element.ts";

export function getConversionElements() {
  return {
    cancelButton: getElement<HTMLButtonElement>("cancel-conversion-button"),
    cancelLabel: getElement<HTMLButtonElement>("cancel-conversion-button")
      .querySelector<HTMLSpanElement>(".button-label")!,
  };
}

export type ConversionElements = ReturnType<typeof getConversionElements>;
