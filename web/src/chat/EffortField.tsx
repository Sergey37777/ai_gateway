import { useId } from "react";
import type { ReasoningEffort, UiModel } from "../api/types";
import { effortFor, effortsOf } from "./effort";

interface Props {
  /** Модель, которая будет отвечать: от неё зависят уровни. */
  model: UiModel | undefined;
  /** `null` — по умолчанию. */
  value: ReasoningEffort | null;
  onChange: (value: ReasoningEffort | null) => void;
  disabled?: boolean;
  className?: string;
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
  if (efforts.length === 0) return null;
  const byDefault = model?.default_effort;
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
          {byDefault === undefined ? "по умолчанию" : `по умолчанию (${byDefault})`}
        </option>
        {efforts.map((effort) => (
          <option key={effort} value={effort}>
            {effort === "none" ? "выключить (none)" : effort}
          </option>
        ))}
      </select>
    </div>
  );
}
