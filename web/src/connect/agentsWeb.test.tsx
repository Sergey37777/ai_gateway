import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { WebAccess } from "./WebAccess";

const box = () => screen.getByRole("checkbox", { name: "Поиск в интернете для агентов" });

test("показывает, открыт ли поиск, и переключает", async () => {
  const setWebAccess = vi.fn<(value: boolean) => Promise<boolean>>((v) => Promise.resolve(v));
  render(
    <WebAccess authRequired deps={{ getWebAccess: () => Promise.resolve(false), setWebAccess }} />,
  );
  expect(box()).toBeDisabled();
  await vi.waitFor(() => {
    expect(box()).toBeEnabled();
  });
  expect(box()).not.toBeChecked();
  await userEvent.click(box());
  expect(setWebAccess).toHaveBeenCalledWith(true);
  expect(box()).toBeChecked();
  expect(screen.queryByText(/открыт без ключа/)).toBeNull();
});

test("не сохранилось — отметка возвращается, ошибка видна", async () => {
  const deps = {
    getWebAccess: () => Promise.resolve(true),
    setWebAccess: () => Promise.reject(new Error("Шлюз недоступен")),
  };
  render(<WebAccess authRequired={false} deps={deps} />);
  expect(await screen.findByText(/открыт без ключа/)).toBeVisible();
  await vi.waitFor(() => {
    expect(box()).toBeChecked();
  });
  await userEvent.click(box());
  expect(await screen.findByRole("alert")).toHaveTextContent("Шлюз недоступен");
  expect(box()).toBeChecked();
});
