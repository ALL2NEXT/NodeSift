import { loadSettingsCategory, saveSettingsCategory } from "./data/preferences.ts";
import { mountAbout } from "./ui/about.ts";
import { createSettingsEditor } from "./ui/editor.ts";
import { getSettingsElements } from "./ui/elements.ts";
import { createSettingsNavigation } from "./ui/navigation.ts";

export function mountSettings(prepareSettings: () => void) {
  mountAbout();
  const dom = getSettingsElements();
  const editor = createSettingsEditor(dom);
  const navigation = createSettingsNavigation(
    dom,
    loadSettingsCategory(),
    saveSettingsCategory,
    editor.openForTarget,
    () => editor.close(),
  );
  dom.openButton.addEventListener("click", () => {
    prepareSettings();
    navigation.restoreCategory();
    dom.dialog.showModal();
    dom.search.focus();
  });
  dom.closeButton.addEventListener("click", () => {
    editor.close(false);
    dom.dialog.close();
  });
  dom.dialog.addEventListener("click", (event) => {
    if (event.target === dom.dialog) dom.dialog.close();
  });
}
