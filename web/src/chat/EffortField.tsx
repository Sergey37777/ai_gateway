import { useId } from "react";
import type { ReasoningEffort, UiModel } from "../api/types";
import { effortFor, effortsOf, isSwitch, levelsOf } from "./effort";

interface Props {
  /** Модель, которая будет отвечать: от неё зависят уровни. */
  model: UiModel | undefined;
  /** `null` — по умолчанию. */
  value: ReasoningEffort | null;
  onChange: (value: ReasoningEffort | null) => void;
  disabled?: boolean;
  className?: string;
}

function defaultText(effort: ReasoningEffort | undefined, onOff: boolean): string | null {
  if (effort === undefined) return null;
  if (effort === "none") return "выключены";
  return onOff ? "включены" : effort;
}

function optionText(effort: ReasoningEffort, onOff: boolean): string {
  if (effort === "none") return onOff ? "выключить" : "выключить (none)";
  return onOff ? "включить" : effort;
}

/** Выбор уровня рассуждений; у модели, где выбирать нечего, его нет. */
export function EffortField({
  model,
  value,
  onChange,
  disabled = false,
  className = "effort-field",
}: Props) {
  const id = useId();
  const efforts = effortsOf(model);
  if (levelsOf(model).length === 0) return null;
  const onOff = isSwitch(model);
  const byDefault = defaultText(model?.default_effort, onOff);
  return (
    <div className={className}>
      <label htmlFor={id}>Рассуждения</label>
      <select
        id={id}
        // показано то, что уйдёт: выбранное для другой модели этой может не подходить
        value={effortFor(model, value) ?? ""}
        disabled={disabled}
        onChange={(event) => {
          onChange(efforts.find((effort) => effort === event.target.value) ?? null);
        }}
      >
        <option value="">
          {byDefault === null ? "по умолчанию" : `по умолчанию (${byDefault})`}
        </option>
        {efforts.map((effort) => (
          <option key={effort} value={effort}>
            {optionText(effort, onOff)}
          </option>
        ))}
      </select>
    </div>
  );
}
