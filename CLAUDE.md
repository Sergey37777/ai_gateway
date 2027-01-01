# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Статус проекта

`ai_gateway` — локальный роутер моделей с **OpenAI-совместимым API**. Этапы 1 (шлюз + Whisper),
2 (Ollama + `/v1/chat/completions`) и 3 (Web UI на React в `web/`) готовы; пословные таймкоды в UI
(3.1), **этап 4** — фоновые задачи и история распознаваний в PostgreSQL, **этап 5** — диалоги
чата в истории — и **этап 6** — документы (чтение, правка, вопросы к модели); **6.1** — правка
документа моделью и загрузка архивов; **6.2** — загрузка PDF и DOCX (конвертация в Markdown); **6.3** — импорт диалогов из экспорта ChatGPT
и Claude; **этап 7** — разметка спикеров; **этап 8** — подсказка для Whisper и правка расшифровки; **этап 9** — конспект и вопросы по записи; **этап 12** — браузер моделей под свою видеокарту (сделан раньше 10 и 11); **этап 10** — подключение OpenCode к локальным моделям; **этап 13** — облачные модели через OpenRouter; **этап 11** — поиск по смыслу и вопросы ко всему архиву; **этап 14** — сторонние OpenAI-совместимые шлюзы; **этап 15** — архив для ИИ-агентов по MCP; **этап 16** — проекты; **этап 17** — задачи и решения из встреч; **этап 18** — база знаний; **этап 19** — поиск в интернете; **этап 20** — новая страница чата; **этап 21** — все страницы по её образцу. Спецификации —
`docs/superpowers/specs/2026-11-04-ai-gateway-stage{1,2,3,4}-design.md`, `…-word-timestamps-design.md`,
`2026-11-08-ai-gateway-stage5-design.md`, `2026-11-15-ai-gateway-stage6-documents-design.md`,
`2026-11-17-ai-gateway-stage6.1-edits-archives-design.md`, `2026-11-17-ai-gateway-stage6.2-pdf-docx-design.md` и
`2026-11-30-ai-gateway-stage6.3-chat-import-design.md`, `2026-12-21-ai-gateway-stage7-diarization-design.md`
(и прототип выбора движка `…-stage7-diarization-prototype-design.md`),
`2026-12-26-ai-gateway-stage8-hint-edit-design.md`,
`2026-12-26-ai-gateway-stage9-record-questions-design.md`,
`2026-12-26-ai-gateway-stage12-model-browser-design.md`, `2026-12-27-ai-gateway-stage13-cloud-design.md`, `2026-12-27-ai-gateway-stage11-semantic-search-design.md`, `2026-12-27-ai-gateway-stage14-custom-gateways-design.md`, `2026-12-27-ai-gateway-stage15-mcp-server-design.md`, `2026-12-31-ai-gateway-stage16-projects-design.md`, `2026-12-31-ai-gateway-stage17-actions-design.md`, `2027-01-01-ai-gateway-stage18-knowledge-design.md`, `2027-01-01-ai-gateway-stage19-web-search-design.md`, `2027-01-01-ai-gateway-stage20-chat-page-design.md`, `2027-01-02-ai-gateway-stage21-pages-design.md`; они источник истины по API, форматам ответов, кодам ошибок и тестам.
Если код расходится со спецификацией — сначала уточнить у пользователя, а не молча менять одно
под другое.

Roadmap (решения по будущим этапам — `docs/roadmap.md`). Не реализовывать функциональность следующих этапов без запроса.

Документация, комментарии и сообщения коммитов — на русском.

## Документация

- `docs/` **не в git** (в `.gitignore`), хранится только локально — не коммитить и не ссылаться
  на него в коде/README как на часть репозитория.
- Спеки итераций: `docs/superpowers/specs/`, планы: `docs/superpowers/plans/`.
  Прогресс отмечается чекбоксами в плане: выполненный шаг — `- [x]`.

## Окружения

- **Разработка:** macOS без GPU — сервис запускается вне Docker на CPU
  (`AIGW_DEVICE=cpu`, `AIGW_MODELS_FILE=models.dev.yaml` с моделями `tiny`/`base`).
- **Продакшн:** Windows + NVIDIA, Docker Desktop (WSL2), 16 ГБ VRAM, которые шлюз делит с Ollama.
  Отсюда `.gitattributes` с `eol=lf` — не ломать.

## Команды

Стек: Python 3.12 (`.python-version`, uv ставит его сам), uv, FastAPI, faster-whisper, loguru, pytest.
Зависимости — только через `uv add` / `uv add --dev`; `uv.lock` коммитится.

```bash
uv sync
uv run uvicorn ai_gateway.main:app --reload              # локальный запуск (CPU)
uv run pytest                                            # юнит- и API-тесты (без моделей и GPU)
uv run pytest tests/test_lifecycle.py::test_name         # один тест
uv run pytest -m postgres                                # хранилище/миграции на PostgreSQL (testcontainers)
uv run pytest -m integration                             # реальный whisper `tiny` на CPU + PostgreSQL + OpenAI SDK
docker compose -f compose.dev.yaml up -d                 # dev-PostgreSQL 17 на 127.0.0.1:55432 (для uvicorn и e2e)
uv run ruff check . && uv run ruff format .
uv run mypy                                              # strict, конфиг в pyproject.toml
docker compose up --build                                # на целевой машине с GPU
```

Web UI (`web/`, Node 26+, npm; зависимости — только `npm install` в `web/`, `package-lock.json` коммитится):

```bash
cd web && npm ci
npm run dev                  # Vite на :5173, /v1 /api /health /ui проксируются на шлюз :8000
npm test                     # Vitest + Testing Library (jsdom), без сети
npx vitest run src/chat      # часть тестов
npm run lint                 # oxlint --type-aware + prettier --check
npm run typecheck            # tsc -b (TypeScript 7)
npm run test:e2e             # Playwright: сборка + реальный шлюз на :8765 (CPU, лимит 1 МиБ, БД aigw_e2e в dev-PostgreSQL)
```

Резервная копия на Windows — `scripts/backup.ps1` (Windows PowerShell 5.1: файл с BOM, иначе кириллица ломается). Копия одна,
задача планировщика `ai_gateway backup`; перед обновлением — `-Force`. Каталог `secrets` в копию не входит.

## Архитектура

Путь запроса: `api/*` → `ModelRegistry.resolve()` (имя/алиас → `ModelSpec`, например
`whisper-1` → модель по умолчанию) → `ModelManager.acquire()` → бэкенд → `formatting.render()`.

- **`backends/`** — бэкенды реализуют протоколы из `backends/base.py`
  (`load`/`unload` + `transcribe`). Новый тип модели = новый класс + запись в `build_backend()`
  (`backends/__init__.py`) + расширение `ModelSpec.backend` + записи в `models.yaml`; существующий код при этом не меняется.
- **`lifecycle.py` / `ModelManager`** — единственное место, которое управляет VRAM:
  ленивая загрузка под per-model lock, `asyncio.Semaphore(max_concurrency)` на модель,
  фоновая выгрузка по TTL (`-1` — никогда, `0` — сразу после запроса). Счётчик `active`
  увеличивается до ожидания семафора, чтобы sweep не выгрузил модель из-под очереди.
  Часы инжектируются (`clock`) — тесты используют `FakeClock`, а не `sleep`.
- Блокирующие вызовы (`load`, `transcribe`) идут через `asyncio.to_thread` — event loop
  не блокировать.
- **Ollama (этап 2)** — отдельный процесс: нативная Ollama на хосте (compose ходит на
  `host.docker.internal`; контейнер — необязательный профиль `ollama`); её памятью управляет её `keep_alive`, шлюз
  не пытается учитывать VRAM между процессами.
- **Этап 4 — задачи и история:** `jobs.py` (`TranscriptionService.execute()` — единый исполнитель:
  фоновые задачи берёт `Worker` по одной FIFO, синхронный `/v1/audio/transcriptions` идёт сразу через
  `run_sync` под `asyncio.shield`), `store.py` (протокол `TranscriptionStore` + SQLAlchemy 2.0 async /
  psycopg 3; в тестах — `InMemoryTranscriptionStore`), `db/` (ORM, движок, миграции Alembic внутри
  пакета — применяются при старте), `files.py` (`AIGW_DATA_DIR`: `uploads/`, `audio/`),
  `backends/opus.py` (Opus/WebM для плеера). **Прогресс и флаг отмены — в памяти процесса**
  (`RunState`), не в БД. Бэкенд распознавания получает `TranscriptionHooks` (ход и остановка между
  сегментами, готовые сегменты — `on_segment`). Текст по ходу распознавания — тоже в `RunState`, отдаёт
  `/partial?after=N`, в UI — `history/LiveTranscript.tsx`; отменённое не сохраняется. Собственный API — `/api/transcriptions…`, не `/v1/`.
- **Этап 5 — диалоги чата:** генерация по-прежнему идёт из браузера через `/v1/chat/completions`;
  UI сохраняет диалог сам через `/api/conversations…`. `conversations.py` — протокол
  `ConversationStore` + SQLAlchemy (в тестах — `InMemoryConversationStore`); главная операция —
  `replace_tail` (замена сообщений с позиции `from` в одной транзакции, `SELECT … FOR UPDATE`,
  проверка `revision` → 409). Общее для хранилищ (сессия → 503, курсор) — `db/session.py`.
  В UI: `chat/persist.ts` (`planWrite` — что записать от снимка сохранённого),
  `chat/useConversationSaver.ts` (очередь записей по одной), `ConversationList`/`ChatBar`.
  Стрим ответа поверх reducer'а — `chat/useChatSession.ts` (общий для чата и вопросов к документу).
- **Этап 6 — документы:** `documents.py` — `DocumentStore` + SQLAlchemy (текст целиком в колонке
  `text`, запись `write_text` с `revision` → 409 `document_conflict`; в тестах —
  `InMemoryDocumentStore`, связанный с `InMemoryConversationStore`), роутер `/api/documents…`,
  лимит `AIGW_MAX_DOCUMENT_MB` (свой у охранника тела). Вопрос к документу — диалог этапа 5 с
  `document_id`/`quote`/`context` (каскад при удалении документа; без `?document=` список диалогов
  их не отдаёт). Контекст для модели собирает UI (`documents/context.ts`: весь документ или раздел
  вокруг выделения в бюджете 24 000 знаков) и хранит снимок в диалоге. UI — `web/src/documents/`
  (ленивый чанк): `DocumentView` (react-markdown + GFM + KaTeX + Mermaid по требованию +
  `rehype-sanitize`, смещения исходника `data-src-*`), `SourceEditor` (CodeMirror 6),
  `useDocumentSaver` (автосохранение), `QuestionPanel`/`QuestionThread`. Не называть файлы, которые
  отличаются от соседних только регистром (`Outline.tsx` vs `outline.ts`): на Mac это один файл.
- **Этап 6.1 — правки моделью и архивы (только UI):** модель по просьбе отвечает блоками
  `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` (инструкция — `EDIT_INSTRUCTIONS` в
  `documents/request.ts`); `documents/edits.ts` разбирает ответ, ищет фрагмент (точно, иначе
  построчно без учёта пробелов), применяет и вычисляет статус по тексту документа (не хранится);
  `EditableAnswer` рисует карточки с пословной разницей (`diff.ts`) через `renderAssistant` у
  `MessageList`. «Применить» идёт тем же путём, что ручная правка (`useDocumentSaver`). Архивы
  распаковывает браузер: `documents/archive.ts` (fflate для zip/gzip, свой разбор tar),
  `documents/importFiles.ts` создаёт документы по одному через `POST /api/documents`.
- **Этап 6.2 — PDF и DOCX (только UI):** при загрузке конвертируются в Markdown, оригинал не
  хранится (`filename` → `.md`). `documents/convert/` — ленивые чанки: `pdfLayout.ts` (чистая
  раскладка: колонки по пустой полосе, колонтитулы, абзацы, заголовки по кеглю/жирности),
  `pdf.ts` (pdf.js + worker из бандла, `fontExtraProperties` ради имён шрифтов), `docx.ts`
  (mammoth → hast → mdast → GFM; картинки выбрасываются, сноски → GFM). Подготовка любого файла —
  `prepareBytes` в `upload.ts` (и для архивов); лимит исходника — `MAX_ARCHIVE_MB`. Тесты с pdf.js —
  `// @vitest-environment node` и legacy-сборка; фикстуры собирает `convert/testFiles.ts`.
- **Этап 6.3 — импорт диалогов:** `POST /api/conversations` принимает `imported: {source, id,
  created_at, updated_at}` — исходные даты, пара `source + id` уникальна (`import_source`/`import_id`,
  повтор → 409 `conversation_exists`). Разбор — в UI, ленивый чанк `chat/import/`: `read.ts` (json
  или zip → только `conversations*.json`, формат по содержимому), `chatgpt.ts` (ветка дерева от
  `current_node`), `claude.ts`, `common.ts` (склейка подряд идущих ролей — Ollama требует
  чередования), `run.ts` (создание по одному: 409 — «уже были», сеть/5xx — остановка). Кнопка —
  `ImportButton` в боковой панели чата. Новый формат — новый разборщик, сервер не меняется.
  Поиск по сообщениям индексирует `left(text, 300000)` (предел `tsvector`).
- **Этап 7 — разметка спикеров:** модель разметки — `DiarizationSpec` в реестре (`backend:
  sherpa-onnx`, ключ `default_diarization`; нет ключа — разметка выключена), веса держит
  `ModelManager` наравне с Whisper (`registry.managed_specs()`), бэкенд — `backends/sherpa.py`
  (протокол `DiarizationBackend`, файлы моделей качает сам в `AIGW_MODELS_DIR`). Разметка — второй
  статус записи (`diarization_status`) и **отдельный шаг той же очереди**: `claim_work()` берёт
  самое раннее из «распознать» и «разметить готовую запись», `Worker` исполняет по одной; разметка
  читает сохранённый Opus, поэтому текст сохраняется до неё и старые записи тоже размечаются.
  Метки `S1…Sn` и имена — `diarization.py`, хранятся в `transcription_results.speakers`. В UI
  слова совмещаются с репликами разметки на клиенте (`transcribe/speakers.ts`), реплики —
  `UtteranceRow`, легенда с переименованием — `SpeakerLegend`, управление — `history/Diarization.tsx`.
  Прототип выбора движка — отдельный uv-проект `prototypes/diarization/` (не часть шлюза).
- **Этап 8 — подсказка и правка расшифровки:** `hotwords` (форма `POST /api/transcriptions`, до 400
  знаков) → `TranscriptionOptions.hotwords`; с подсказкой `backends/whisper.py` выключает
  `condition_on_previous_text`, иначе теряются куски речи. Не обрамлять подсказку («Glossary: …», точка
  в конце): Whisper чаще пропускает начало записи. Правка строки — `edits.py` (чистое слияние по
  словам: нетронутые слова сохраняют время, новые остаются в сегменте заменённых), в хранилище —
  `edit_result`/`reset_result` под `SELECT … FOR UPDATE`, `revision` → 409 `transcription_conflict`,
  распознанный текст — в `transcription_results.original` (NULL — не правили). Адрес строки —
  полуинтервал слов, у записи без слов — `id` сегмента. В UI: `transcribe/useLineEditor.ts` (одна
  открытая строка, переход с сохранением), `LineEditor`, `lines.ts`, `storedHint.ts`.
  `AIGW_TEST_DATABASE_URL` — готовая пустая БД для `-m postgres` вместо testcontainers.
- **Этап 9 — вопросы к записи:** конспект и вопросы — диалог этапа 5 с `transcription_id` и `context`
  (без `quote`; каскад при удалении записи; `?transcription=` в списке). UI — `web/src/record/`:
  `context.ts` (строки `[ММ:СС] Имя: текст`, бюджет по `models[].context_length` из `/ui/config`),
  `request.ts` (промпт; длинная запись → заметки модели по частям, `prepareContext`), `timecodes.ts`
  (`[12:34]` → ссылка `#t=754`), `RecordQuestions`/`RecordThread`. `context_length` в `models.yaml` —
  окно, с которым Ollama реально запускает модель (`OLLAMA_CONTEXT_LENGTH`): шлюз его не задаёт, а
  лишнее Ollama отбрасывает молча. Формат ответа описан в системном промпте, вопрос хранится коротким.
- **Этап 12 — браузер моделей:** чистые модули `gguf.py` (метаданные из первых 256 КиБ файла) и
  `memory.py` (оценка видеопамяти: KV по слоям, скользящее окно, гибриды, циклы — коэффициенты сверены
  с замерами в `tests/test_memory.py`, занижать нельзя); `hub.py` — каталог Hugging Face и реестр Ollama
  (адреса только через `parse_source`), `gpu.py` — `nvidia-smi` и фон без моделей,
  `backends/ollama_admin.py` — pull/create/delete/замер, `installed.py` — таблица `installed_models`,
  `installer.py` — очередь установок (ход в памяти процесса). Установленная модель — производная
  `aigw/<имя>` с `num_ctx`: `/v1/chat/completions` Ollama окно не принимает. Реестр дополняется на ходу
  (`ModelRegistry.add_chat`), модели из `models.yaml` не меняются. `ollama pull` 0.40.13 спотыкается на
  мелких файлах HF (`no Location header`) — тогда модель собирается из `files`. `size_vram` из `/api/ps`
  неверен — мерить только `nvidia-smi`. UI — `web/src/models/` (ленивый чанк), выбор варианта — `fit.ts`.
- **Этап 10 — ИИ-агенты (только UI):** OpenCode ходит в обычный `/v1/chat/completions`, сервер не менялся.
  Вкладка «Подключение» — `web/src/connect/`: `ConnectScreen` (инструкция), `ConfigBlock`, `opencode.ts`
  (конфиг в формате OpenCode v1 — v2 его тоже читает; проверено на 1.19.5 и 2.6.7). Настоящий ключ в
  конфиг не подставлять, только `{env:AIGW_API_KEY}`. Уровни рассуждений — `variants` модели (без них OpenCode
  молча теряет выбранный уровень); у переключателя — `on`/`off`. Агенту нужно окно от 64k. Проверяется только
  OpenCode (решение пользователя); `/v1/messages` и `/v1/responses` не реализованы.
- **Этап 13 — облачные модели:** `CloudSpec` в реестре (только из UI, не из `models.yaml`), `cloud.py` —
  `CloudService`: ключ и предел трат в `AIGW_DATA_DIR/secrets/cloud.json` (0600; не в БД, не в ответах и
  логах, не в резервных копиях), модели — таблица `cloud_models`, расход — `usage_monthly` ключа плюс
  `usage.cost` ответов. `backends/openrouter.py` и `ollama.py` — наследники `OpenAiProxy`
  (`openai_proxy.py`). 401 провайдера отдаётся как 502 `cloud_key_rejected`: 401 значит ключ шлюза.
  Поля, подменяющие модель или приватность, из запроса убираются. Облачная модель не выбирается сама, пока
  есть локальная (`questionSettings`, `agentModel`, порядок в `/ui/config`), и подписана «облако»
  (`web/src/cloud/label.ts`). UI — `web/src/cloud/`. Уровни рассуждений — `reasoning.py`, из каталога
  (`parse_reasoning`; обновляются в фоне при старте): `efforts` в `/ui/config` нет — неизвестны (общий список),
  пусто — выбирать нечего. Неподходящий уровень UI не отправляет — `chat/effort.ts`, сверка в `useChatSession`;
  выбор на всех экранах — `chat/EffortField.tsx`. У локальных уровни сообщает Ollama (`thinking` в `/api/show`) —
  `local_efforts.py`, в памяти; у gemma4 это переключатель, по умолчанию включён, любой уровень = «включить».
- **Этап 11 — поиск по смыслу:** `EmbeddingSpec` в реестре (`backend: ollama-embedding`, ключ
  `default_embedding`; нет ключа — только слова), `backends/ollama_embed.py` (нативный `/api/embed`:
  `truncate: false` — иначе Ollama режет текст молча, `num_gpu: 0` — на процессоре), `/v1/embeddings`.
  Пакет `search/`: `chunks.py` (фрагменты ~1000 знаков, смещения — UTF-16, как в JS), `utterances.py`
  (порт `transcribe/speakers.ts`; общие примеры — `web/src/transcribe/utterances.fixture.json`), `store.py`
  (таблицы `search_sources`/`search_chunks`, отпечатки источников), `indexer.py` (фон, по одному
  источнику; вызовов из мест записи нет — изменения находит сверка), `vectors.py` (матрица numpy в памяти,
  векторы в `bytea`, без pgvector), `ranking.py` (RRF; вес слов 2 до двух слов в запросе, иначе 0,1 —
  подобрано замером, равные веса портят вопросы), `service.py`. Менять правила деления — поднимать
  `INDEX_VERSION`. Тексты вопросов и фрагментов в журнал не писать. Ответ по архиву — диалог с `sources` и
  `context`; источник удалён — ответ остаётся (`deleted`). UI — `web/src/search/`; общий диалог под
  вопросом (записи и архива) — `chat/AnswerThread.tsx`; место находки в адресе — `?t=`, `?at=`, `?m=`
  (`route.ts`, `hitHash`).
- **Этап 14 — другие шлюзы:** `GatewaySpec` в реестре (только из UI), `gateways.py` — `GatewayService` рядом с
  `CloudService` (OpenRouter не касается): адреса и модели — таблицы `gateways`/`gateway_models`, ключи — `AIGW_DATA_DIR/secrets/gateways.json`
  вместе с адресом, для которого введены (адрес другой — ключ не отправляется). `backends/custom.py` — наследник
  `OpenAiProxy`: `candidate_urls` (разбор ссылки), вырезание ключа из ошибок, пустой поток — ошибка. Траты не
  учитываются (решение пользователя), фоновых запросов к шлюзам нет. В `/ui/config` — `cloud: true` и `provider`.
  Секреты пишет `private_file.py`. UI — `web/src/gateways/`; подпись модели — только через `useModelLabel` (`cloud/label.ts`).
- **Этап 15 — архив для агентов (MCP):** `/mcp` на официальном SDK `mcp` (`agents/server.py`: без сессий, ответ JSON,
  GET → 405, запрос с `Origin` → 403, `log_level=None` — иначе SDK включает журнал INFO на весь процесс). Инструменты
  (`agents/tools.py`, только чтение) о протоколе не знают; чтение по частям — чистые функции `agents/text.py`. Открыто
  лишь отмеченное: таблица `agent_access` отдельно от материалов (отметка не меняет `revision`/`updated_at`), отбор —
  параметр `sources` у поиска, **до** ранжирования. Вопросы к записям, документам и архиву не открываются: они
  пересказывают источник. UI — `web/src/connect/` (`ArchiveGuide`, `mcpClients.ts` — настройки программ, `AgentAccess` —
  переключатель на материале). Агента проверять только в OpenCode (решение пользователя).
- **Этап 16 — проекты:** `projects.py` (`ProjectStore`), `/api/projects…`; таблицы `projects` и `project_items` отдельно
  от материалов (как `agent_access`), уникальная ссылка = один проект на материал. Вопросы к записи и документу
  отдельно не переносятся — идут за источником. Поиск в проекте — тот же параметр `sources`, до ранжирования. UI —
  `web/src/projects/`: `ProjectsProvider` держит список со ссылками (карта «материал → проект» — `projectOf`),
  `targets` — проект для новых материалов каждого вида, `ProjectField` — выбор на материале. Указания добавляет одно
  место — `useChatSession` (`withInstructions`), в диалоге они не хранятся; термины — `hint.ts`; модель —
  `useQuestionSettings(…, preferred)`. Проектов нет — выбора нигде не видно.
- **Этап 17 — задачи и решения:** `actions.py` (`ActionStore`), `/api/actions…`; пункт `action_items` принадлежит либо
  записи, либо проекту (добавлен вручную или запись удалена): проект пункта записи — проект самой записи. Удаление записи
  отдаёт принятое её проекту (`leave_to_project` в `store.delete`). Ищет модель из браузера: `web/src/actions/extract.ts`
  (промпт проверен на gemma4, рассуждения выключены; негодный или обрезанный ответ — `ExtractError`, а не «задач нет»),
  `ActionsProvider` — поиск над вкладками, по одной записи, каждая сохраняется сразу (`PUT …/scans/{запись}` только
  добавляет). Часть записи местная модель читает дважды: формулировка `AGAIN` подобрана замером, облачная — один раз (деньги). В список — только после «Принять»; повторы узнаёт `similar.ts` по основам слов (пороги подобраны на встречах,
  распознанных дважды), а сказанное другими словами — `meaning.ts` (эмбеддинги, только у пунктов в пределах 20 с: один смысл
  без времени повторы не отличает), поэтому найденное моделью не удаляется, а хранится отклонённым. Список — `ActionBoard`.
- **Этап 18 — база знаний:** `knowledge.py` (поля страницы, пределы, `render`, `KnowledgeStore`), таблицы страниц, версий и
  предложений. Агент пишет только предложения (`agents/knowledge.py`: `search_knowledge`, `read_solution`, `save_solution`,
  `update_solution`), принимает пользователь через `/api/knowledge`; до принятия страница агентам не видна и неотличима от
  несуществующей. Предложение-дополнение хранит только изменённые поля и накладывается на нынешнюю страницу (`merge`);
  принимается показанный текст с `revision` страницы → 409 `knowledge_conflict`. Принятая страница — четвёртый вид
  источника поиска (`SourceKind`); `MaterialKind` — прежние три: в `project_items` и `agent_access` страниц нет, проект — поле
  страницы, открыта она всем агентам. Поиск для агента — `search/pages.py`. `secrets_check.py` только предупреждает. Тексты
  и названия в журнал не писать. UI — `web/src/knowledge/`: поля и пределы — `sections.ts` (менять вместе с `knowledge.py`),
  черновики держит `KnowledgeScreen`; указания агенту — `connect/KnowledgeStep.tsx`. Проверять в OpenCode и Claude Code.
- **Этап 19 — поиск в интернете:** пакет `web_search/`: `searx.py` (SearXNG, контейнер в compose, `AIGW_SEARCH_URL`; пусто —
  поиска нигде не видно), `fetch.py` (только внешние IPv4, проверка на каждом перенаправлении, соединение с проверенным
  адресом; исключения — `AIGW_SEARCH_ALLOWED_NETWORKS`), `extract.py` (trafilatura, куски под запрос; дата — только явная),
  `service.py` (до 4 запросов и 7 страниц, за неоткрывшейся — следующая; 7 подобрано замером: на 10 gemma4 чаще ставит
  неверные номера), `access.py` (выключатель `search_web` для агентов, по умолчанию закрыт). `/api/web…`; источники ответа —
  `conversation_messages.web`, `web_search` в настройках диалога. Ищет портал, а не модель: `web/src/chat/web/` — `query.ts`
  (запрос составляет выбранная модель), `lookup.ts` (шаги до стрима, вызывает `useChatSession`), `request.ts` (страницы — в
  сообщении пользователя, после них напоминание: без него gemma4 выполняла указания со страницы). Ссылки не на
  источники в таком ответе не нажимаются, картинки в `chat/Markdown` не загружаются — так из диалога не утечёт текст.
  Запросы и адреса в журнал не писать (у контейнера `searxng` журнал выключен). Под браузер не маскироваться.
- **Этап 20 — страница чата:** варианты сообщений — поле `variants: {index, others}` (`conversation_messages.variants`) у
  сообщения, где разговор разошёлся: показанная ветка — обычный список, `others` — скрытые продолжения целиком, рекурсивно.
  Поиск, индекс, агенты и `message_count` о вариантах не знают. Переключение — действие `variant` в `chat/state.ts`, пишется
  обычным `replace_tail`. Вкладка чата занимает окно целиком (`.app-chat`), прокручивается только `.chat-scroll`; всё
  временное (ошибки, пометки) — над полем ввода. Черновики — `chat/drafts.ts` (текст в `localStorage`, картинки в памяти);
  `key` у `Composer` меняется только при открытии диалога, не при его создании. Меню и окно — `components/Menu.tsx`,
  `components/Dialog.tsx`, значки — `components/Icon.tsx`. `Message`, `MessageList` и `Composer` общие с вопросами к записи,
  документу и архиву — менять, проверяя все четыре экрана.
- **Этап 21 — страницы (только UI):** общие части — `components/`: `Nav` (вкладки; уже 1000 px — список под кнопкой),
  `PageBar` (назад, название, частые действия, «⋯» с редкими; удаление — последним), `Parts` (части страницы: в одной
  колонке — по одной, в двух — рядом, уже 1100 px — по одной; смонтированы все, поэтому набранное и плеер переживают
  переключение), `Segments` (выбор одного из нескольких). Новую страницу собирать из них, а не из своих кнопок. Высота шапки —
  `--header`, от неё всё закреплённое; размытие шапки — на `::before`: `backdrop-filter` на ней самой привязал бы к ней
  `fixed`-лист меню. Запись: `TranscriptView` — одна расшифровка (реплики, сегменты, сплошной текст), переход к месту из
  ответа — `seekRef` (открывает часть «Текст», прокручивает и перематывает). `.chat-sidebar`/`.chat-list` общие у чата и документов.
- **`errors.py`** — все ошибки отдаются в формате OpenAI `{"error": {message, type, param, code}}`
  через `GatewayError`; OOM/ошибка загрузки модели → 503 `model_unavailable` + `Retry-After`.
- Конфигурация: env с префиксом `AIGW_` (`config.py`, pydantic-settings) + реестр моделей
  `models.yaml`, который валидируется при старте.
- **Web UI** — SPA из `web/dist` (`AIGW_WEB_DIR`), монтируется в `web.py` на `/` **после** всех
  роутеров; нет каталога — UI не раздаётся. UI берёт лимит, модели и языки из `GET /ui/config`
  (без авторизации), распознаёт через XHR (ради прогресса загрузки), чатится через npm `openai`.
  Видео больше `AIGW_MAX_UPLOAD_MB` браузер режет сам (ffmpeg.wasm, WORKERFS, `-c copy` → `.mka`).
  Логика UI — в чистых модулях (`plan`, `exports`, `state`, `request`…), компоненты только связывают
  её с DOM; API в компонентах подменяется через проп `deps`.

## Стиль

- Python: type hints везде, `mypy --strict` для всех модулей `src/`, без `Any` без причины
  (если нужен — комментарий почему). Библиотеки без стабов (`faster_whisper`, `ctranslate2`, `av`)
  изолированы в `backends/` — типизированные обёртки, наружу их типы не протекают.
- TypeScript (UI): `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`, без `any`;
  JSON разбирается через type guard (`api/json.ts`), а не `as`. Линтер — oxlint с type-aware
  правилами (typescript-eslint не поддерживает TS 7).
- UI по LAN открывается по `http` (не secure context): без `crypto.randomUUID`, `navigator.clipboard`
  только с fallback, микрофон — только на `localhost`/`https`.

## Важные ограничения

- uvicorn запускается **строго с одним воркером** — каждый воркер грузил бы свою копию модели в VRAM
  (и воркер очереди, прогресс задач живут в этом же процессе).
- PostgreSQL на Mac — только в контейнере (`postgres:17-alpine`, уже скачан); перед скачиванием
  новых Docker-образов проверять `docker images`.
- Docker-образ основан на `nvidia/cuda:12.x-cudnn-runtime-ubuntu24.04`: CTranslate2 требует
  CUDA 12 + cuDNN 9. torch в зависимостях не нужен.
- Совместимость с OpenAI SDK — ключевое требование: интеграционный тест ходит через `AsyncOpenAI`.
