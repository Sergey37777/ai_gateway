import { Icon } from "../../components/Icon";

interface Props {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

/** «Интернет» рядом с полем ввода (этап 19). */
export function WebToggle({ checked, disabled, onChange }: Props) {
  return (
    <label className="web-toggle" title="Искать в интернете">
      <input
        type="checkbox"
        aria-label="Искать в интернете"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <Icon name="globe" />
      <span className="web-toggle-text">Интернет</span>
    </label>
  );
}

/** Куда уйдёт запрос; `cloud` — найденное получит и провайдер модели. */
export function WebNote({ cloud }: { cloud: boolean }) {
  return (
    <p className="composer-note">
      Запрос уйдёт в поисковые системы
      {cloud && ", а найденное и ваш вопрос — провайдеру модели"}
    </p>
  );
}
