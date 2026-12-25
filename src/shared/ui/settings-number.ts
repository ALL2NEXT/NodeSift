import { normalizeIntegerSetting, type IntegerSetting } from "../model/numeric-setting.ts";

interface NumberPresentation {
  unit: string;
  scale?: number;
  step?: number;
  /** 读屏按钮使用的名称；缺省取可见标签文本。 */
  name?: string;
}

export const secondsFromMilliseconds = { unit: "秒", scale: 1_000, step: 1 };

export function mountNumberSetting(
  row: HTMLElement,
  rule: IntegerSetting,
  initial: number,
  presentation: NumberPresentation,
  onChange: (value: number) => void,
) {
  const label = row.querySelector("label");
  if (!label) throw new Error(`缺少设置标签 #${row.id}`);
  label.id = `${row.id}-label`;
  const settingName = presentation.name ?? ((label.textContent ?? "").trim() || row.id);

  const control = document.createElement("div");
  control.className = "settings-number-control";
  const amount = document.createElement("span");
  amount.className = "settings-amount";
  const stepper = document.createElement("span");
  stepper.className = "settings-number-stepper";
  const decrease = document.createElement("button");
  const increase = document.createElement("button");
  for (const [button, direction, symbol, verb] of [
    [decrease, "decrease", "−", "减少"],
    [increase, "increase", "+", "增加"],
  ] as const) {
    button.type = "button";
    button.className = "settings-step-button";
    button.dataset.stepDirection = direction;
    button.textContent = symbol;
    button.setAttribute("aria-label", `${verb} ${settingName}`);
  }
  const numeric = document.createElement("input");
  const unit = document.createElement("span");
  numeric.id = `${row.id}-number`;
  numeric.type = "number";
  numeric.className = "settings-control settings-number";
  numeric.setAttribute("aria-labelledby", `${label.id} ${row.id}-unit`);
  label.htmlFor = numeric.id;
  unit.id = `${row.id}-unit`;
  stepper.append(decrease, numeric, increase);
  amount.append(stepper, unit);
  control.append(amount);
  row.append(control);

  const scale = presentation.scale ?? 1;
  const step = presentation.step ?? 1;
  let committed = normalizeIntegerSetting(initial, rule);
  let controlDisabled = false;

  function showValue(value: number) {
    numeric.value = String(value / scale);
  }

  function syncButtons() {
    decrease.disabled = controlDisabled || committed <= rule.min;
    increase.disabled = controlDisabled || (rule.max !== undefined && committed >= rule.max);
  }

  function commit(value: number) {
    const previous = committed;
    committed = normalizeIntegerSetting(value, { ...rule, defaultValue: committed });
    showValue(committed);
    syncButtons();
    if (committed === previous) return;
    onChange(committed);
  }

  function stepBy(direction: -1 | 1) {
    const displayed = Number.isFinite(numeric.valueAsNumber) ? numeric.valueAsNumber : committed / scale;
    commit((displayed + direction * step) * scale);
  }

  numeric.addEventListener("change", () => commit(numeric.valueAsNumber * scale));
  numeric.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) commit(numeric.valueAsNumber * scale);
  });
  decrease.addEventListener("click", () => stepBy(-1));
  increase.addEventListener("click", () => stepBy(1));

  unit.textContent = presentation.unit;
  numeric.min = String(rule.min / scale);
  if (rule.max !== undefined) numeric.max = String(rule.max / scale);
  numeric.step = String(step);
  numeric.inputMode = scale === 1 ? "numeric" : "decimal";
  showValue(committed);
  syncButtons();

  return {
    setDisabled(disabled: boolean) {
      controlDisabled = disabled;
      numeric.disabled = disabled;
      syncButtons();
    },
  };
}
