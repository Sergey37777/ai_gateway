/** Проект на остальных экранах: распознавание, чат, записи, документы, поиск. */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as projectsApi from "../api/projects";
import type { Project } from "../api/projects";
import type { getSearchStatus, searchArchive } from "../api/search";
import type { createTranscription } from "../api/transcriptions";
import type { MaterialKind, TranscriptionJob, UiConfig, UiModel } from "../api/types";
import { ChatScreen } from "../chat/ChatScreen";
import { readStoredSettings } from "../chat/storedSettings";
import { DocumentsScreen } from "../documents/DocumentsScreen";
import { doc, fakeApi, fakeStream } from "../documents/fixtures";
import { RecordQuestions } from "../record/RecordQuestions";
import { hit, status } from "../search/fixtures";
import { SearchScreen } from "../search/SearchScreen";
import { TranscribeScreen } from "../transcribe/TranscribeScreen";
import { useProjects } from "./context";
import { project } from "./fixtures";
import { ProjectsProvider } from "./ProjectsProvider";
import { moved } from "./state";

const MODELS: UiModel[] = [
  { id: "first", kind: "chat", context_length: 32_768 },
  { id: "second", kind: "chat", context_length: 32_768 },
];
const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: false,
  default_transcription: "whisper-base",
  default_diarization: null,
  models: [{ id: "whisper-base", kind: "transcription" }, ...MODELS],
  languages: [],
};
const SITE = project({
  hint: "Анна, Фигма",
  instructions: "Отвечай как заказчику",
  model: "second",
  items: [{ kind: "transcription", id: "r1" }],
});
const HEAD = "Указания пользователя для этого проекта:\nОтвечай как заказчику";

function Aim({ kind }: { kind: MaterialKind }) {
  const { setTarget } = useProjects();
  return (
    <button
      type="button"
      onClick={() => {
        setTarget(kind, "p1");
      }}
    >
      со страницы проекта
    </button>
  );
}

function setup(children: ReactNode, initial: Project[] = [SITE]) {
  let projects = initial;
  const api = {
    getProjects: vi.fn<typeof projectsApi.getProjects>(() => Promise.resolve(projects)),
    moveItems: vi.fn<typeof projectsApi.moveItems>((items, target) => {
      projects = moved(projects, items, target);
      return Promise.resolve();
    }),
  };
  render(<ProjectsProvider deps={api}>{children}</ProjectsProvider>);
  return { api, user: userEvent.setup() };
}

const JOB: TranscriptionJob = {
  id: "r9",
  status: "queued",
  source: "ui",
  title: "a.wav",
  filename: "a.wav",
  model: "whisper-base",
  language: null,
  duration: null,
  progress: 0,
  queue_position: 1,
  error: null,
  has_audio: false,
  retryable: false,
  created_at: "2026-12-31T10:00:00Z",
  started_at: null,
  finished_at: null,
  diarization: null,
};

const ignore = () => undefined;

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("запись для проекта: его термины в подсказке, сама она — в проекте", async () => {
  const create = vi.fn<typeof createTranscription>(() => Promise.resolve(JOB));
  const onCreated = vi.fn<() => void>();
  const { api, user } = setup(
    <TranscribeScreen
      config={CONFIG}
      onDirtyChange={ignore}
      onCreated={onCreated}
      deps={{ createTranscription: create }}
    />,
  );
  await user.selectOptions(await screen.findByLabelText("Проект"), "Сайт");
  await user.type(screen.getByLabelText("Подсказка"), "Kafka");
  expect(screen.getByText(/Из проекта добавится: Анна, Фигма/)).toBeVisible();
  await user.upload(
    screen.getByLabelText("Аудио или видео файл"),
    new File(["x"], "a.wav", { type: "audio/wav" }),
  );
  await waitFor(() => {
    expect(onCreated).toHaveBeenCalled();
  });
  expect(create.mock.calls[0]?.[1]).toMatchObject({ hotwords: "Kafka, Анна, Фигма" });
  expect(api.moveItems).toHaveBeenCalledWith([{ kind: "transcription", id: "r9" }], "p1");
});

test("диалог проекта: указания, модель проекта, сохранение в проект", async () => {
  const fake = fakeApi();
  const stream = fakeStream();
  const { api, user } = setup(
    <>
      <Aim kind="conversation" />
      <ChatScreen
        config={CONFIG}
        onDirtyChange={ignore}
        conversationId={null}
        visible
        deps={{ ...fake.api, streamChat: stream.streamChat }}
      />
    </>,
  );
  const select = await screen.findByLabelText("Проект");
  expect(select).toHaveDisplayValue("Без проекта");
  await user.click(screen.getByRole("button", { name: "со страницы проекта" }));
  expect(select).toHaveDisplayValue("Сайт");
  expect(screen.getByLabelText("Модель")).toHaveValue("second");
  // модель проекта не становится моделью всех остальных вопросов
  expect(readStoredSettings()?.model).not.toBe("second");
  await user.type(screen.getByRole("textbox", { name: /Сообщение/ }), "Привет{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body).toMatchObject({
    model: "second",
    messages: [
      { role: "system", content: HEAD },
      { role: "user", content: "Привет" },
    ],
  });
  await waitFor(() => {
    expect(api.moveItems).toHaveBeenCalledOnce();
  });
  expect(api.moveItems.mock.calls[0]?.[0]).toMatchObject([{ kind: "conversation" }]);
  // сохранённый диалог показывает свой проект, следующий новый начнётся без него
  await user.click(screen.getByRole("button", { name: "Действия с диалогом" }));
  await waitFor(() => {
    expect(screen.getByLabelText("Проект")).toHaveDisplayValue("Сайт");
  });
  act(() => {
    stream.call(0).push({ end: true });
  });
});

const RESULT = {
  text: "Сроки в пятницу.",
  language: "russian",
  duration: 100,
  segments: [{ id: 0, start: 0, end: 100, text: "Сроки в пятницу." }],
  words: [],
  speakers: null,
  revision: 0,
  edited: false,
  raw: "{}",
};

test("вопрос к записи проекта: модель и указания проекта, другая модель — по выбору", async () => {
  const fake = fakeApi();
  const stream = fakeStream();
  const { user } = setup(
    <RecordQuestions
      record={{ id: "r1", title: "Встреча" }}
      result={RESULT}
      models={MODELS}
      onSeek={null}
      deps={{ ...fake.api, streamChat: stream.streamChat }}
    />,
  );
  const model = await screen.findByLabelText("Модель для вопроса");
  await waitFor(() => {
    expect(model).toHaveValue("second");
  });
  await user.selectOptions(model, "first");
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  const { body } = stream.call(0);
  expect(body.model).toBe("first");
  expect(body.messages[0]?.content).toMatch(
    /^Указания пользователя для этого проекта:\nОтвечай как заказчику\n\nТы помогаешь разобраться/,
  );
});

test("поиск по проекту: отбор, вопрос модели и сохранение ответа в проект", async () => {
  const fake = fakeApi();
  const stream = fakeStream();
  const search = vi.fn<typeof searchArchive>(() =>
    Promise.resolve({ mode: "hybrid", data: [hit()] }),
  );
  const { api, user } = setup(
    <SearchScreen
      visible
      models={MODELS}
      deps={{
        ...fake.api,
        streamChat: stream.streamChat,
        searchArchive: search,
        getSearchStatus: vi.fn<typeof getSearchStatus>(() => Promise.resolve(status())),
      }}
    />,
  );
  await user.type(screen.getByRole("searchbox", { name: "Что найти" }), "запуск{Enter}");
  expect(search.mock.lastCall?.[0]).toEqual({ query: "запуск" });
  await user.selectOptions(await screen.findByLabelText("Проект"), "Сайт");
  // смена области повторяет поиск
  expect(search.mock.lastCall?.[0]).toEqual({ query: "запуск", project: "p1" });
  expect(screen.getByLabelText("Модель для ответа")).toHaveValue("second");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.messages[0]?.content).toMatch(/^Указания пользователя/);
  await waitFor(() => {
    expect(api.moveItems).toHaveBeenCalledOnce();
  });
  expect(api.moveItems.mock.calls[0]?.[1]).toBe("p1");
});

test("документы, загруженные для проекта, попадают в него", async () => {
  const fake = fakeApi([doc("d1")]);
  const { api, user } = setup(
    <DocumentsScreen
      config={CONFIG}
      onDirtyChange={ignore}
      documentId={null}
      questionId={null}
      visible
      deps={{ ...fake.api, streamChat: fakeStream().streamChat }}
    />,
  );
  await user.selectOptions(await screen.findByLabelText("Проект для новых"), "Сайт");
  await user.upload(screen.getByLabelText("Загрузить файлы"), [
    new File(["раз"], "a.md"),
    new File(["два"], "b.md"),
  ]);
  await waitFor(() => {
    expect(api.moveItems).toHaveBeenCalledTimes(2);
  });
  expect(api.moveItems.mock.calls[0]).toEqual([[{ kind: "document", id: "doc-1" }], "p1"]);
});
