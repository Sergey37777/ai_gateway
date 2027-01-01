import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ActionsProvider } from "../actions/ActionsProvider";
import type * as actionsApi from "../api/actions";
import { ApiError } from "../api/errors";
import type * as api from "../api/transcriptions";
import type { SpeakerData, Transcription, TranscriptionJob } from "../api/types";
import { fakeApi, fakeStream } from "../documents/fixtures";
import { job } from "./fixtures";
import { RecordScreen } from "./RecordScreen";

const RESULT: Transcription = {
  text: "Привет мир",
  language: "russian",
  duration: 2,
  segments: [{ id: 0, start: 0, end: 2, text: " Привет мир" }],
  words: [
    { word: " Привет", start: 0, end: 1 },
    { word: " мир", start: 1, end: 2 },
  ],
  speakers: null,
  revision: 0,
  edited: false,
  raw: "{}",
};

const EDITED: Transcription = {
  ...RESULT,
  text: "Привет Мир",
  segments: [{ id: 0, start: 0, end: 2, text: " Привет Мир" }],
  words: [
    { word: " Привет", start: 0, end: 1 },
    { word: " Мир", start: 1, end: 2 },
  ],
  revision: 1,
  edited: true,
};

type JobFn = (id: string) => Promise<TranscriptionJob>;

function deps(overrides: Record<string, unknown> = {}) {
  return {
    getTranscription: vi.fn<JobFn>(() => Promise.resolve(job())),
    getResult: vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(RESULT)),
    getPartial: vi.fn<typeof api.getPartial>(() => Promise.resolve([])),
    getAudio: vi.fn<(id: string) => Promise<Blob>>(() => Promise.resolve(new Blob(["opus"]))),
    cancelTranscription: vi.fn<JobFn>(() => Promise.resolve(job({ status: "cancelled" }))),
    retryTranscription: vi.fn<JobFn>(() => Promise.resolve(job({ status: "queued" }))),
    renameTranscription: vi.fn<(id: string, title: string) => Promise<TranscriptionJob>>(
      (_id, title) => Promise.resolve(job({ title })),
    ),
    deleteTranscription: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
    requestDiarization: vi.fn<(id: string, n: number | null) => Promise<TranscriptionJob>>(() =>
      Promise.resolve(job()),
    ),
    renameSpeakers: vi.fn<(id: string, names: Record<string, string>) => Promise<SpeakerData>>(() =>
      Promise.resolve({ model: "m", turns: [], names: {} }),
    ),
    clearSpeakers: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
    editResult: vi.fn<typeof api.editResult>(() => Promise.resolve(EDITED)),
    resetResult: vi.fn<typeof api.resetResult>(() => Promise.resolve({ ...RESULT, revision: 2 })),
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(d: ReturnType<typeof deps>, localFile: File | null = null) {
  const onDeleted = vi.fn<() => void>();
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(<RecordScreen id="job-1" localFile={localFile} onDeleted={onDeleted} deps={d} />);
  return { user, onDeleted };
}

/** Редкие действия записи — в «⋯». */
const openMenu = (user: { click: (element: Element) => Promise<void> }) =>
  user.click(screen.getByRole("button", { name: "Действия с записью" }));

test("готовая запись: текст, слова и плеер по аудио с сервера", async () => {
  const d = deps();
  setup(d);
  expect(await screen.findByText("мир")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Совещание" })).toBeInTheDocument();
  expect(document.querySelectorAll(".word")).toHaveLength(2);
  expect(d.getAudio).toHaveBeenCalledWith("job-1");
  expect(document.querySelector("audio")).not.toBeNull();
});

test("свежая загрузка играет локальный файл (видео)", async () => {
  const d = deps();
  setup(d, new File(["v"], "clip.mp4", { type: "video/mp4" }));
  await screen.findByText("мир");
  expect(d.getAudio).not.toHaveBeenCalled();
  expect(document.querySelector("video")).not.toBeNull();
});

test("идёт распознавание: ход, отмена, опрос до готовности", async () => {
  const d = deps({
    getTranscription: vi
      .fn<JobFn>()
      .mockResolvedValueOnce(job({ status: "running", progress: 0.42 }))
      .mockResolvedValueOnce(job({ status: "running", progress: 0.42 }))
      .mockResolvedValue(job()),
    // сервер останавливает выполняющуюся задачу асинхронно: в ответе она ещё running
    cancelTranscription: vi.fn<JobFn>(() =>
      Promise.resolve(job({ status: "running", progress: 0.42 })),
    ),
  });
  const { user } = setup(d);
  expect(await screen.findByText("Распознаётся — 42%")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(d.cancelTranscription).toHaveBeenCalledWith("job-1");
  await vi.advanceTimersByTimeAsync(2000);
  expect(await screen.findByText("мир")).toBeInTheDocument();
});

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

test("текст появляется по ходу распознавания и остаётся до готового результата", async () => {
  const lines = ["Раз", "Два", "Три"].map((text, id) => ({ id, start: id, end: id + 1, text }));
  const state = { job: job({ status: "running", progress: 0.1 }), ready: 2 };
  const audio: { send?: (blob: Blob) => void } = {};
  const d = deps({
    getTranscription: vi.fn<JobFn>(() => Promise.resolve(state.job)),
    getPartial: vi.fn<typeof api.getPartial>((_id, after) =>
      Promise.resolve(lines.slice(after, state.ready)),
    ),
    getAudio: vi.fn<(id: string) => Promise<Blob>>(
      () =>
        new Promise((resolve) => {
          audio.send = resolve;
        }),
    ),
  });
  setup(d);
  // сначала страница, потом часы: опрос заводится вместе с ней
  await screen.findByText(/^Распознаётся/);
  await tick(1500);
  expect(await screen.findByText("Два")).toBeInTheDocument();
  expect(screen.queryByText("Три")).not.toBeInTheDocument();
  state.ready = 3;
  await tick(1000);
  expect(await screen.findByText("Три")).toBeInTheDocument();
  // уже полученное заново не запрашивается и не повторяется
  expect(d.getPartial).toHaveBeenLastCalledWith("job-1", expect.any(Number));
  expect(d.getPartial.mock.calls.filter(([, after]) => after === 0)).toHaveLength(1);
  expect(screen.getAllByText("Раз")).toHaveLength(1);
  // готово, но аудио ещё качается — текст не мигает
  state.job = job();
  await tick(1500);
  expect(screen.getByText("Три")).toBeInTheDocument();
  audio.send?.(new Blob(["opus"]));
  expect(await screen.findByText("мир")).toBeInTheDocument();
  expect(screen.queryByText("Три")).not.toBeInTheDocument();
});

test("повторный запуск начинает текст сначала", async () => {
  const state = {
    job: job({ status: "running", started_at: "2026-11-04T18:02:01Z" }),
    text: "Старое",
  };
  const d = deps({
    getTranscription: vi.fn<JobFn>(() => Promise.resolve(state.job)),
    getPartial: vi.fn<typeof api.getPartial>((_id, after) =>
      Promise.resolve([{ id: 0, start: 0, end: 1, text: state.text }].slice(after)),
    ),
  });
  setup(d);
  // сначала страница, потом часы: опрос заводится вместе с ней
  await screen.findByText(/^Распознаётся/);
  await tick(1500);
  expect(await screen.findByText("Старое")).toBeInTheDocument();
  state.job = job({ status: "running", started_at: "2026-11-04T18:09:00Z" });
  state.text = "Новое";
  await tick(1000); // страница узнала о новом запуске
  await tick(1500);
  expect(await screen.findByText("Новое")).toBeInTheDocument();
  expect(screen.queryByText("Старое")).not.toBeInTheDocument();
});

test("ошибка: текст и «Повторить»", async () => {
  const d = deps({
    getTranscription: vi.fn<JobFn>(() =>
      Promise.resolve(
        job({
          status: "failed",
          retryable: true,
          error: { code: "model_unavailable", message: "Модели не хватило памяти" },
        }),
      ),
    ),
  });
  const { user } = setup(d);
  expect(await screen.findByRole("alert")).toHaveTextContent("Модели не хватило памяти");
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(d.retryTranscription).toHaveBeenCalledWith("job-1");
});

test("ошибка без возможности повтора — кнопки нет", async () => {
  const d = deps({
    getTranscription: vi.fn<JobFn>(() =>
      Promise.resolve(
        job({ status: "failed", error: { code: "invalid_audio", message: "Не аудио" } }),
      ),
    ),
  });
  setup(d);
  expect(await screen.findByRole("alert")).toHaveTextContent("Не аудио");
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
});

test("переименование: Enter сохраняет, Escape отменяет", async () => {
  const d = deps();
  const { user } = setup(d);
  await screen.findByText("мир");
  await openMenu(user);
  await user.click(screen.getByRole("button", { name: "Переименовать" }));
  const input = screen.getByRole("textbox", { name: "Название" });
  await user.clear(input);
  await user.type(input, "Планёрка{Enter}");
  expect(d.renameTranscription).toHaveBeenCalledWith("job-1", "Планёрка");
  expect(await screen.findByRole("heading", { name: "Планёрка" })).toBeInTheDocument();
  await openMenu(user);
  await user.click(screen.getByRole("button", { name: "Переименовать" }));
  await user.type(screen.getByRole("textbox", { name: "Название" }), "x{Escape}");
  expect(d.renameTranscription).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Планёрка" })).toBeInTheDocument();
});

test("удаление с подтверждением", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const d = deps();
  const { user, onDeleted } = setup(d);
  await screen.findByText("мир");
  await openMenu(user);
  await user.click(screen.getByRole("button", { name: "Удалить" }));
  expect(confirm).toHaveBeenCalled();
  expect(d.deleteTranscription).toHaveBeenCalledWith("job-1");
  expect(onDeleted).toHaveBeenCalled();
  confirm.mockRestore();
});

test("запись не найдена", async () => {
  const d = deps({
    getTranscription: vi.fn<JobFn>(() =>
      Promise.reject(new ApiError("Распознавание не найдено", 404, "transcription_not_found")),
    ),
  });
  setup(d);
  expect(await screen.findByText("Такой записи нет — возможно, её удалили")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Вся история" })).toHaveAttribute("href", "#history");
});

const SPEAKERS = {
  model: "speakers",
  turns: [
    { start: 0, end: 1, speaker: "S1" },
    { start: 1, end: 2, speaker: "S2" },
  ],
  names: {},
};

function setupDiarization(d: ReturnType<typeof deps>) {
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <RecordScreen
      id="job-1"
      localFile={null}
      onDeleted={vi.fn<() => void>()}
      diarization
      deps={d}
    />,
  );
  return user;
}

test("разметка не настроена — в меню её нет", async () => {
  const { user } = setup(deps());
  await screen.findByText("мир");
  await openMenu(user);
  expect(screen.getByRole("button", { name: "Переименовать" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Разметить спикеров" })).toBeNull();
});

test("разметка: запуск с числом спикеров, ход, готовый результат", async () => {
  const running = job({
    diarization: { status: "running", error: null, progress: 0.5, num_speakers: 3, speakers: null },
  });
  const done = job({
    diarization: { status: "done", error: null, progress: null, num_speakers: 3, speakers: 2 },
  });
  const d = deps({
    getTranscription: vi.fn<JobFn>().mockResolvedValueOnce(job()).mockResolvedValue(done),
    getResult: vi
      .fn<(id: string) => Promise<Transcription>>()
      .mockResolvedValueOnce(RESULT)
      .mockResolvedValue({ ...RESULT, speakers: SPEAKERS }),
    requestDiarization: vi.fn<(id: string, n: number | null) => Promise<TranscriptionJob>>(() =>
      Promise.resolve(running),
    ),
  });
  const user = setupDiarization(d);
  await screen.findByText("мир");
  await openMenu(user);
  await user.selectOptions(screen.getByLabelText("Спикеров"), "3");
  await user.click(screen.getByRole("button", { name: "Разметить спикеров" }));
  expect(d.requestDiarization).toHaveBeenCalledWith("job-1", 3);
  expect(await screen.findByText("Размечаем спикеров — 50%")).toBeInTheDocument();
  // опрос: разметка готова — результат перечитан, реплики со спикерами
  await vi.advanceTimersByTimeAsync(1100);
  expect(await screen.findByRole("region", { name: "Спикеры" })).toBeInTheDocument();
  expect(d.getResult).toHaveBeenCalledTimes(2);
  expect(d.getAudio).toHaveBeenCalledTimes(1);
  await openMenu(user);
  expect(screen.getByRole("button", { name: "Разметить заново" })).toBeInTheDocument();
});

test("разметка: ошибка с повтором и отмена", async () => {
  const failed = job({
    diarization: {
      status: "failed",
      error: { code: "diarization_failed", message: "не хватило памяти" },
      progress: null,
      num_speakers: null,
      speakers: null,
    },
  });
  const queued = job({
    diarization: { status: "queued", error: null, progress: 0, num_speakers: null, speakers: null },
  });
  const d = deps({
    getTranscription: vi.fn<JobFn>(() => Promise.resolve(failed)),
    requestDiarization: vi.fn<(id: string, n: number | null) => Promise<TranscriptionJob>>(() =>
      Promise.resolve(queued),
    ),
    cancelTranscription: vi.fn<JobFn>(() => Promise.resolve(job())),
  });
  const user = setupDiarization(d);
  expect(await screen.findByText(/не хватило памяти/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(d.requestDiarization).toHaveBeenCalledWith("job-1", null);
  expect(await screen.findByText("Разметка спикеров в очереди")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(d.cancelTranscription).toHaveBeenCalledWith("job-1");
});

test("разметка: переименование спикера и снятие разметки", async () => {
  const done = job({
    diarization: { status: "done", error: null, progress: null, num_speakers: null, speakers: 2 },
  });
  const d = deps({
    getTranscription: vi.fn<JobFn>().mockResolvedValueOnce(done).mockResolvedValue(job()),
    getResult: vi
      .fn<(id: string) => Promise<Transcription>>()
      .mockResolvedValueOnce({ ...RESULT, speakers: SPEAKERS })
      .mockResolvedValue(RESULT),
    renameSpeakers: vi.fn<(id: string, names: Record<string, string>) => Promise<SpeakerData>>(() =>
      Promise.resolve({ ...SPEAKERS, names: { S1: "Иван" } }),
    ),
    clearSpeakers: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const user = setupDiarization(d);
  await user.click(await screen.findByRole("button", { name: "Спикер 1" }));
  await user.type(screen.getByRole("textbox", { name: "Имя: Спикер 1" }), "Иван{Enter}");
  expect(d.renameSpeakers).toHaveBeenCalledWith("job-1", { S1: "Иван" });
  expect(await screen.findByRole("button", { name: "Иван" })).toBeInTheDocument();

  await openMenu(user);
  await user.click(screen.getByRole("button", { name: "Убрать разметку" }));
  expect(d.clearSpeakers).toHaveBeenCalledWith("job-1");
  await vi.waitFor(() => {
    expect(screen.queryByRole("region", { name: "Спикеры" })).toBeNull();
  });
});

test("переименование спикера перечитывает задачи записи", async () => {
  const speakers = { model: "m", turns: [{ start: 0, end: 2, speaker: "S1" }], names: {} };
  const d = deps({
    getResult: vi.fn<(id: string) => Promise<Transcription>>(() =>
      Promise.resolve({ ...RESULT, speakers }),
    ),
    renameSpeakers: vi.fn<(id: string, names: Record<string, string>) => Promise<SpeakerData>>(
      (_id, names) => Promise.resolve({ ...speakers, names }),
    ),
  });
  const getBoard = vi.fn<typeof actionsApi.getBoard>(() =>
    Promise.resolve({ items: [], records: [] }),
  );
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <ActionsProvider deps={{ getBoard }}>
      <RecordScreen
        id="job-1"
        localFile={null}
        onDeleted={() => undefined}
        chatModels={[{ id: "gemma", kind: "chat" }]}
        deps={d}
      />
    </ActionsProvider>,
  );
  await user.click(await screen.findByRole("radio", { name: "Задачи" }));
  expect(screen.getByRole("region", { name: "Задачи и решения" })).toBeVisible();
  expect(getBoard).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Спикер 1" }));
  await user.type(screen.getByRole("textbox", { name: "Имя: Спикер 1" }), "Иван{Enter}");
  await vi.waitFor(() => {
    expect(getBoard).toHaveBeenCalledTimes(2);
  });
});

test("правка строки и возврат исходного текста", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const d = deps();
  const { user } = setup(d);
  await screen.findByText("мир");
  await user.click(screen.getByRole("button", { name: "Править строку 00:00:00" }));
  const field = screen.getByRole("textbox", { name: "Текст строки 00:00:00" });
  await user.clear(field);
  await user.type(field, "Привет Мир{Enter}");
  expect(d.editResult).toHaveBeenCalledWith("job-1", { words: [0, 2] }, "Привет Мир", 0);
  expect(await screen.findByText("Мир")).toBeInTheDocument();
  expect(d.getAudio).toHaveBeenCalledTimes(1);

  const reset = async () => {
    await openMenu(user);
    await user.click(screen.getByRole("button", { name: "Вернуть исходный текст" }));
  };
  await reset();
  expect(d.resetResult).not.toHaveBeenCalled();
  await reset();
  expect(d.resetResult).toHaveBeenCalledWith("job-1", 1);
  expect(await screen.findByText("мир")).toBeInTheDocument();
  await openMenu(user);
  expect(screen.queryByRole("button", { name: "Вернуть исходный текст" })).toBeNull();
  confirm.mockRestore();
});

test("откат при чужой правке: сообщение и свежий текст", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const d = deps({
    getResult: vi
      .fn<(id: string) => Promise<Transcription>>()
      .mockResolvedValueOnce(EDITED)
      .mockResolvedValue({
        ...EDITED,
        segments: [{ id: 0, start: 0, end: 2, text: " Из другой вкладки" }],
        words: [],
        revision: 7,
      }),
    resetResult: vi.fn<typeof api.resetResult>(() =>
      Promise.reject(new ApiError("Запись изменена", 409, "transcription_conflict")),
    ),
  });
  const { user } = setup(d);
  await screen.findByText("Мир");
  await openMenu(user);
  await user.click(screen.getByRole("button", { name: "Вернуть исходный текст" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Запись изменена");
  expect(await screen.findByText("Из другой вкладки")).toBeInTheDocument();
});

test("вопросы к записи: карточка — только при чат-моделях; таймкод перематывает плеер", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const stream = fakeStream();
  const { api: questions } = fakeApi();
  const props = {
    id: "job-1",
    localFile: null,
    onDeleted: () => undefined,
    deps: deps(),
    questionDeps: { ...questions, streamChat: stream.streamChat },
  };
  const view = render(<RecordScreen {...props} />);
  await screen.findByText("мир");
  expect(screen.queryByRole("region", { name: "Спросить о записи" })).toBeNull();
  view.rerender(<RecordScreen {...props} chatModels={[{ id: "gemma", kind: "chat" }]} />);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await vi.waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  stream.call(0).push({ event: { type: "content", text: "Приветствие [00:01]" } });
  stream.call(0).push({ end: true });
  await user.click(await screen.findByRole("link", { name: "00:01" }));
  expect(document.querySelector("audio")?.currentTime).toBe(1);
  expect(play).toHaveBeenCalled();
  play.mockRestore();
});

test("запись открыта во время первой разметки — реплики появляются сами", async () => {
  const running = { status: "running", error: null, progress: 0.5, num_speakers: null } as const;
  const speakers = { model: "m", turns: [{ start: 0, end: 2, speaker: "S1" }], names: {} };
  const getTranscription = vi.fn<JobFn>(() =>
    Promise.resolve(job({ diarization: { ...running, speakers: null } })),
  );
  const getResult = vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(RESULT));
  render(
    <RecordScreen
      id="job-1"
      localFile={null}
      onDeleted={() => undefined}
      diarization
      deps={deps({ getTranscription, getResult })}
    />,
  );
  await screen.findByText("мир");
  await vi.advanceTimersByTimeAsync(2000);
  expect(getResult).toHaveBeenCalledTimes(1);
  getResult.mockResolvedValue({ ...RESULT, speakers });
  getTranscription.mockResolvedValue(
    job({ diarization: { ...running, status: "done", progress: null, speakers: 1 } }),
  );
  await vi.advanceTimersByTimeAsync(2000);
  expect(await screen.findByRole("region", { name: "Спикеры" })).toBeInTheDocument();
  expect(getResult).toHaveBeenCalledTimes(2);
});

const TWO_LINES: Transcription = {
  ...RESULT,
  text: "Привет Выкатываемся",
  duration: 20,
  segments: [
    { id: 0, start: 0, end: 10, text: " Привет" },
    { id: 1, start: 12, end: 20, text: " Выкатываемся" },
  ],
  words: [],
};

test.each([
  ["с аудио", true, 12],
  ["без аудио", false, 12],
  ["время в паузе — следующая строка", true, 11],
])("переход из поиска (%s): строка подсвечена, запись не играет", async (_name, audio, at) => {
  const scroll = vi.fn<(this: Element) => void>();
  const play = vi.fn<() => Promise<void>>(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  Element.prototype.scrollIntoView = scroll;
  const d = deps({
    getTranscription: vi.fn<JobFn>(() => Promise.resolve(job({ has_audio: audio }))),
    getResult: vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(TWO_LINES)),
  });
  render(
    <RecordScreen
      id="job-1"
      localFile={null}
      startAt={at}
      onDeleted={vi.fn<() => void>()}
      deps={d}
    />,
  );
  await screen.findByText("Выкатываемся");
  const active = document.querySelector(".segment-active");
  expect(active).toHaveTextContent("Выкатываемся");
  expect(scroll.mock.contexts).toEqual([active]);
  expect(document.querySelector("audio")?.currentTime).toBe(audio ? at : undefined);
  expect(play).not.toHaveBeenCalled();
});

test("пока правят строку, исходный текст не вернуть", async () => {
  const d = deps({
    getResult: vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(EDITED)),
  });
  const { user } = setup(d);
  await screen.findByText("Мир");
  await user.click(screen.getByRole("button", { name: "Править строку 00:00:00" }));
  await openMenu(user);
  expect(screen.getByRole("button", { name: "Вернуть исходный текст" })).toBeDisabled();
});

test("скачивание — в меню; пока запись распознаётся, меню нет", async () => {
  const d = deps({
    getTranscription: vi
      .fn<JobFn>()
      .mockResolvedValueOnce(job({ status: "running", progress: 0.1 }))
      .mockResolvedValue(job()),
  });
  const { user } = setup(d);
  await screen.findByText(/^Распознаётся/);
  expect(screen.queryByRole("button", { name: "Действия с записью" })).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  await screen.findByText("мир");
  await openMenu(user);
  for (const format of ["txt", "srt", "vtt", "json"]) {
    expect(screen.getByRole("button", { name: format })).toBeInTheDocument();
  }
});

test("узкий экран: таймкод из ответа открывает текст на нужной строке, вопрос не теряется", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const scroll = vi.fn<(this: Element) => void>();
  Element.prototype.scrollIntoView = scroll;
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const stream = fakeStream();
  const { api: questions } = fakeApi();
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <RecordScreen
      id="job-1"
      localFile={null}
      onDeleted={() => undefined}
      deps={deps({
        getResult: vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(TWO_LINES)),
      })}
      questionDeps={{ ...questions, streamChat: stream.streamChat }}
      chatModels={[{ id: "gemma", kind: "chat" }]}
    />,
  );
  const line = await screen.findByText("Выкатываемся");
  expect(line).toBeVisible();
  await user.click(screen.getByRole("radio", { name: "Вопросы" }));
  expect(line).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await vi.waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  stream.call(0).push({ event: { type: "content", text: "Решили [00:13]" } });
  stream.call(0).push({ end: true });
  const link = await screen.findByRole("link", { name: "00:13" });
  scroll.mockClear();
  await user.click(link);
  expect(line).toBeVisible();
  expect(scroll.mock.contexts).toEqual([line.closest(".segment-active")]);
  await user.click(screen.getByRole("radio", { name: "Вопросы" }));
  expect(screen.getByRole("link", { name: "00:13" })).toBeVisible();
});
