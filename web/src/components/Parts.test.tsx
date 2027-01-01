import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Parts } from "./Parts";

function Harness() {
  const [selected, setSelected] = useState("text");
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setSelected("text");
        }}
      >
        К тексту
      </button>
      <Parts
        label="Части записи"
        selected={selected}
        onSelect={setSelected}
        parts={[
          { id: "text", label: "Текст", column: "main", content: <p>расшифровка</p> },
          {
            id: "questions",
            label: "Вопросы",
            column: "side",
            content: <input aria-label="Вопрос" />,
          },
          { id: "tasks", label: "Задачи", column: "side", content: <p>список задач</p> },
        ]}
      />
    </>
  );
}

function screenWidth(narrow: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: narrow,
    addEventListener: (_: string, f: () => void) => listeners.add(f),
    removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  };
  vi.stubGlobal("matchMedia", () => media);
  return (value: boolean) => {
    media.matches = value;
    for (const listener of listeners) listener();
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("широкий экран: две колонки, переключатель — только где частей несколько", async () => {
  screenWidth(false);
  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getByText("расшифровка")).toBeVisible();
  expect(screen.getByLabelText("Вопрос")).toBeVisible();
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  await user.type(screen.getByLabelText("Вопрос"), "черновик");
  await user.click(screen.getByRole("radio", { name: "Задачи" }));
  expect(screen.getByText("расшифровка")).toBeVisible();
  expect(screen.getByText("список задач")).toBeVisible();
  expect(screen.getByLabelText("Вопрос")).not.toBeVisible();
  // обе части живы: набранное не пропало, а выбор «Текст» соседнюю колонку не меняет
  await user.click(screen.getByRole("button", { name: "К тексту" }));
  expect(screen.getByText("список задач")).toBeVisible();
  await user.click(screen.getByRole("radio", { name: "Вопросы" }));
  expect(screen.getByLabelText("Вопрос")).toHaveValue("черновик");
});

test("узкий экран: одна часть из всех; смена ширины ничего не теряет", async () => {
  const resize = screenWidth(true);
  const user = userEvent.setup();
  render(<Harness />);
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(screen.getByLabelText("Вопрос")).not.toBeVisible();
  await user.click(screen.getByRole("radio", { name: "Вопросы" }));
  expect(screen.getByText("расшифровка")).not.toBeVisible();
  await user.type(screen.getByLabelText("Вопрос"), "черновик");
  act(() => {
    resize(false);
  });
  expect(screen.getByText("расшифровка")).toBeVisible();
  expect(screen.getByLabelText("Вопрос")).toHaveValue("черновик");
});
