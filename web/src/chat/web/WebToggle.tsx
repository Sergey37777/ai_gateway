interface Props {
  checked: boolean;
  /** Модель облачная: найденное уйдёт её провайдеру. */
  cloud: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

/** «Искать в интернете» под полем ввода (этап 19). */
export function WebToggle({ checked, cloud, disabled, onChange }: Props) {
  return (
    <div className="web-toggle">
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        Искать в интернете
      </label>
      {checked && (
        <span className="muted">
          Запрос уйдёт в поисковые системы
          {cloud && ", а найденное и ваш вопрос — провайдеру модели"}
        </span>
      )}
    </div>
  );
}
