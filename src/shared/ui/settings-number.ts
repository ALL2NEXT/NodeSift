import { normalizeIntegerSetting, type IntegerSetting } from "../model/numeric-setting.ts";

interface NumberPresentation {
  unit: string;
  scale?: number;
  inputStep?: number;
}

export const secondsFromMilliseconds = { unit: "秒", scale: 1_000, inputStep: 1 };

export function mountNumberSetting(
  row: HTMLElement,
  rule: IntegerSetting,
  initial: number,
  presentation: NumberPresentation,
  onChange: (value: number) => void,
  describeEstimate?: (value: number) => string,
) {
  const label = row.querySelector("label");
  if (!label) throw new Error(`缺少设置标签 #${row.id}`);
  label.id = `${row.id}-label`;

  const control = document.createElement("div");
  control.className = "settings-number-control";
  const amount = document.createElement("span");
  amount.className = "settings-amount";
  const numeric = document.createElement("input");
  const unit = document.createElement("span");
  numeric.id = `${row.id}-number`;
  numeric.type = "number";
  numeric.className = "settings-control settings-number";
  numeric.setAttribute("aria-labelledby", `${label.id} ${row.id}-unit`);
  label.htmlFor = numeric.id;
  unit.id = `${row.id}-unit`;
  amount.append(numeric, unit);
  control.append(amount);
  row.append(control);
  const estimate = describeEstimate ? document.createElement("p") : null;
  if (estimate) {
    estimate.id = `${row.id}-estimate`;
    estimate.className = "settings-concurrency-estimate";
    row.classList.add("settings-row-with-estimate");
    row.append(estimate);
    numeric.setAttribute("aria-describedby", estimate.id);
  }

  const scale = presentation.scale ?? 1;
  const inputStep = presentation.inputStep ?? 1;
  let committed = normalizeIntegerSetting(initial, rule);
  let previewValue = committed;

  function refreshEstimate() {
    if (!estimate || !describeEstimate) return;
    const text = describeEstimate(previewValue);
    if (estimate.textContent !== text) estimate.textContent = text;
  }

  function showValue(value: number, fromNumber = false) {
    if (!fromNumber) numeric.value = String(value / scale);
    previewValue = value;
    refreshEstimate();
  }

  function commit(value: number) {
    const next = normalizeIntegerSetting(value, { ...rule, defaultValue: committed });
    showValue(next);
    if (next === committed) return;
    committed = next;
    onChange(next);
  }

  numeric.addEventListener("input", () => {
    const value = numeric.valueAsNumber * scale;
    if (!Number.isFinite(value)) return;
    const normalized = normalizeIntegerSetting(value, rule);
    showValue(normalized, true);
  });
  numeric.addEventListener("change", () => commit(numeric.valueAsNumber * scale));
  numeric.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) commit(numeric.valueAsNumber * scale);
  });

  unit.textContent = presentation.unit;
  numeric.min = String(rule.min / scale);
  if (rule.max !== undefined) numeric.max = String(rule.max / scale);
  numeric.step = String(inputStep / scale);
  numeric.inputMode = scale === 1 ? "numeric" : "decimal";
  showValue(committed);

  return {
    refreshEstimate,
    setDisabled(disabled: boolean) {
      numeric.disabled = disabled;
    },
  };
}
