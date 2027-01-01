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
