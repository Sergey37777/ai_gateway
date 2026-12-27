import { useId, useState } from "react";
import { userMessage } from "../api/errors";
import type { ModelDetails } from "../api/models";
import {
  contextFor,
  fitOf,
  formatGb,
  formatTokens,
  maxContext,
  neededBytes,
  qualityOf,
  recommend,
  suggestName,
  type Memory,
} from "./fit";
import { MemoryBar } from "./MemoryBar";

interface Props {
  details: ModelDetails;
  memory: Memory;
  tokens: number;
  /** Занятые имена моделей. */
  taken: ReadonlySet<string>;
  onInstall: (body: { source: string; name: string; context_length: number }) => Promise<void>;
}

const QUALITY = {
  good: "",
  reduced: "сжата сильно, ответы заметно хуже",
  poor: "сжата предельно, ответы ненадёжны",
};
const FIT = {
  full: "целиком на видеокарте",
  partial: "часть уйдёт в RAM, будет в разы медленнее",
  none: "не поместится",
};
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
// окно, когда устройство модели неизвестно и предложить нечего
const UNKNOWN_CONTEXTS = [4096, 8192, 16384, 32768, 65536, 131072];

/** Выбор варианта и окна с раскладкой памяти, установка. */
export function InstallForm({ details, memory, tokens, taken, onInstall }: Props) {
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedTokens, setPickedTokens] = useState<number | null>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const variant =
    details.variants.find((v) => v.source === picked) ??
    recommend(details, tokens, memory.budget)?.variant;
  if (variant === undefined) return null;
  const known = details.context.length > 0;
  const context = contextFor(details, pickedTokens ?? tokens);
  const contextTokens = context?.tokens ?? pickedTokens ?? 8192;
  const bytes = neededBytes(variant, context);
  const fit = fitOf(bytes, memory.budget);
  const limit = maxContext(details, variant, memory.budget);
  const quality = QUALITY[qualityOf(variant.tag)];
  const name = typedName ?? suggestName(variant.source, taken);
  const nameError = !NAME.test(name)
    ? "Строчные латинские буквы, цифры, точка, дефис, подчёркивание"
    : taken.has(name)
      ? "Имя уже занято"
      : null;

  const submit = () => {
    setBusy(true);
    setError(null);
    onInstall({ source: variant.source, name, context_length: contextTokens })
      .then(() => {
        // имя теперь занято этой же моделью: предложить следующее, а не показывать ошибку
        setTypedName(null);
      })
      .catch((e: unknown) => {
        setError(userMessage(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <form
      className="install"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="row">
        <div className="field">
          <label htmlFor={`${id}-variant`}>Вариант</label>
          <select
            id={`${id}-variant`}
            value={variant.source}
            onChange={(event) => {
              setPicked(event.target.value);
            }}
          >
            {details.variants.map((v) => {
              const mark = fitOf(neededBytes(v, context), memory.budget) === "full" ? "" : " ⚠";
              return (
                <option key={v.source} value={v.source}>
                  {`${v.tag} — ${formatGb(v.size)}${mark}`}
                </option>
              );
            })}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-context`}>Окно контекста</label>
          <select
            id={`${id}-context`}
            value={contextTokens}
            onChange={(event) => {
              setPickedTokens(Number(event.target.value));
            }}
          >
            {(known ? details.context.map((c) => c.tokens) : UNKNOWN_CONTEXTS).map((count) => {
              const size = details.context.find((c) => c.tokens === count) ?? null;
              const over = known && neededBytes(variant, size) > memory.budget;
              return (
                <option key={count} value={count}>
                  {`${formatTokens(count)}${size === null ? "" : ` — ${formatGb(size.bytes)}`}${over ? " ⚠" : ""}`}
                </option>
              );
            })}
          </select>
        </div>
        <div className="field install-name">
          <label htmlFor={`${id}-name`}>Имя в шлюзе</label>
          <input
            id={`${id}-name`}
            value={name}
            aria-invalid={nameError !== null}
            onChange={(event) => {
              setTypedName(event.target.value);
            }}
          />
        </div>
        <button type="submit" disabled={busy || nameError !== null}>
          {`Установить — ${formatGb(variant.size)}`}
        </button>
      </div>
      {nameError !== null && <p className="install-note install-bad">{nameError}</p>}
      {known ? (
        <>
          <MemoryBar memory={memory} model={variant.base_bytes} context={context?.bytes ?? 0} />
          <p className={fit === "full" ? "install-note" : "install-note install-bad"}>
            {`Нужно ${formatGb(bytes)}: ${FIT[fit]}. `}
            {limit === null
              ? "Этот вариант не помещается целиком ни с каким окном."
              : `Предел для этого варианта — ${formatTokens(limit.tokens)}.`}
          </p>
        </>
      ) : (
        <p className="install-note">
          Устройство модели прочитать не удалось: память под контекст станет известна после
          установки.
        </p>
      )}
      {quality !== "" && (
        <p className="install-note install-bad">{`${variant.tag}: ${quality}.`}</p>
      )}
      {error !== null && (
        <p className="install-note install-bad" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
