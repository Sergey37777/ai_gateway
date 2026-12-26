/** Таймкоды `[12:34]` в ответе модели → ссылки `#t=754`, которые перематывают плеер. */

const TIME = String.raw`(?:\d{1,2}:)?\d{1,3}:[0-5]\d`;
// несколько таймкодов в одних скобках — «[00:21, 04:33]», «[00:21–04:33]»; `](` — уже ссылка
const BRACKETS = new RegExp(String.raw`\[(${TIME}(?:\s*[,;–—-]\s*${TIME})*)\](?!\()`, "g");

function seconds(time: string): number {
  return time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/** Таймкод дальше конца записи — выдумка модели, он остаётся текстом. */
export function linkTimecodes(markdown: string, duration: number): string {
  return markdown.replace(BRACKETS, (whole, inner: string) => {
    const times = inner.match(new RegExp(TIME, "g")) ?? [];
    if (times.some((time) => seconds(time) > duration + 1)) return whole;
    return times.map((time) => `[${time}](#t=${String(seconds(time))})`).join(" ");
  });
}

/** Секунды из ссылки `#t=754`; другая ссылка — `null`. */
export function linkedTime(href: string | null | undefined): number | null {
  const match = /^#t=(\d+)$/.exec(href ?? "");
  return match === null ? null : Number(match[1]);
}
