import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Menu } from "./Menu";

function setup() {
  const onPick = vi.fn<() => void>();
  render(
    <>
      <Menu label="Действия">
        {(close) => (
          <button
            type="button"
            onClick={() => {
              close();
              onPick();
            }}
          >
            Выбрать
          </button>
        )}
      </Menu>
      <p>Рядом</p>
    </>,
  );
  return {
    onPick,
    user: userEvent.setup(),
    button: screen.getByRole("button", { name: "Действия" }),
  };
}

const item = () => screen.queryByRole("button", { name: "Выбрать" });

test("открывается кнопкой, закрывается выбором, Esc и нажатием мимо", async () => {
  const { onPick, user, button } = setup();
  expect(button).toHaveAttribute("aria-expanded", "false");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "Выбрать" }));
  expect(onPick).toHaveBeenCalledOnce();
  expect(item()).toBeNull();

  await user.click(button);
  await user.keyboard("{Escape}");
  expect(item()).toBeNull();
  expect(button).toHaveFocus();

  await user.click(button);
  const shade = document.querySelector(".menu-shade");
  if (shade === null) throw new Error("нет подложки");
  await user.click(shade);
  expect(item()).toBeNull();
});

test("кнопка меню с подписью", () => {
  render(
    <Menu label="Добавить в проект" text="Добавить">
      {() => null}
    </Menu>,
  );
  expect(screen.getByRole("button", { name: "Добавить в проект" })).toHaveTextContent("Добавить");
});

test("нажатие мимо закрывает меню и не отнимает фокус", async () => {
  const user = userEvent.setup();
  render(
    <>
      <p>Текст страницы</p>
      <input aria-label="Поле" />
      <Menu label="Действия">{() => <p>Содержимое</p>}</Menu>
    </>,
  );
  const button = screen.getByRole("button", { name: "Действия" });
  await user.click(button);
  await user.click(screen.getByText("Текст страницы"));
  expect(screen.queryByText("Содержимое")).toBeNull();
  await user.click(button);
  await user.click(screen.getByText("Содержимое"));
  expect(screen.getByText("Содержимое")).toBeInTheDocument();
  await user.click(screen.getByRole("textbox", { name: "Поле" }));
  expect(screen.queryByText("Содержимое")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Поле" })).toHaveFocus();
});
