import { getElement } from "./element.ts";

export function bindSettingSwitch(
  input: HTMLInputElement,
  initial: boolean,
  onChange: (checked: boolean) => void,
): void {
  const target = input.getAttribute("aria-controls");
  const fieldset = target ? getElement<HTMLFieldSetElement>(target) : null;
  const syncDependent = () => {
    if (fieldset) {
      fieldset.disabled = !input.checked;
      if (fieldset.hasAttribute("data-settings-collapse")) fieldset.hidden = !input.checked;
    }
  };
  input.checked = initial;
  syncDependent();
  input.addEventListener("change", () => {
    syncDependent();
    onChange(input.checked);
  });
}

export function bindSettingText(input: HTMLInputElement, onChange: () => void): void {
  input.addEventListener("change", onChange);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) input.blur();
  });
}

export function createSettingCheckbox(title: string, checked: boolean, note?: string) {
  const label = document.createElement("label");
  label.className = "settings-option";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "settings-checkbox";
  input.checked = checked;
  const text = document.createElement("span");
  text.textContent = title;
  if (note) {
    const copy = document.createElement("span");
    copy.className = "settings-option-copy";
    const meta = document.createElement("span");
    meta.className = "settings-option-note";
    meta.textContent = note;
    copy.append(text, meta);
    label.append(input, copy);
  } else {
    label.append(input, text);
  }
  return { label, input };
}

export function bindSettingsSelectAll(
  master: HTMLInputElement,
  options: readonly HTMLInputElement[],
  onChange: () => void,
): void {
  const sync = () => {
    const selected = options.filter((option) => option.checked).length;
    master.checked = options.length > 0 && selected === options.length;
    master.indeterminate = selected > 0 && selected < options.length;
  };
  master.disabled = options.length === 0;
  master.addEventListener("change", () => {
    for (const option of options) option.checked = master.checked;
    sync();
    onChange();
  });
  for (const option of options) {
    option.addEventListener("change", () => {
      sync();
      onChange();
    });
  }
  sync();
}

export interface SegmentOption<Value extends string> {
  value: Value;
  title: string;
  description?: string;
}

export function mountSegmentedSetting<Value extends string>(
  row: HTMLElement,
  options: readonly SegmentOption<Value>[],
  initial: Value,
  onChange: (value: Value) => void,
): void {
  const title = row.querySelector("label");
  if (!title) throw new Error(`缺少设置标签 #${row.id}`);
  const caption = document.createElement("span");
  caption.id = `${row.id}-label`;
  caption.textContent = title.textContent;
  title.replaceWith(caption);
  row.append(createSegmentedControl(row.id, options, initial, onChange, { labelledBy: caption.id }));
}

export function createSegmentedControl<Value extends string>(
  name: string,
  options: readonly SegmentOption<Value>[],
  initial: Value,
  onChange: (value: Value) => void,
  label: { labelledBy: string } | { name: string },
): HTMLElement {
  const group = document.createElement("div");
  group.className = "settings-segments";
  group.setAttribute("role", "radiogroup");
  if ("labelledBy" in label) group.setAttribute("aria-labelledby", label.labelledBy);
  else group.setAttribute("aria-label", label.name);
  for (const { value, title, description } of options) {
    const label = document.createElement("label");
    if (description) label.title = description;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.checked = value === initial;
    input.addEventListener("change", () => {
      if (input.checked) onChange(value);
    });
    const caption = document.createElement("span");
    caption.textContent = title;
    label.append(input, caption);
    group.append(label);
  }
  return group;
}
