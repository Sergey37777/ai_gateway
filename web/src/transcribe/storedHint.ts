/** Последняя подсказка Whisper — удобство одного браузера (`localStorage`). */

const KEY = "aigw.transcribe.hint";
/** Предел сервера (`MAX_HOTWORDS`): дальше подсказка теснит распознанный текст. */
export const MAX_HINT = 400;

export function readHint(): string {
  try {
    return (window.localStorage.getItem(KEY) ?? "").slice(0, MAX_HINT);
  } catch {
    return "";
  }
}

export function storeHint(hint: string): void {
  try {
    window.localStorage.setItem(KEY, hint);
  } catch {
    // хранилище недоступно — подсказка просто не запомнится
  }
}
