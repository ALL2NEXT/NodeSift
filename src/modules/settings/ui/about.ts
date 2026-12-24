import { getElement } from "../../../shared/ui/element.ts";

declare const __APP_VERSION__: string;

export function mountAbout() {
  getElement<HTMLElement>("about-app-version").textContent = __APP_VERSION__;
}
