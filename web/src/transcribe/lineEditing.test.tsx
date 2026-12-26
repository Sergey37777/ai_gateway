import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import type { Transcription } from "../api/types";
import { TranscriptView } from "./TranscriptView";
import type { SaveLine } from "./useLineEditor";

const RESULT: Transcription = {
  text: "Привет ляпин. Мир вокруг.",
  language: "russian",
  duration: 3,
  segments: [
    { id: 0, start: 0, end: 1.5, text: " Привет ляпин." },
    { id: 1, start: 1.5, end: 3, text: " Мир вокруг." },
  ],
  words: [
    { word: " Привет", start: 0, end: 0.7 },
    { word: " ляпин.", start: 0.7, end: 1.5 },
    { word: " Мир", start: 1.5, end: 2.2 },
    { word: " вокруг.", start: 2.2, end: 3 },
  ],
  speakers: null,
  revision: 4,
  edited: false,
  raw: "{}",
};

const SPEAKERS = {
  model: "m",
  turns: [
    { start: 0, end: 1.5, speaker: "S1" },
    { start: 1.5, end: 3, speaker: "S2" },
  ],
  names: {},
};

/** Ответ сервера: в первой строке появилось третье слово. */
const SAVED: Transcription = {
  ...RESULT,
  text: "Привет, Сергей Ляпин. Мир вокруг.",
  segments: [
    { id: 0, start: 0, end: 1.5, text: " Привет, Сергей Ляпин." },
    { id: 1, start: 1.5, end: 3, text: " Мир вокруг." },
  ],
  words: [
    { word: " Привет,", start: 0, end: 0.7 },
    { word: " Сергей", start: 0.7, end: 1.1 },
    { word: " Ляпин.", start: 1.1, end: 1.5 },
    ...RESULT.words.slice(2),
  ],
  revision: 5,
  edited: true,
};

function setup(onSave: SaveLine, initial: Transcription = RESULT) {
  const onReload = vi.fn<() => void>();
  const host: { update?: (result: Transcription) => void } = {};
  function Host() {
    const [result, setResult] = useState(initial);
    host.update = setResult;
    return (
      <TranscriptView
        result={result}
        title="Совещание"
        media={null}
        video={false}
        downloadName="x"
        onEditLine={async (...args) => {
          const saved = await onSave(...args);
          setResult(saved);
          return saved;
        }}
        onReset={() => undefined}
        onReload={onReload}
      />
    );
  }
  render(<Host />);
  return {
    user: userEvent.setup(),
    onReload,
    update: (result: Transcription) => {
      act(() => host.update?.(result));
    },
  };
}

const first = () => screen.getByRole("button", { name: "Править строку 00:00:00" });
const second = () => screen.getByRole("button", { name: "Править строку 00:00:01" });
const field = () => screen.getByRole("textbox", { name: /Текст строки/ });

test("без onEditLine править нельзя", () => {
  render(<TranscriptView result={RESULT} title="x" media={null} video={false} downloadName="x" />);
  expect(screen.queryByRole("button", { name: /Править/ })).toBeNull();
});

test("Enter сохраняет слова строки, фокус возвращается на неё", async () => {
  const save = vi.fn<SaveLine>(() => Promise.resolve(SAVED));
  const { user } = setup(save);
  await user.click(first());
  expect(field()).toHaveFocus();
  expect(field()).toHaveValue("Привет ляпин.");
  await user.clear(field());
  await user.type(field(), "Привет,  Сергей Ляпин.{Enter}");
  expect(save).toHaveBeenCalledExactlyOnceWith({ words: [0, 2] }, "Привет, Сергей Ляпин.", 4);
  expect(await screen.findByText("Текст исправлен")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(first()).toHaveFocus();
});

test("двойной Enter — один запрос; без изменений — ни одного", async () => {
  const save = vi.fn<SaveLine>(() => new Promise(() => undefined));
  const { user } = setup(save);
  await user.click(first());
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  await user.click(first());
  await user.type(field(), "!");
  fireEvent.keyDown(field(), { key: "Enter" });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Сохранение…" })).toBeDisabled();
});

test("Esc отменяет", async () => {
  const save = vi.fn<SaveLine>();
  const { user } = setup(save);
  await user.click(first());
  await user.type(field(), "лишнее{Escape}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(first()).toHaveFocus();
});

test("другая строка: изменённая сохраняется, адрес следующей сдвигается", async () => {
  const save = vi.fn<SaveLine>(() => Promise.resolve(SAVED));
  const { user } = setup(save);
  await user.click(first());
  await user.type(field(), " и ещё");
  await user.click(second());
  await waitFor(() => {
    expect(field()).toHaveValue("Мир вокруг.");
  });
  await user.type(field(), "!{Enter}");
  expect(save).toHaveBeenLastCalledWith({ words: [3, 5] }, "Мир вокруг.!", 5);
});

test("ошибка оставляет текст, конфликт предлагает загрузить заново", async () => {
  const save = vi
    .fn<SaveLine>()
    .mockRejectedValueOnce(new ApiError("База данных недоступна", 503))
    .mockRejectedValueOnce(new ApiError("Запись изменена", 409, "transcription_conflict"));
  const { user, onReload } = setup(save);
  await user.click(first());
  await user.type(field(), "!{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("База данных недоступна");
  expect(field()).toHaveValue("Привет ляпин.!");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  const reload = await screen.findByRole("button", { name: "Загрузить заново" });
  expect(field()).toHaveValue("Привет ляпин.!");
  await user.click(reload);
  expect(onReload).toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("пустой текст удаляет строку", async () => {
  const save = vi.fn<SaveLine>(() => new Promise(() => undefined));
  const { user } = setup(save);
  await user.click(second());
  await user.clear(field());
  await user.click(screen.getByRole("button", { name: "Удалить строку" }));
  expect(save).toHaveBeenCalledWith({ words: [2, 4] }, "", 4);
});

test("реплики и сегменты правят одни и те же слова", async () => {
  const save = vi.fn<SaveLine>(() => new Promise(() => undefined));
  const { user } = setup(save, { ...RESULT, speakers: SPEAKERS });
  await user.click(second());
  expect(document.querySelector(".segment-editing")).toHaveTextContent("Спикер 2");
  await user.click(screen.getByRole("button", { name: "Сегменты" }));
  expect(field()).toHaveValue("Мир вокруг.");
  await user.type(field(), "!{Enter}");
  expect(save).toHaveBeenCalledWith({ words: [2, 4] }, "Мир вокруг.!", 4);
});

test("строки перестроились — черновик и версия остаются", async () => {
  const save = vi.fn<SaveLine>(() => new Promise(() => undefined));
  const { user, update } = setup(save);
  await user.click(first());
  await user.type(field(), "!");
  // пришла разметка: реплика теперь одна на всю запись, строки «слова 0–2» больше нет
  update({
    ...RESULT,
    speakers: { ...SPEAKERS, turns: [{ start: 0, end: 3, speaker: "S1" }] },
    revision: 9,
  });
  expect(await screen.findByRole("region", { name: "Спикеры" })).toBeInTheDocument();
  expect(field()).toHaveValue("Привет ляпин.!");
  await user.type(field(), "{Enter}");
  expect(save).toHaveBeenCalledWith({ words: [0, 2] }, "Привет ляпин.!", 4);
});

test("запись без слов правится по сегменту", async () => {
  const save = vi.fn<SaveLine>(() => new Promise(() => undefined));
  const { user } = setup(save, { ...RESULT, words: [] });
  await user.click(second());
  await user.type(field(), "!{Enter}");
  expect(save).toHaveBeenCalledWith({ segment: 1 }, "Мир вокруг.!", 4);
});

test("в записи со словами сегмент без слов не правится", () => {
  setup(vi.fn<SaveLine>(), { ...RESULT, words: RESULT.words.slice(0, 2) });
  expect(first()).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Править строку 00:00:01" })).toBeNull();
});
