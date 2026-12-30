import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { ReasoningEffort, UiModel } from "../api/types";
import { ChatSettings } from "./ChatSettings";
import { EMPTY_SETTINGS, type SettingsDraft } from "./settings";

const CLAUDE: UiModel = {
  id: "claude",
  kind: "chat",
  cloud: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  default_effort: "medium",
};

function setup(model: UiModel, reasoningEffort: ReasoningEffort | "" = "") {
  const onChange = vi.fn<(value: SettingsDraft) => void>();
  render(
    <ChatSettings
      value={{ ...EMPTY_SETTINGS, reasoningEffort }}
      model={model}
      onChange={onChange}
    />,
  );
  return { onChange, user: userEvent.setup() };
}

const labels = () =>
  within(screen.getByLabelText("Рассуждения"))
    .getAllByRole("option", { hidden: true })
    .map((option) => option.textContent);

test("уровни облачной модели и её уровень по умолчанию", async () => {
  const { onChange, user } = setup(CLAUDE);
  expect(labels()).toEqual(["по умолчанию (medium)", "low", "medium", "high", "xhigh", "max"]);
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "max");
  expect(onChange).toHaveBeenCalledWith({ ...EMPTY_SETTINGS, reasoningEffort: "max" });
});

test("уровень, которого у модели нет, показан как «по умолчанию»: он и не уйдёт", () => {
  setup(CLAUDE, "none");
  expect(screen.getByLabelText("Рассуждения")).toHaveValue("");
});

test("уровни неизвестны — общий список", () => {
  setup({ id: "gemma", kind: "chat" }, "none");
  expect(labels()).toEqual(["по умолчанию", "выключить (none)", "low", "medium", "high"]);
  expect(screen.getByLabelText("Рассуждения")).toHaveValue("none");
});

test("переключатель: включить и выключить вместо уровней", () => {
  setup(
    { id: "gemma", kind: "chat", efforts: ["none", "medium"], default_effort: "medium" },
    "high",
  );
  expect(labels()).toEqual(["по умолчанию (включены)", "выключить", "включить"]);
  expect(screen.getByLabelText("Рассуждения")).toHaveValue("medium");
});

test("рассуждения по умолчанию выключены — так и сказано", () => {
  setup({ id: "opus", kind: "chat", efforts: ["none", "low", "high"], default_effort: "none" });
  expect(labels()[0]).toBe("по умолчанию (выключены)");
});

test("локальная модель без рассуждений — поля нет", () => {
  setup({ id: "plain", kind: "chat", efforts: ["none"], default_effort: "none" });
  expect(screen.queryByLabelText("Рассуждения")).not.toBeInTheDocument();
});

test("модель без уровней — поля нет", () => {
  setup({ id: "gpt-4o", kind: "chat", cloud: true, efforts: [] });
  expect(screen.queryByLabelText("Рассуждения")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Температура")).toBeInTheDocument();
});
