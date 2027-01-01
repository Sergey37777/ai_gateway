import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { PageBar } from "./PageBar";

test("название, «назад» и меню; переименование — из меню", async () => {
  const onRename = vi.fn<(title: string) => void>();
  const user = userEvent.setup();
  render(
    <PageBar
      back={{ href: "#history", label: "Вся история" }}
      title="Совещание"
      onRename={onRename}
      menu={{ label: "Действия с записью", renderItems: () => <p>Ещё</p> }}
    />,
  );
  expect(screen.getByRole("link", { name: "Вся история" })).toHaveAttribute("href", "#history");
  expect(screen.getByRole("heading", { name: "Совещание" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Действия с записью" }));
  expect(screen.getByText("Ещё")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Переименовать" }));
  expect(screen.queryByText("Ещё")).toBeNull();
  const input = screen.getByRole("textbox", { name: "Название" });
  await user.clear(input);
  await user.type(input, "Планёрка{Enter}");
  expect(onRename).toHaveBeenCalledWith("Планёрка");
  expect(screen.getByRole("heading", { name: "Совещание" })).toBeInTheDocument();
});
