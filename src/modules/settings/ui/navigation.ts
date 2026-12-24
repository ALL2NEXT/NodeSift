import type { SettingsElements } from "./elements.ts";
import { findSettings, visibleSearchTarget } from "./search.ts";

export function createSettingsNavigation(
  dom: SettingsElements,
  storedCategory: string | null,
  rememberCategory: (category: string) => void,
  openEditorForTarget: (target: HTMLElement) => void,
  closeEditor: () => void,
) {
  const firstCategory = dom.categories[0].dataset.settingsCategory!;
  let category = dom.categories.some((button) => button.dataset.settingsCategory === storedCategory)
    ? storedCategory!
    : firstCategory;
  let highlight: HTMLElement | null = null;

  function clearHighlight() {
    highlight?.classList.remove("settings-search-target");
    highlight = null;
  }

  function showCategory(next: string, remember = true) {
    const pane = dom.panes.find((element) => element.dataset.settingsPane === next);
    if (!pane) return;
    if (remember && next !== category) rememberCategory(next);
    category = next;
    clearHighlight();
    dom.search.value = "";
    dom.searchResults.hidden = true;
    for (const candidate of dom.panes) candidate.hidden = candidate !== pane;
    for (const button of dom.categories) {
      if (button.dataset.settingsCategory === category) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    dom.content.scrollTop = 0;
  }

  function showTab(tab: HTMLButtonElement) {
    const panelId = tab.getAttribute("aria-controls");
    if (!panelId) return;
    clearHighlight();
    for (const option of dom.tabs) {
      const selected = option === tab;
      option.setAttribute("aria-selected", String(selected));
      option.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(option.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !selected;
    }
    dom.content.scrollTop = 0;
  }

  function locate(target: HTMLElement) {
    const panel = target.closest<HTMLElement>('[role="tabpanel"]');
    const tab = dom.tabs.find((button) => button.getAttribute("aria-controls") === panel?.id);
    if (tab) showTab(tab);

    openEditorForTarget(target);

    highlight = visibleSearchTarget(target, dom.dialog);
    const targetToHighlight = highlight;
    const closeInertEditor = dom.editorDialog.open && !dom.editorDialog.contains(targetToHighlight);
    targetToHighlight.classList.add("settings-search-target");
    targetToHighlight.scrollIntoView({ block: "nearest" });
    const focusHighlight = () => {
      const control = targetToHighlight instanceof HTMLLabelElement && !targetToHighlight.control?.matches(":disabled")
        ? targetToHighlight.control
        : targetToHighlight.querySelector<HTMLElement>("input:not([type=radio]):enabled, select:enabled, button:enabled, input[type=radio]:checked:enabled");
      if (control) control.focus({ preventScroll: true });
      else {
        targetToHighlight.tabIndex = -1;
        targetToHighlight.focus({ preventScroll: true });
      }
    };
    if (closeInertEditor) {
      // A native modal makes its opener inert, so restore focus after closing it.
      dom.editorDialog.addEventListener("close", focusHighlight, { once: true });
      closeEditor();
    } else focusHighlight();
  }

  function showSearchResults() {
    const query = dom.search.value.trim();
    if (!query) {
      showCategory(category, false);
      return;
    }

    clearHighlight();
    const entries = findSettings(dom.panes, query);
    for (const pane of dom.panes) pane.hidden = true;
    dom.searchStatus.textContent = entries.length ? `找到 ${entries.length} 项` : "没有匹配的设置项。";
    dom.searchList.replaceChildren(...entries.map(({ title, path, target, category }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const label = document.createElement("span");
      label.textContent = title;
      const location = document.createElement("small");
      location.textContent = path;
      button.append(label, location);
      button.addEventListener("click", () => {
        showCategory(category);
        locate(target);
      });
      item.append(button);
      return item;
    }));
    dom.searchResults.hidden = false;
    dom.content.scrollTop = 0;
  }

  for (const button of dom.categories) {
    button.addEventListener("click", () => showCategory(button.dataset.settingsCategory ?? firstCategory));
  }
  for (const [index, tab] of dom.tabs.entries()) {
    tab.addEventListener("click", () => showTab(tab));
    tab.addEventListener("keydown", (event) => {
      const last = dom.tabs.length - 1;
      let next;
      switch (event.key) {
        case "ArrowLeft": next = index === 0 ? last : index - 1; break;
        case "ArrowRight": next = index === last ? 0 : index + 1; break;
        case "Home": next = 0; break;
        case "End": next = last; break;
        default: return;
      }
      event.preventDefault();
      showTab(dom.tabs[next]);
      dom.tabs[next].focus();
    });
  }
  dom.search.addEventListener("input", showSearchResults);
  dom.search.addEventListener("keydown", (event) => {
    if (event.isComposing || !dom.search.value.trim()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      showCategory(category, false);
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      dom.searchList.querySelector("button")?.focus();
    }
  });
  dom.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!dom.searchResults.hidden) dom.searchList.querySelector("button")?.click();
  });

  return { restoreCategory: () => showCategory(category, false) };
}
