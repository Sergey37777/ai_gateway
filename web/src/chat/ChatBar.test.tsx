import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ChatBar } from "./ChatBar";

function setup(title: string | null, saving = false) {
  const onRename = vi.fn<(title: string) => void>();
  const onDelete = vi.fn<() => void>();
  render(
    <ChatBar
      title={title}
      saving={saving}
      model={null}
      access={<span>Доступ</span>}
      listOpen={false}
      onOpenList={() => undefined}
      onRename={onRename}
      onSettings={() => undefined}
      onDelete={onDelete}
    />,
  );
  const user = userEvent.setup();
  const pick = async (name: string) => {
    await user.click(screen.getByRole("button", { name: "Действия с диалогом" }));
    await user.click(screen.getByRole("button", { name }));
  };
  return { user, onRename, onDelete, pick };
}

test("переименование: Enter сохраняет обрезанный текст, Esc отменяет, пустое не сохраняется", async () => {
  const { user, onRename, pick } = setup("Котики");
  await pick("Переименовать");
  const input = screen.getByRole("textbox", { name: "Название" });
  expect(input).toHaveFocus();
  await user.clear(input);
  await user.keyboard("{Enter}");
  expect(onRename).not.toHaveBeenCalled();
  await user.type(input, "  Кошки  {Enter}");
  expect(onRename).toHaveBeenCalledExactlyOnceWith("Кошки");

  await pick("Переименовать");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("heading", { name: "Котики" })).toBeTruthy();
  expect(onRename).toHaveBeenCalledOnce();
});

test("удаление и пометка сохранения", async () => {
  const { onDelete, pick } = setup("Котики", true);
  expect(screen.getByText("Сохранение…")).toBeTruthy();
  await pick("Удалить диалог");
  expect(onDelete).toHaveBeenCalledOnce();
});

test("в новом чате — только настройки", async () => {
  const { user } = setup(null);
  expect(screen.getByRole("heading", { name: "Новый чат" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Действия с диалогом" }));
  expect(screen.getByRole("button", { name: "Настройки ответа" })).toBeTruthy();
  for (const name of ["Переименовать", "Удалить диалог"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
  expect(screen.queryByText("Доступ")).toBeNull();
});
