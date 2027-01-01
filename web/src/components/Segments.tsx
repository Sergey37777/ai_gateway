import { useId } from "react";

interface Props<T extends string> {
  /** Что выбирают — для программ чтения с экрана. */
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}

/** Выбор одного из нескольких в одну строку; внутри — родные радиокнопки. */
export function Segments<T extends string>({ label, options, value, onChange }: Props<T>) {
  const name = useId();
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.id} className="choice-option">
          <input
            type="radio"
            name={name}
            checked={option.id === value}
            onChange={() => {
              onChange(option.id);
            }}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}
