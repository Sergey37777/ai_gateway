/** Подписи истории: дата записи и статус задачи. */

import type { TranscriptionJob } from "../api/types";

const TIME = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });
const DAY_YEAR = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const FULL = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * Сегодня — «18:02», в этом году — «4 нояб., 18:02», раньше — «1 мар. 2024 г., 13:00»
 * (импортированные диалоги); локальное время браузера.
 */
export function formatDate(iso: string, now: Date): string {
  const date = new Date(iso);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return TIME.format(date);
  return (date.getFullYear() === now.getFullYear() ? DATE_TIME : FULL).format(date);
}

export function formatTime(iso: string): string {
  return TIME.format(new Date(iso));
}

function midnight(day: Date): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
}

/** Заголовок дня в списке: «Сегодня», «Вчера», «4 ноября», у других лет — с годом. */
export function dayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  // сутки бывают и по 23, и по 25 часов
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days === 0) return "Сегодня";
  if (days === 1) return "Вчера";
  return (date.getFullYear() === now.getFullYear() ? DAY : DAY_YEAR).format(date);
}

export function statusLabel(job: TranscriptionJob): string {
  switch (job.status) {
    case "queued":
      return job.queue_position === null
        ? "В очереди"
        : `В очереди: ${String(job.queue_position)}-я`;
    case "running":
      return job.progress === null
        ? "Распознаётся"
        : `Распознаётся — ${String(Math.round(job.progress * 100))}%`;
    case "done":
      return "Готово";
    case "failed":
      return "Ошибка";
    case "cancelled":
      return "Отменено";
  }
}
