/** Черновики сообщений по диалогам (этап 20): набранное не теряется при переходе и перезагрузке. */

import type { ImageAttachment } from "./state";

export interface Draft {
  text: string;
  images: ImageAttachment[];
}

export const EMPTY_DRAFT: Draft = { text: "", images: [] };

const KEY = "aigw.chat.drafts";
const LIMIT = 50;
/** Ключ нового чата: id у него ещё нет. */
const NEW = "new";

function isPair(value: unknown): value is [string, string] {
  return Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "string";
}

/** Тексты от старых к новым; хранилища нет или оно испорчено — `null`. */
function readTexts(): Map<string, string> | null {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? new Map(value.filter(isPair)) : new Map();
  } catch {
    return null;
  }
}

export class DraftStore {
  // картинки — мегабайты: в localStorage не помещаются, живут до перезагрузки
  private readonly images = new Map<string, ImageAttachment[]>();
  // тексты этой вкладки: хранилище может быть недоступно или полно
  private texts = readTexts() ?? new Map<string, string>();

  get(id: string | null): Draft {
    const key = id ?? NEW;
    return { text: this.texts.get(key) ?? "", images: this.images.get(key) ?? [] };
  }

  set(id: string | null, { text, images }: Draft): void {
    const key = id ?? NEW;
    if (images.length === 0) this.images.delete(key);
    else this.images.set(key, images);
    // другая вкладка могла записать свои черновики
    const texts = readTexts() ?? new Map(this.texts);
    texts.delete(key);
    if (text.trim() !== "") texts.set(key, text);
    this.texts = new Map([...texts].slice(-LIMIT));
    try {
      window.localStorage.setItem(KEY, JSON.stringify([...this.texts]));
    } catch {
      // приватный режим или нет места — черновик доживёт до перезагрузки
    }
  }

  remove(id: string | null): void {
    this.set(id, EMPTY_DRAFT);
  }

  move(from: string | null, to: string | null): void {
    const draft = this.get(from);
    this.remove(from);
    this.set(to, draft);
  }

  /** Диалоги, у которых есть черновик. */
  marked(): ReadonlySet<string> {
    const keys = new Set([...this.texts.keys(), ...this.images.keys()]);
    keys.delete(NEW);
    return keys;
  }
}
