/** Поля страницы базы знаний: названия, пределы, проверка черновика (как `knowledge.py`). */

import {
  SECTION_IDS,
  type PageText,
  type Place,
  type Section,
  type Sections,
} from "../api/knowledge";

interface Field {
  id: Section;
  label: string;
  max: number;
  required: boolean;
  hint: string;
}

const FIELDS: Record<Section, Omit<Field, "id">> = {
  problem: {
    label: "Проблема",
    max: 2000,
    required: true,
    hint: "Что делали и что пошло не так",
  },
  symptoms: { label: "Симптомы", max: 3000, required: false, hint: "Точный текст ошибок" },
  cause: { label: "Причина", max: 2000, required: false, hint: "Почему так происходит" },
  solution: {
    label: "Решение",
    max: 8000,
    required: true,
    hint: "По шагам, команды целиком: его должна повторить слабая модель",
  },
  verification: {
    label: "Как проверить",
    max: 2000,
    required: false,
    hint: "Как убедиться, что проблема решена",
  },
  failed_attempts: {
    label: "Что не помогло",
    max: 3000,
    required: false,
    hint: "Что пробовали и почему не вышло",
  },
  applies_to: {
    label: "Версии и условия",
    max: 1000,
    required: false,
    hint: "Для каких программ и систем это верно",
  },
};

export const SECTIONS: readonly Field[] = SECTION_IDS.map((id) => ({ id, ...FIELDS[id] }));
export const MAX_TITLE = 200;
const MAX_PAGE = 15_000;

/** Страница в форме: пустой раздел — пустая строка. */
export interface Draft {
  title: string;
  sections: Record<Section, string>;
  /** Версия принятой страницы, с которой начата правка. */
  revision?: number;
}

export function labelOf(id: Place): string {
  return id === "title" ? "Название" : FIELDS[id].label;
}

export function draftOf({ title, sections }: PageText): Draft {
  const text = (id: Section) => sections[id] ?? "";
  return {
    title,
    sections: {
      problem: text("problem"),
      symptoms: text("symptoms"),
      cause: text("cause"),
      solution: text("solution"),
      verification: text("verification"),
      failed_attempts: text("failed_attempts"),
      applies_to: text("applies_to"),
    },
  };
}

/** Заполненные разделы — то, что отправляется серверу. */
export function filled(draft: Draft): Sections {
  const sections: Sections = {};
  for (const id of SECTION_IDS) {
    const text = draft.sections[id].trim();
    if (text !== "") sections[id] = text;
  }
  return sections;
}

export function textOf(draft: Draft): PageText {
  return { title: draft.title.trim(), sections: filled(draft) };
}

// сервер считает знаки Unicode, а не единицы UTF-16
const size = (text: string) => Array.from(text).length;

/** Что мешает сохранить; пусто — можно. */
export function problems(draft: Draft): string[] {
  const found: string[] = [];
  const check = (label: string, value: string, max: number, required: boolean) => {
    const length = size(value.trim());
    if (required && length === 0) found.push(`Заполните «${label}»`);
    if (length > max) found.push(`«${label}»: ${String(length)} из ${String(max)} знаков`);
  };
  check("Название", draft.title, MAX_TITLE, true);
  for (const { id, label, max, required } of SECTIONS) {
    check(label, draft.sections[id], max, required);
  }
  if (found.length === 0) {
    // «# название», «## раздел» и пустые строки между ними
    const parts = Object.entries(textOf(draft).sections).length;
    const text = SECTIONS.reduce(
      (sum, { id, label }) => {
        const length = size(draft.sections[id].trim());
        return length === 0 ? sum : sum + length + label.length + 3;
      },
      size(draft.title.trim()) + 2,
    );
    if (text + parts * 4 + 1 > MAX_PAGE) {
      found.push("Страница целиком длиннее 15 000 знаков — сократите её");
    }
  }
  return found;
}

export function changed(before: Draft, after: Draft): Section[] {
  return SECTION_IDS.filter((id) => before.sections[id].trim() !== after.sections[id].trim());
}
