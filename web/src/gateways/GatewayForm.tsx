import { useId, useState } from "react";
import type { Gateway, GatewayInput } from "../api/gateways";

interface Props {
  /** Правка существующего; нет — новый шлюз. */
  gateway?: Gateway;
  busy: boolean;
  onSubmit: (input: GatewayInput) => void;
  onCancel: () => void;
}

/** Название, ссылка и ключ стороннего шлюза. */
export function GatewayForm({ gateway, busy, onSubmit, onCancel }: Props) {
  const id = useId();
  const [name, setName] = useState(gateway?.name ?? "");
  const [url, setUrl] = useState(gateway?.url ?? "");
  const [key, setKey] = useState("");
  const keeps = gateway !== undefined && gateway.key_hint !== null;
  const open = /^\s*http:/i.test(url) && (key.trim() !== "" || keeps);
  return (
    <form
      className="sheet"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ name, url, ...(key.trim() !== "" && { key }) });
      }}
    >
      <div className="connect-pick">
        <div className="field cloud-key">
          <label htmlFor={`${id}-name`}>Название</label>
          <input
            id={`${id}-name`}
            maxLength={40}
            placeholder="Как подписывать модели"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </div>
        <div className="field cloud-key">
          <label htmlFor={`${id}-url`}>Ссылка</label>
          <input
            id={`${id}-url`}
            inputMode="url"
            autoComplete="off"
            placeholder="https://api.example.com/v1"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
          />
        </div>
        <div className="field cloud-key">
          <label htmlFor={`${id}-key`}>Ключ</label>
          <input
            id={`${id}-key`}
            type="password"
            autoComplete="off"
            placeholder={keeps ? "оставить прежний" : "если шлюз его требует"}
            value={key}
            onChange={(event) => {
              setKey(event.target.value);
            }}
          />
        </div>
      </div>
      {open && (
        <p className="install-bad">
          Ссылка с http: ключ и запросы пойдут без шифрования. Так можно только внутри своей сети.
        </p>
      )}
      <p className="install-note">
        Подходит шлюз с OpenAI-совместимым API. Его владелец видит ваши запросы и может подменить
        модель, поэтому подключайте тот, которому доверяете. Ключ хранится на вашем компьютере и
        уходит только по этой ссылке.
      </p>
      <div className="gateway-actions">
        <button type="submit" disabled={busy || name.trim() === "" || url.trim() === ""}>
          {gateway === undefined ? "Подключить" : "Сохранить"}
        </button>
        <button type="button" className="button-secondary" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}
