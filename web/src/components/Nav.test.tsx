import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Nav } from "./Nav";

const ITEMS = [
  { id: "chat", label: "Чат" },
  { id: "knowledge", label: "База знаний" },
  { id: "models", label: "Модели", setup: true },
] as const;
type Id = (typeof ITEMS)[number]["id"];

function setup() {
  const onSelect = vi.fn<(id: Id) => void>();
  render(<Nav<Id> items={ITEMS} counts={{ knowledge: 2 }} selected="chat" onSelect={onSelect} />);
  return {
    onSelect,
    user: userEvent.setup(),
    toggle: screen.getByRole("button", { name: /Меню/ }),
  };
}

test("вкладки со счётчиком; на узком экране список открывает кнопка с названием открытой", async () => {
  const { onSelect, user, toggle } = setup();
  expect(toggle).toHaveTextContent("Чат");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("tab", { name: "Чат" })).toHaveFocus();
  await user.click(screen.getByRole("tab", { name: "База знаний (2)" }));
  expect(onSelect).toHaveBeenCalledWith("knowledge");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("список закрывается Esc и нажатием мимо, фокус — на кнопке", async () => {
  const { onSelect, user, toggle } = setup();
  await user.click(toggle);
  await user.keyboard("{Escape}");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
  await user.click(toggle);
  const shade = document.querySelector(".nav-shade");
  if (shade === null) throw new Error("нет подложки");
  await user.click(shade);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(onSelect).not.toHaveBeenCalled();
});
