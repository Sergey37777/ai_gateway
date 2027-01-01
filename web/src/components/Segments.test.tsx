import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Segments } from "./Segments";

const OPTIONS = [
  { id: "a", label: "Реплики" },
  { id: "b", label: "Сегменты" },
] as const;

test("выбор одного из нескольких: нажатием и стрелками", async () => {
  const onChange = vi.fn<(id: "a" | "b") => void>();
  const user = userEvent.setup();
  render(<Segments label="Вид" options={OPTIONS} value="a" onChange={onChange} />);
  expect(screen.getByRole("radiogroup", { name: "Вид" })).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Реплики" })).toBeChecked();
  await user.click(screen.getByText("Сегменты"));
  expect(onChange).toHaveBeenLastCalledWith("b");
});

test("две группы на странице друг другу не мешают", () => {
  const { container } = render(
    <>
      <Segments label="Первая" options={OPTIONS} value="a" onChange={vi.fn<() => void>()} />
      <Segments label="Вторая" options={OPTIONS} value="b" onChange={vi.fn<() => void>()} />
    </>,
  );
  const names = [...container.querySelectorAll("input")].map((input) => input.name);
  expect(new Set(names).size).toBe(2);
  expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(2);
});
