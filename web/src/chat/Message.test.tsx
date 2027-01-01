import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { CloudNames } from "../cloud/label";
import { MessageList } from "./MessageList";
import type { AssistantMessage, ChatMessage } from "./state";

const question: ChatMessage = { id: 1, role: "user", text: "Вопрос", images: [] };
const answer: AssistantMessage = {
  id: 2,
  role: "assistant",
  content: "Ответ",
  reasoning: "",
  status: "done",
  usage: { prompt_tokens: 5, completion_tokens: 7 },
  error: null,
  model: "claude",
};

const CLOUD = new Set(["claude"]);

function setup(messages: ChatMessage[], busy = false) {
  const onVariant = vi.fn<(id: number, step: number) => void>();
  const onEdit = vi.fn<(id: number, text: string) => void>();
  render(
    <CloudNames.Provider value={CLOUD}>
      <MessageList
        messages={messages}
        busy={busy}
        onEdit={onEdit}
        onRegenerate={() => undefined}
        onVariant={onVariant}
      />
    </CloudNames.Provider>,
  );
  return { onVariant, onEdit, user: userEvent.setup() };
}

test("ответ подписан моделью, токены — в подсказке", () => {
  setup([question, answer]);
  expect(screen.getByText("claude · облако")).toHaveAttribute(
    "title",
    "запрос 5 · ответ 7 токенов",
  );
});

test("варианты: место среди всех, крайняя стрелка недоступна", async () => {
  const others = [[question], [question]];
  const { onVariant, user } = setup([{ ...question, variants: { index: 2, others } }, answer]);
  const group = screen.getByRole("group", { name: "Варианты вопроса" });
  expect(group).toHaveTextContent("3 из 3");
  expect(within(group).getByRole("button", { name: "Следующий вариант" })).toBeDisabled();
  await user.click(within(group).getByRole("button", { name: "Предыдущий вариант" }));
  expect(onVariant).toHaveBeenCalledWith(1, -1);
  expect(screen.queryByRole("group", { name: "Варианты ответа" })).toBeNull();
});

test("во время ответа варианты не переключаются", () => {
  setup([{ ...question, variants: { index: 1, others: [[question]] } }, answer], true);
  expect(screen.getByRole("button", { name: "Предыдущий вариант" })).toBeDisabled();
});

test("правка предупреждает, что прежний вариант останется; Esc отменяет", async () => {
  const { onEdit, user } = setup([question, answer]);
  await user.click(screen.getByRole("button", { name: "Изменить" }));
  const editor = screen.getByLabelText("Изменить сообщение");
  expect(editor).toHaveFocus();
  expect(screen.getByText("Прежний вариант сохранится")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByLabelText("Изменить сообщение")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Изменить" }));
  await user.type(screen.getByLabelText("Изменить сообщение"), "!");
  await user.click(screen.getByRole("button", { name: "Отправить" }));
  expect(onEdit).toHaveBeenCalledWith(1, "Вопрос!");
});

test("ответ ещё не начался — ход виден и без картинки", () => {
  setup(
    [question, { ...answer, content: "", status: "streaming", usage: null, model: null }],
    true,
  );
  expect(screen.getByText("Генерация…")).toBeInTheDocument();
});
