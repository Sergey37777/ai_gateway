/** Поиск по каталогу OpenRouter, цены и имена. */

import type { CloudOffer } from "../api/cloud";

export function isFree(price: { input_price: number; output_price: number }): boolean {
  return price.input_price === 0 && price.output_price === 0;
}

/** «3 $», «0,15 $»: не больше трёх знаков после запятой. */
export function formatUsd(value: number): string {
  return `${value.toLocaleString("ru-RU", { maximumFractionDigits: value < 1 ? 3 : 2 })} $`;
}

export function priceText(price: { input_price: number; output_price: number }): string {
  if (isFree(price)) return "бесплатно";
  return `вход ${formatUsd(price.input_price)}, выход ${formatUsd(price.output_price)} за млн токенов`;
}

/** Все слова запроса есть в названии или id. */
export function searchOffers(
  offers: readonly CloudOffer[],
  query: string,
  onlyFree: boolean,
): CloudOffer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return offers.filter((offer) => {
    const text = `${offer.id} ${offer.title}`.toLowerCase();
    return (!onlyFree || isFree(offer)) && words.every((word) => text.includes(word));
  });
}

/** Имя в шлюзе из id OpenRouter; занятое получает номер. */
export function cloudName(id: string, taken: ReadonlySet<string>): string {
  const base =
    (id.split("/").at(-1) ?? id)
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .slice(0, 58) || "model";
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}-${String(n)}`;
  return name;
}
