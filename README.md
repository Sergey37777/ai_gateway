# ai_gateway

Локальный роутер моделей с **OpenAI-совместимым API**. Этап 1 — распознавание речи на
[faster-whisper](https://github.com/SYSTRAN/faster-whisper): модели загружаются в память по
первому запросу и выгружаются после TTL простоя, поэтому VRAM свободна, пока шлюз не нужен.
Этап 2 — чат с LLM через [Ollama](https://ollama.com) (`/v1/chat/completions`, SSE-стриминг,
tool calling, картинки, рассуждения модели); память Ollama управляется её собственным `keep_alive`.
Этап 3 — Web UI на `http://<host>:8000/`: распознавание файлов (аудио и видео, в том числе на
гигабайты), записи с микрофона и чат с LLM. Этап 4 — фоновые задачи и история распознаваний в
PostgreSQL: длинную запись можно отправить и закрыть вкладку, расшифровка с аудио (Opus) и поиском
останется в истории. Этап 5 — диалоги чата тоже сохраняются: список с поиском во вкладке «Чат»,
к любому диалогу можно вернуться (в том числе с другого устройства) и продолжить его.

## Эндпоинты

| Метод и путь | Назначение |
|---|---|
| `POST /v1/audio/transcriptions` | распознавание (multipart: `file`, `model`, `language`, `prompt`, `temperature`, `response_format`, `timestamp_granularities[]`) |
| `POST /v1/chat/completions` | чат (JSON по схеме OpenAI; `stream: true` — SSE); модели с `backend: ollama` |
| `POST /v1/embeddings` | эмбеддинги (JSON по схеме OpenAI: `input` — строка или до 256 строк, `encoding_format` — `float` или `base64`); модели с `backend: ollama-embedding` |
| `GET /v1/models` | модели и алиасы из реестра |
| `GET /health` | состояние сервиса и моделей, `"ollama": "ok" \| "unavailable"` (без авторизации) |
| `GET /ui/config` | настройки для Web UI: лимит загрузки, модели с типом, языки, нужен ли ключ (без авторизации) |
| `GET /` | Web UI (статика из `AIGW_WEB_DIR`, если каталог есть) |
| `POST /api/transcriptions` | фоновое распознавание (multipart: `file`, `model`, `language`, `prompt`, `temperature`, `title`; `hotwords` — подсказка, до 400 символов; `diarize`, `num_speakers` — разметка спикеров) → 202 |
| `GET /api/transcriptions` | история: `q` (поиск по словоформам), `status`, `limit` (≤ 100), `before` (курсор `next`) |
| `GET /api/transcriptions/{id}` | статус, `progress`, `queue_position`, ошибка, `diarization` (состояние разметки) |
| `GET /api/transcriptions/{id}/partial` | текст, распознанный к этому моменту: `segments`; `after` — сколько сегментов уже получено |
| `GET /api/transcriptions/{id}/result` | результат, `format=verbose_json` (по умолчанию, с `speakers`, если есть разметка, и состоянием правки `revision`, `edited`) / `json` / `text` / `srt` / `vtt` |
| `PATCH /api/transcriptions/{id}/result` | правка строки: `{"revision": n, "words": [from, to], "text": "…"}` (слова `from…to-1`); у записи без слов — `"segment": id` вместо `words`; пустой `text` удаляет строку |
| `POST /api/transcriptions/{id}/result/reset` | возврат к распознанному тексту: `{"revision": n}` |
| `GET /api/transcriptions/{id}/audio` | аудио записи (Opus/WebM, поддерживает `Range`) |
| `PATCH /api/transcriptions/{id}` | переименование: `{"title": "…"}` |
| `POST /api/transcriptions/{id}/cancel` · `/retry` | отмена (в очереди или во время работы; у готовой записи — её разметки) · повтор упавшей |
| `POST /api/transcriptions/{id}/diarize` | разметка спикеров готовой записи (или заново): `{"num_speakers": n \| null}` → 202 |
| `PATCH` · `DELETE /api/transcriptions/{id}/speakers` | имена спикеров `{"names": {"S1": "Иван"}}` · убрать разметку |
| `DELETE /api/transcriptions/{id}` | удаление записи вместе с аудио |
| `POST /api/conversations` | новый диалог чата: `{title, settings, messages}` → 201; вопрос к записи — ещё `transcription: {id, context}` |
| `GET /api/conversations` | диалоги: `q` (поиск по названию и сообщениям), `limit` (≤ 100), `before` (курсор `next`) |
| `GET /api/conversations/{id}` | диалог с настройками и сообщениями (картинки — data URL) |
| `PATCH /api/conversations/{id}` | название и/или настройки: `{"title"?, "settings"?}` |
| `PUT /api/conversations/{id}/messages?from=N` | замена сообщений с позиции N: `{revision, messages}`; чужой `revision` → 409 |
| `DELETE /api/conversations/{id}` | удаление диалога |
| `POST /api/documents` | новый документ: `{title, filename, format, text}` (`format` — `markdown` или `text`) → 201 |
| `GET /api/documents` | документы без текста: `q` (поиск по названию и тексту), `limit` (≤ 100), `before` (курсор `next`) |
| `GET /api/documents/{id}` | документ с текстом и числом вопросов |
| `PATCH /api/documents/{id}` | переименование: `{"title": "…"}` (имя файла — название + прежнее расширение) |
| `PUT /api/documents/{id}/text` | запись текста: `{revision, text}`; чужой `revision` → 409 |
| `DELETE /api/documents/{id}` | удаление документа вместе с вопросами к нему |
| `GET` · `POST /api/gateways` | сторонние шлюзы с моделями · подключить: `{name, url, key?}` → 201 |
| `PATCH` · `DELETE /api/gateways/{id}` | правка (новый адрес — только вместе с ключом) · удаление вместе с моделями |
| `GET /api/gateways/{id}/catalog` | модели шлюза; `listed: false` — списка он не отдаёт |
| `POST /api/gateways/{id}/models` | добавить модель: `{model, name, context_length}` → 201 |
| `POST /api/gateways/models/{name}/check` · `DELETE /api/gateways/models/{name}` | один короткий запрос к модели · убрать её |
| `GET` · `PUT /api/agents/materials` | что открыто ИИ-агентам · открыть или закрыть: `{items: [{kind, id}], allowed}` |
| `POST /mcp` | MCP-сервер для агентов: архив (только чтение) и база знаний (запись — через подтверждение) |
| `GET /api/knowledge` | база знаний: принятые страницы и предложения, которые ждут подтверждения |
| `GET` · `PUT` · `DELETE /api/knowledge/pages/{id}` | страница с версиями · исправить: `{revision, title, sections}` · удалить |
| `GET /api/knowledge/pages/{id}/versions/{n}` · `POST …/restore` | текст версии · вернуть её: `{revision, version}` |
| `PUT /api/knowledge/pages/{id}/project` | проект страницы: `{project}`; `null` — убрать |
| `GET` · `DELETE /api/knowledge/proposals/{id}` | предложение агента · отклонить (удаляется совсем) |
| `POST /api/knowledge/proposals/{id}/accept` | принять показанный текст: `{revision, title, sections, project?}`; страница изменилась → 409 |
| `GET` · `POST /api/projects` | проекты со ссылками на материалы · создать: `{name, hint?, instructions?, model?}` |
| `PATCH` · `DELETE /api/projects/{id}` | изменить те же поля · удалить (материалы остаются) |
| `GET` · `PUT /api/projects/materials` | все материалы и их проекты · перенести: `{items: [{kind, id}], project: id \| null}` |
| `GET /api/actions?project=` · `?transcription=` | задачи и решения проекта или записи и когда записи просмотрены |
| `POST /api/actions` · `PATCH` · `DELETE /api/actions/{id}` | добавить · изменить (`status`: `proposed`, `open`, `done`, `rejected`) · удалить |
| `PATCH /api/actions` | принять или отклонить сразу несколько: `{items: [id], status}` |
| `PUT /api/actions/scans/{запись}` | сохранить найденное в записи: `{items: [{kind, text, owner, due, start}]}` |
| `POST /api/search` | поиск по записям, документам и диалогам: `{query, kinds?, limit?, project?}` (`kinds` — `transcription`, `document`, `conversation`) |
| `GET /api/search/status` | модель поиска, сколько проиндексировано и что не удалось |

`response_format`: `json` (по умолчанию), `text`, `verbose_json`, `srt`, `vtt`.
`timestamp_granularities[]=word` добавляет `words` в `verbose_json`.
Ошибки — в формате OpenAI: `{"error": {"message", "type", "param", "code"}}`;
нехватка памяти или ошибка загрузки модели — `503 model_unavailable` с заголовком `Retry-After: 30`;
недоступна PostgreSQL — `503 database_unavailable` (`Retry-After: 5`).

Каждое распознавание — и из UI, и через `/v1/audio/transcriptions` (OpenAI SDK) — сохраняется в
историю (у вызовов SDK — пометка `source: "api"`, слова — только если их запросили). `/api/*` —
собственный API шлюза, ключ `AIGW_API_KEY` нужен и для него. Фоновые задачи выполняются по одной;
после перезапуска шлюза прерванная задача распознаётся заново.

Подсказка `hotwords` — имена и термины через запятую: Whisper держит их в виду на всей записи
(`prompt` действует только на её начало). Перечисляйте только то, что легко спутать. Если запись
**начинается** ровно с этих слов, Whisper может счесть их уже сказанными и пропустить: у
`large-v3-turbo` на пробах такого не было, у `tiny` и `base` — было.

Правка расшифровки меняет слова, сегменты, экспорт и поиск; нетронутые слова сохраняют точное время,
новые делят время заменённых. Распознанный текст хранится, пока запись исправлена. Ошибки:
`transcription_conflict` (409) — строку исправили в другом месте, `transcription_not_ready` (409),
`invalid_state` (409) — возвращать нечего.

Диалоги чата сохраняет Web UI (`/api/conversations…`): вопрос — сразу при отправке, ответ — когда
он готов или остановлен; вызовы `/v1/chat/completions` из SDK в историю **не** попадают. Если
закрыть вкладку посреди ответа, сохранится только вопрос — ответ можно перегенерировать. Настройки
чата (модель, системный промпт, температура…) — часть диалога. Запись из двух вкладок защищена
счётчиком `revision`: опоздавшая получает `409 conversation_conflict` и предлагает перечитать
диалог. Ошибки: `conversation_not_found` (404), `conversation_conflict` (409),
`request_too_large` (413, тело больше `AIGW_MAX_UPLOAD_MB` — например, много картинок).

Документы (`/api/documents…`) — текст Markdown или обычный, до `AIGW_MAX_DOCUMENT_MB` (5 МБ).
Файл читает и декодирует браузер (только UTF-8), он же скачивает документ обратно. Правка
сохраняется целиком с проверкой `revision`: `409 document_conflict`, если документ изменили в
другом месте; `404 document_not_found`; `413 request_too_large` (`param: "text"`) — текст больше
лимита. Вопросы к документу — обычные диалоги с полем `document: {id, quote, context}` при создании
(`quote` — выделенный фрагмент, `context` — часть документа, которую видит модель); список
`GET /api/conversations` без параметра их не показывает, `?document=<id>` — показывает только их.

Вопросы к записи (конспект — тоже вопрос) устроены так же: `transcription: {id, context}`, где
`context` — расшифровка с таймкодами или заметки модели по длинной записи; фильтр —
`?transcription=<id>`. Удаление записи удаляет и вопросы к ней.

Поиск (`/api/search`) сравнивает смысл вопроса и фрагментов (эмбеддинги) и отдельно ищет слова. Запрос
до двух слов — имя, термин, код — больше доверяет словам, длиннее — смыслу; если по смыслу близкого нет,
вопрос возвращает пустой список. `mode: "words"` в ответе — модель поиска не участвовала. Индекс
обновляет фоновая задача: запись — примерно через полминуты после распознавания, документ и диалог —
через минуту после последней правки; пока идёт распознавание, индексация ждёт. Векторы лежат в той же
PostgreSQL. Ответы модели по архиву — диалоги с полем `search: {context, sources}`; фильтр —
`?search=true`. Удаление источника такой ответ не удаляет: цитата остаётся, `deleted: true`.

### Модели

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/gpu` | видеокарта, память системы и запас под распознавание |
| GET | `/api/catalog?q=&all=` | чат-модели GGUF с Hugging Face; `all=true` — все авторы |
| GET | `/api/catalog/model?source=` | варианты модели и память контекста по размерам окна |
| GET | `/api/models` | установленные модели, идущие установки, модели Ollama вне шлюза |
| POST | `/api/models` | установить: `{source, name, context_length}` → 202, ход — в `GET /api/models` |
| PATCH | `/api/models/{name}` | другое окно: `{context_length}` |
| POST | `/api/models/{name}/check` | загрузить модель и замерить память и скорость |
| DELETE | `/api/models/{name}` | удалить модель, отменить установку или убрать неудачную |

`source` — `hf.co/<автор>/<репозиторий>:<вариант>` или имя модели Ollama (`gemma4:12b`). Каталогу нужен
интернет: наружу уходят только поисковый запрос и имя модели. Модели из `models.yaml` этим API не
меняются. Модели, разбитые на несколько файлов, Ollama не ставит. Новые архитектуры может не знать
установленная версия Ollama — тогда проверка покажет её ошибку, поможет обновление Ollama.

### Облачные модели

Модели [OpenRouter](https://openrouter.ai/) (Claude, GPT и другие) доступны через тот же
`/v1/chat/completions`, в чате, документах и вопросах к записям. Ключ вводится на вкладке «Модели» или
задаётся в `AIGW_OPENROUTER_API_KEY` (переменная главнее).

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/cloud` | подключение, расход и предел за месяц, добавленные модели |
| PUT, DELETE | `/api/cloud/key` | сохранить ключ (`{key}`, проверяется в OpenRouter) или удалить |
| PATCH | `/api/cloud` | `{monthly_limit_usd, private}` |
| GET | `/api/cloud/catalog` | чат-модели и цены, USD за миллион токенов |
| POST | `/api/cloud/models` | добавить: `{model, name}` |
| DELETE | `/api/cloud/models/{name}` | убрать |

- **Ключ** лежит в `AIGW_DATA_DIR/secrets/cloud.json` и через API не отдаётся. Не включайте каталог
  `secrets` в резервные копии.
- **Предел трат** — 10 $ в месяц (UTC), проверяется перед запросом по расходу всего ключа, поэтому
  последний ответ может немного выйти за него: `402 spend_limit_exceeded`. Жёсткий предел можно задать
  самому ключу на сайте OpenRouter.
- **Приватность.** Текст запроса уходит в OpenRouter и провайдеру модели. По умолчанию
  (`private: true`) — только провайдерам, которые запросы не сохраняют; клиент API изменить это не может.
- **Уровень рассуждений** (`reasoning_effort`) — от `none` до `max`, у каждой модели свой набор. В чате
  («Настройки» → «Рассуждения») показаны только допустимые и уровень по умолчанию; берутся они из каталога
  OpenRouter при старте шлюза и при открытии каталога. В поиске, записях и документах уровень выбирается
  рядом с моделью: сначала — как в чате, изменение на чат не влияет. Уровни локальных моделей сообщает
  Ollama; у `gemma4` их нет — рассуждения только включаются (так по умолчанию) и выключаются. Чем выше уровень, тем дольше и дороже ответ. Через API
  поле передаётся без изменений.
- **Доступ.** Без `AIGW_API_KEY` платные модели доступны всем в сети. Задайте ключ шлюза.
- Ошибки: `cloud_not_connected` (409), `cloud_key_rejected` (502), `cloud_no_credits` (402),
  `cloud_forbidden` (403), `rate_limited` (429).

### Другие шлюзы

Любой сервис с OpenAI-совместимым API (`/chat/completions`): вкладка «Модели» → «Другие шлюзы» → название, ссылка
и ключ. Ссылку можно вставить с `/v1`, без него или целиком. Модель выбирается из списка шлюза, а если он
списка не отдаёт — вписывается вручную вместе с окном контекста. В списках такая модель подписана названием шлюза
и сама не выбирается, пока есть локальная.

- **Расход не отслеживается:** предел трат OpenRouter на эти шлюзы не действует.
- **Ключ** лежит в `AIGW_DATA_DIR/secrets/gateways.json`, через API не отдаётся и уходит только на свой адрес.
  Не включайте каталог `secrets` в резервные копии.
- **Приватность.** Владелец шлюза видит запросы и может подменить модель. «Проверить» показывает, как шлюз
  назвал модель сам.
- **Доступ.** Без `AIGW_API_KEY` эти модели доступны всем в сети.
- Шлюзы только с форматом Anthropic (`/v1/messages`) не поддерживаются.

### Архив для ИИ-агентов (MCP)

OpenCode, Claude Code, Codex, Hermes и другие программы с поддержкой [MCP](https://modelcontextprotocol.io/) могут
сами искать и читать в архиве: адрес — `http://<шлюз>:8000/mcp` (Streamable HTTP). Готовые настройки — на вкладке
«Подключение» → «Архив для агентов». С настоящими программами проверены OpenCode и Claude Code, остальные
настройки составлены по документации.

- **Доступ.** По умолчанию закрыто всё. Записи, документы и диалоги открываются отметкой на той же странице или
  переключателем «Доступно агентам» на самом материале; закрытое не находится и не читается.
- **Инструменты архива:** `search_archive`, `read_material`, `list_materials`. Изменить или удалить агент ничего не может.
- **Приватность.** Прочитанное агент отправляет своей модели. С облачной моделью оно уходит в интернет.
- **Ключ** — тот же `AIGW_API_KEY`. Без него открытые материалы может прочитать любая программа в сети.

### База знаний

Решение, найденное вместе с сильной моделью, остаётся на портале, и слабая локальная модель потом его применяет.

1. Агент (например, Claude Code) предлагает страницу через тот же `/mcp`: `save_solution` — новую,
   `update_solution` — дополнение к прежней.
2. Предложение ждёт на вкладке «База знаний». Вы читаете его, при необходимости исправляете и принимаете
   или отклоняете. До этого другие модели страницу не видят.
3. Другие агенты находят принятое через `search_knowledge` и читают через `read_solution`. Страницы есть и в
   «Поиске», и в ответах модели по архиву.

- **Указания агенту.** Текст для `CLAUDE.md` или `AGENTS.md` — на вкладке «Подключение» → «Архив для агентов»,
  шаг 4. Небольшие модели следуют ему не всегда: в проверке с OpenCode `gemma4:12b` сама искала в 5 вопросах из 10,
  что с текстом, что без него. На прямую просьбу «Посмотри в базе знаний» она нашла и применила решение 5 раз из 5.
- **Приватность.** Принятую страницу может прочитать любой подключённый агент, в том числе с облачной моделью.
  Похожее на пароль или ключ портал отмечает, но не убирает: проверяйте перед тем, как принять.
- **Без `AIGW_API_KEY`** предложить страницу может любой в вашей сети. Ждать подтверждения могут не больше 100
  предложений.
- **Версии** хранятся все, любую можно вернуть.

## Запуск на Mac (разработка, CPU)

Шлюз запускается вне Docker, PostgreSQL и Ollama — в Docker (Metal в контейнерах недоступен,
модели работают на CPU).

```bash
docker compose -f compose.dev.yaml up -d   # PostgreSQL 17 на 127.0.0.1:55432 (миграции шлюз применит сам)
uv sync
cat > .env <<'EOF'
AIGW_DEVICE=cpu
AIGW_MODELS_FILE=models.dev.yaml
AIGW_DEFAULT_TTL=60
AIGW_SWEEP_INTERVAL=10
EOF
uv run uvicorn ai_gateway.main:app --reload
```

```bash
curl -F file=@tests/fixtures/hello.wav -F model=whisper-1 http://localhost:8000/v1/audio/transcriptions
```

В `models.dev.yaml` — модели `tiny` и `base` (`whisper-1` → `whisper-base`, TTL 120 с) и
LLM `qwen3-0.6b` (tools + reasoning) и `qwen2.5vl-3b` (vision).
Первый запрос скачивает веса с Hugging Face. Через ~2 минуты простоя в логе появится
`Модель whisper-base выгружена`.

Ollama для чата (нужна только для запросов к LLM; шлюз и Whisper работают и без неё):

```bash
docker run -d --name ollama-dev -p 127.0.0.1:11434:11434 -v ollama-dev:/root/.ollama ollama/ollama:0.40.8
docker exec ollama-dev ollama pull qwen3:0.6b
docker exec ollama-dev ollama pull qwen2.5vl:3b     # vision, нужен только для теста с картинкой
docker stop ollama-dev                              # остановка (`docker start ollama-dev` — запуск снова)
```

Для `qwen2.5vl:3b` виртуальной машине Docker Desktop нужно не менее ~6 ГБ памяти
(Settings → Resources → Memory). Шлюз по умолчанию ходит на `http://localhost:11434`.

```bash
curl http://localhost:8000/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model": "qwen3-0.6b", "messages": [{"role": "user", "content": "Привет!"}]}'
```

Тесты и проверки:

```bash
uv run pytest                    # юнит- и API-тесты, без моделей, GPU и Docker
uv run pytest -m postgres        # хранилище и миграции на настоящем PostgreSQL (testcontainers, postgres:17-alpine)
uv run pytest -m integration     # реальные whisper tiny/base на CPU + PostgreSQL, Ollama (если запущена) через OpenAI SDK
uv run ruff check . && uv run ruff format --check . && uv run mypy
```

Миграции вручную (обычно не нужно — шлюз применяет их при старте): `uv run alembic upgrade head`.
Загрузки и аудио истории лежат в `AIGW_DATA_DIR` (по умолчанию `data/`).

## Web UI

Открывается на `http://<host>:8000/` (в Docker-образе UI собран и включён).

- **Распознавание.** Файл кнопкой или перетаскиванием, выбор модели и языка; результат — плеер,
  полный текст с копированием, сегменты с таймкодами (клик перематывает плеер), подсветка
  текущего слова и перемотка по клику на слово, скачивание `txt` / `srt` / `vtt` / `json`.
  Поле «Подсказка» — имена и термины, которые Whisper должен узнавать (запоминается в браузере).
- **Вопросы к записи.** На экране записи — «Конспект» и свой вопрос. Модель
  отвечает по расшифровке с именами спикеров; таймкоды в ответе перематывают плеер. Ответы
  сохраняются, можно уточнять. Запись, которая не помещается в окно модели (при 32k — длиннее
  примерно часа с четвертью), модель сначала читает по частям и отвечает уже по своим заметкам.
- **Проекты.** Записи, документы и диалоги одной темы — на одной странице, со своим поиском и вопросами к
  модели. Материал — не больше чем в одном проекте; проект выбирают при загрузке, на самом материале или
  отмечают сразу несколько старых. Имена и термины проекта дополняют подсказку распознавания, указания —
  системный промпт, модель подставляется в новые вопросы. При удалении проекта материалы остаются в архиве.
- **Задачи и решения.** Модель выписывает из расшифровки, кто что обещал и о чём договорились, — по одной записи или по
  всем новым записям проекта. В список попадает только принятое: с ответственным, сроком и ссылкой на минуту записи.
  Задачи отмечают выполненными, правят, добавляют вручную и фильтруют по ответственному; повтор из другой записи помечен.
  После удаления записи её принятые задачи остаются в проекте.
- **База знаний.** Решения проблем, которые предложили агенты: подтверждение, правка, версии, проект. Число на
  вкладке — сколько предложений ждёт ([подробнее](#база-знаний)).
- **Поиск.** Вопрос своими словами или точное слово — по всем записям, документам, диалогам и базе знаний сразу.
  Находка открывает нужную минуту записи, раздел документа или сообщение. «Спросить модель» — ответ по
  найденным фрагментам с номерами-ссылками на источники; уточнения идут по тем же фрагментам. Без
  модели поиска (`ollama pull embeddinggemma`) ищет только по словам. Записи не покидают компьютер, если
  для ответа не выбрана облачная модель.
- **Модели.** Каталог локальных LLM с Hugging Face и установка в один шаг. Для каждой модели видно,
  поместится ли она в вашу видеокарту, какой вариант сжатия лучше взять и какое окно контекста с ним
  получится; объём под систему и распознавание вычитается сразу. После установки шлюз загружает модель и
  меряет настоящий расход памяти и скорость. Модель сразу доступна в чате, документах, вопросах к
  записям и через API под выбранным именем. Окно можно поменять в любой момент без повторной загрузки.
- **Правка расшифровки.** «Править» у строки (реплики или сегмента): Enter — сохранить, Esc — отмена,
  пустой текст удаляет строку. «Вернуть исходный текст» отменяет все исправления записи.
- **Большие видео.** Файл до `AIGW_MAX_UPLOAD_MB` уходит на сервер как есть. Из видео больше лимита
  браузер сам извлекает аудиодорожку (ffmpeg.wasm, без перекодирования, файл не читается в память
  целиком — проверено на 4,95 ГБ) и отправляет только её. Аудиофайл больше лимита не отправляется.
- **Микрофон** — «записал → отправил». Браузеры дают микрофон только на `localhost` или по `https`:
  на самой машине со шлюзом он работает, с другого устройства по `http://<IP>:8000` кнопка неактивна.
  Обход для Chrome на ноутбуке: `chrome://flags/#unsafely-treat-insecure-origin-as-secure` →
  добавить `http://<IP>:8000` → перезапустить браузер.
- **Чат.** Выбор модели, стриминг, «Стоп», Markdown с подсветкой кода, свёрнутые «Размышления»,
  `reasoning_effort` (`none` выключает мышление у qwen3), картинки (кнопка, вставка из буфера,
  перетаскивание; уменьшаются до 2048 px), системный промпт, `temperature`, `max_tokens`,
  правка сообщения и перегенерация.
- **История.** Распознавания и диалоги чата сохраняются на сервере (PostgreSQL) и открываются по
  адресу `#history/<id>` / `#chat/<id>` с любого устройства в сети.
- **Документы.** `.md`, `.markdown`, `.txt` — кнопкой или перетаскиванием на список, или «Новый
  документ». Архив `.zip`, `.tar`, `.tar.gz` (до 200 МБ, до 500 документов) распаковывается в
  браузере: каждый текстовый файл — отдельный документ с названием по пути внутри архива
  (`guide/install`), остальные файлы пропускаются. Превью как в PyCharm/GitHub: таблицы, чекбоксы, сноски, подсветка кода, диаграммы
  Mermaid, формулы `$…$` / `$$…$$` (KaTeX), безопасный HTML (`<details>`, `<kbd>`…), оглавление.
  Режимы «Превью / Рядом / Исходник» (редактор CodeMirror, поиск `Cmd/Ctrl+F`), автосохранение
  через 1,5 с после правки. Выделите непонятное место → «Спросить модель»: модель получает
  фрагмент и раздел вокруг него (весь документ, если он небольшой), ответы и уточнения сохраняются
  в панели «Вопросы» документа. Попросите в вопросе изменить текст («перепиши проще», «исправь
  опечатки», «добавь пример в конец») — модель предложит правку, панель покажет разницу, а
  «Применить» внесёт её в документ (есть «Отменить» и «Применить все»). Картинки по относительным путям (`./img.png`) не показываются —
  рядом с документом их нет.
- Если задан `AIGW_API_KEY`, UI спросит ключ и запомнит его в браузере; неверный ключ спросит снова.

Разработка фронтенда (Node 26+; шлюз запущен как выше на `:8000`):

```bash
cd web
npm ci
npm run dev                      # http://localhost:5173, /v1 /health /ui проксируются на :8000
npm test                         # юнит- и компонентные тесты (Vitest), без сети
npm run lint && npm run typecheck
npm run build                    # web/dist — его раздаёт шлюз (AIGW_WEB_DIR=web/dist)
npx playwright install chromium  # однократно
npm run test:e2e                 # сборка + реальный шлюз на :8765 (whisper на CPU, лимит 1 МиБ);
                                 # нужен dev-PostgreSQL (compose.dev.yaml): БД aigw_e2e пересоздаётся
                                 # при каждом запуске; чат-тест пропускается без ollama-dev
```

## Развёртывание на Windows + NVIDIA (Docker Desktop)

1. Установить актуальный драйвер NVIDIA для Windows и Docker Desktop с бэкендом **WSL2**
   (NVIDIA Container Toolkit на Windows ставить не нужно).
2. Проверить, что контейнеры видят GPU:
   ```powershell
   docker run --rm --gpus all nvidia/cuda:12.6.3-base-ubuntu24.04 nvidia-smi
   ```
3. Установить [Ollama для Windows](https://ollama.com/download) и скачать модель чата:
   ```powershell
   ollama pull gemma4:12b
   ```
   Имя при `ollama pull` должно совпадать с полем `model` записи в `models.yaml` (`gemma4:12b` для
   `gemma4-12b`); при другой модели поправьте `models.yaml` и скачайте её. Рекомендуемые
   переменные Ollama — в разделе [«Настройки нативной Ollama»](#настройки-нативной-ollama).
4. В каталоге проекта:
   ```powershell
   copy .env.example .env
   docker compose up -d --build
   ```

> **Безопасность.** Порт `8000` публикуется на все интерфейсы машины, то есть доступен из
> локальной сети, а авторизация по умолчанию выключена. Если сеть не доверенная — задайте в `.env`
> `AIGW_API_KEY`, тогда для `/v1/*` нужен заголовок `Authorization: Bearer <ключ>`
> (`/health` остаётся открытым). Чтобы шлюз был виден только с этой машины, замените в
> `docker-compose.yml` `"8000:8000"` на `"127.0.0.1:8000:8000"`.

**Первый запрос на GPU медленный:** веса скачиваются с Hugging Face (`large-v3-turbo` — около
1,6 ГБ, `large-v3` — около 3 ГБ) и загружаются в VRAM. Повторные запросы, пока модель не
выгружена по TTL, идут без этой задержки.

Шлюз ходит в нативную Ollama на хосте (`http://host.docker.internal:11434`); её памятью
управляет её `keep_alive`, VRAM она делит со шлюзом. Шлюз стартует и без Ollama (`/health` покажет
`"ollama": "unavailable"`, распознавание продолжит работать).

**Ollama в контейнере** (вместо нативной; закреплённая версия образа, порты наружу не
публикуются): `docker compose --profile ollama up -d`, в `.env` —
`AIGW_OLLAMA_URL=http://ollama:11434`, модель — `docker compose exec ollama ollama pull gemma4:12b`
(хранится в volume `ollama-models`). Нативную Ollama при этом остановить: иначе обе держат модели
в одной VRAM.

Веса Whisper кэшируются в volume `hf-cache`, реестр `models.yaml` монтируется только для чтения —
после его правки достаточно `docker compose restart gateway`.
uvicorn работает строго с одним воркером: каждый воркер загрузил бы свою копию модели в VRAM.

### Настройки нативной Ollama

Ollama берёт настройки из переменных окружения пользователя Windows. Шлюз их не задаёт и не
проверяет, но с такими значениями его проверяли (они же стояли у контейнера `ollama`):

| Переменная | Значение | Зачем |
|---|---|---|
| `OLLAMA_CONTEXT_LENGTH` | `16384` | окно контекста в токенах; то же число укажите в `context_length` модели в `models.yaml` — по нему UI решает, сколько расшифровки отправить. Вопрос к документу отправляет до 24 000 знаков контекста (~8–10 тыс. токенов) плюс историю диалога; при меньшем окне Ollama молча обрезает начало запроса, и модель «не видит» часть документа |
| `OLLAMA_FLASH_ATTENTION` | `1` | быстрее и экономнее по памяти на длинном контексте; нужен для `q8_0` ниже |
| `OLLAMA_KV_CACHE_TYPE` | `q8_0` | KV-кэш в 8 бит — примерно вдвое меньше VRAM на контекст при почти той же точности |
| `OLLAMA_KEEP_ALIVE` | `10m` (по умолчанию `5m`) | простой до выгрузки модели из VRAM; `keep_alive` из запросов шлюз отбрасывает |
| `OLLAMA_NUM_PARALLEL` | `1` | одновременных запросов на модель; каждый лишний — ещё один KV-кэш в VRAM |

Задать (PowerShell или cmd, без прав администратора):

```powershell
setx OLLAMA_CONTEXT_LENGTH 16384
setx OLLAMA_FLASH_ATTENTION 1
setx OLLAMA_KV_CACHE_TYPE q8_0
```

`setx` пишет в реестр (`HKCU\Environment`) и действует только для **новых** процессов: Ollama нужно
перезапустить — «Quit Ollama» в трее и запуск из меню «Пуск». Убрать переменную —
`reg delete HKCU\Environment /v OLLAMA_CONTEXT_LENGTH /f` (и снова перезапуск). То же можно сделать в
«Изменение переменных среды текущего пользователя».

Проверка: после запроса в чат `ollama ps` показывает модель, `PROCESSOR` (`100% GPU` — модель
целиком в видеопамяти) и `CONTEXT` (должно быть `16384`). Если часть модели ушла на CPU (`GPU`
меньше 100%) — уменьшите `OLLAMA_CONTEXT_LENGTH` или освободите VRAM: она общая с Whisper.

Переменные действуют на эту Ollama целиком — и на другие программы, которые к ней обращаются.

## Использование

OpenAI SDK:

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://<host>:8000/v1", api_key="sk-local"
)  # любой ASCII; если задан AIGW_API_KEY — его значение
with open("speech.mp3", "rb") as f:
    result = client.audio.transcriptions.create(model="whisper-1", file=f)
print(result.text)
```

curl:

```bash
curl http://<host>:8000/v1/audio/transcriptions \
  -H "Authorization: Bearer $AIGW_API_KEY" \
  -F file=@speech.mp3 -F model=whisper-1 -F response_format=srt
```

Заголовок `Authorization` нужен, только если задан `AIGW_API_KEY`.

## Чат (`/v1/chat/completions`)

Тело запроса — по схеме OpenAI Chat Completions; поле `model` обязательно (имя или алиас из
`models.yaml`, модель должна быть с `backend: ollama`). Неизвестные поля передаются в Ollama, кроме `keep_alive`: он отбрасывается, время простоя
модели задаёт только `OLLAMA_KEEP_ALIVE` самой Ollama.

Без стрима:

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://<host>:8000/v1", api_key="sk-local"
)  # любой ASCII; если задан AIGW_API_KEY — его значение
resp = client.chat.completions.create(
    model="gemma4-12b",
    messages=[{"role": "user", "content": "Объясни, что такое KV-кэш, в двух предложениях."}],
)
print(resp.choices[0].message.content)
# рассуждения модели приходят отдельным полем reasoning_content
print(getattr(resp.choices[0].message, "reasoning_content", None))
```

Со стримом (SSE, в конце `data: [DONE]`):

```python
stream = client.chat.completions.create(
    model="gemma4-12b",
    messages=[{"role": "user", "content": "Расскажи короткую историю."}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
```

Tool call (полный цикл):

```python
import json

tools = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "Погода в городе",
            "parameters": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            },
        },
    }
]
messages = [{"role": "user", "content": "Какая погода в Казани?"}]
first = client.chat.completions.create(model="gemma4-12b", messages=messages, tools=tools)
call = first.choices[0].message.tool_calls[0]
messages.append(first.choices[0].message.model_dump(exclude_none=True))
messages.append(
    {
        "role": "tool",
        "tool_call_id": call.id,
        "content": json.dumps({"temp_c": 7, "sky": "облачно"}),
    }
)
final = client.chat.completions.create(model="gemma4-12b", messages=messages, tools=tools)
print(final.choices[0].message.content)
```

Особенности:

- Рассуждения модели (qwen3 и подобные) возвращаются в `reasoning_content` (и в `message`, и в `delta`).
- Картинки — только как base64 data URL в части `image_url`:
  `{"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}`. Ссылки `http(s)://`
  не принимаются (`400 invalid_image_url`). Для картинок нужна vision-модель (в dev — `qwen2.5vl-3b`).
- Роль `developer` заменяется на `system`.
- Тело запроса ограничено `AIGW_MAX_UPLOAD_MB` (картинки в base64 занимают место).
- Если ошибка случается посреди стрима, шлюз присылает событие `data: {"error": {...}}` и закрывает
  поток без `[DONE]` — OpenAI SDK бросает `APIError`.

Ошибки чата (формат OpenAI, как и везде):

| `code` | HTTP | Когда |
|---|---|---|
| `model_not_supported` | 400 | модель не того типа для эндпоинта (LLM в `/v1/audio/transcriptions` и наоборот) |
| `invalid_image_url` | 400 | `image_url` не base64 data URL |
| `invalid_request_error` | 400 | пустой `model`, неподдерживаемая часть `content`, ошибка валидации; отказ Ollama 400 (модель не поддерживает tools/картинки) |
| `model_not_found` | 404 | неизвестная модель |
| `request_too_large` | 413 | тело запроса больше `AIGW_MAX_UPLOAD_MB` |
| `model_unavailable` | 503 + `Retry-After: 30` | Ollama недоступна, нехватка памяти, очередь переполнена, модель не скачана (в сообщении — `ollama pull`) |
| `upstream_error` | 502 | прочие ошибки Ollama (детали — в логе шлюза) |
| `upstream_timeout` | 504 | Ollama не отвечает дольше `AIGW_OLLAMA_READ_TIMEOUT` |

### OpenCode

Инструкция с готовым `opencode.json` — в Web UI на вкладке «Подключение»: адрес шлюза, модели и их окна
уже подставлены, один файл подходит для OpenCode 1 и 2. Если у шлюза есть ключ, файл берёт его из
переменной окружения `AIGW_API_KEY`, поэтому его можно хранить в git.

Уровни рассуждений в файле — это варианты модели: в OpenCode их переключает `Ctrl+T`, в команде — `--variant high`
(OpenCode 1) или `-m aigw/модель#high` (OpenCode 2). У `gemma4` варианты — `on` и `off`. Список берётся из шлюза в
момент копирования: появилась новая модель — скопируйте файл заново. Ollama при этом должна быть запущена,
иначе у локальных моделей будет общий список; страница об этом предупредит.

Агенту нужно окно от 64k: его инструкции и описания инструментов занимают около 11 тысяч токенов ещё до
первого вопроса. Окно больше даёт та же модель, установленная из каталога под другим именем, — веса
заново не скачиваются. Модель должна уметь вызывать инструменты (`gemma4:12b` умеет).

Проверено с OpenCode 1.19.5 и 2.6.7 и моделью `gemma4:12b`. Другие агенты с API Chat Completions должны
подключаться так же, но не проверялись; `/v1/messages` и `/v1/responses` шлюз не отдаёт.

## Реестр моделей (`models.yaml`)

```yaml
default_transcription: whisper-large-v3-turbo   # модель, если поле model пустое
aliases:
  whisper-1: whisper-large-v3-turbo             # имя OpenAI → модель шлюза
models:
  whisper-large-v3:
    backend: whisper
    model: large-v3          # имя модели faster-whisper или путь
    ttl: 600                 # простой до выгрузки, сек; -1 — никогда, 0 — сразу после запроса
    max_concurrency: 1       # одновременных распознаваний на модель
    vad_filter: true         # вырезать тишину (Silero VAD)
  speakers:
    backend: sherpa-onnx     # разметка спикеров (этап 7), onnxruntime на CPU
    embedding: nemo_en_titanet_large.onnx   # модель голоса из релизов k2-fsa/sherpa-onnx
    threshold: 0.9           # порог кластеризации, когда число спикеров не задано (подобран для titanet)
    num_threads: 8           # потоки CPU
    ttl: 600
  gemma4-12b:
    backend: ollama          # чат-модель; память и выгрузку ведёт сама Ollama
    model: "gemma4:12b"      # имя из `ollama list`
    context_length: 32768    # окно = OLLAMA_CONTEXT_LENGTH (по умолчанию 16384); не завышать:
                             # лишнее Ollama отбрасывает молча
  embeddinggemma:
    backend: ollama-embedding   # модель поиска по смыслу (этап 11)
    model: embeddinggemma
    query_prefix: "task: search result | query: "    # как модель различает вопрос и текст
    document_prefix: "title: {title} | text: "
    min_score: 0.3           # ниже — «не по теме»; у каждой модели свой порог
    on_cpu: true             # не занимать видеопамять
default_embedding: embeddinggemma   # без этого ключа поиск идёт только по словам
default_diarization: speakers   # без этого ключа разметка выключена (UI её не предлагает)
```

Файлы моделей разметки скачиваются при первой загрузке в `AIGW_MODELS_DIR` (по умолчанию
`<AIGW_DATA_DIR>/models`). Разметка идёт той же очередью, что распознавание, по сохранённому
Opus-аудио, поэтому её можно запустить и для старых записей.

Без `ttl` у модели берётся `AIGW_DEFAULT_TTL`. Реестр проверяется при старте: алиасы и модель по
умолчанию должны ссылаться на существующие модели, иначе сервис не запустится.

## Переменные окружения

См. `.env.example`: `AIGW_DEVICE`, `AIGW_COMPUTE_TYPE`, `AIGW_API_KEY`, `AIGW_MAX_UPLOAD_MB`,
`AIGW_MODELS_FILE`, `AIGW_DEFAULT_TTL`, `AIGW_SWEEP_INTERVAL`, `AIGW_LOG_LEVEL`,
`AIGW_OLLAMA_URL` (по умолчанию `http://localhost:11434`; в compose — `http://host.docker.internal:11434`),
`AIGW_OLLAMA_READ_TIMEOUT` (макс. пауза между байтами ответа Ollama, по умолчанию 300 с),
`AIGW_MAX_DOCUMENT_MB` (предел текста одного документа, по умолчанию 5), `AIGW_MODELS_DIR`
(модели разметки спикеров, по умолчанию `<AIGW_DATA_DIR>/models`).
Настройки Ollama — у нативной в окружении пользователя, у контейнера из профиля `ollama` в `.env`: `OLLAMA_KEEP_ALIVE` (простой до
выгрузки модели, `10m`), `OLLAMA_NUM_PARALLEL` (`1`), `OLLAMA_CONTEXT_LENGTH` (`16384`),
`OLLAMA_FLASH_ATTENTION` (`1`), `OLLAMA_KV_CACHE_TYPE` (`q8_0`).
Память: веса LLM + KV-кэш (растёт с `OLLAMA_CONTEXT_LENGTH`) + Whisper (~2 ГБ у turbo) должны
укладываться в 16 ГБ; фактическое потребление модели — `ollama ps`.
`AIGW_WEB_DIR` — каталог собранного Web UI (по умолчанию `web/dist`, в образе `/app/web`);
нет каталога — UI не раздаётся, API работает как обычно.
`TZ` (например, `Europe/Moscow`) задаёт часовой пояс контейнера для времени в логах; без него — UTC.
`AIGW_DATABASE_URL` — PostgreSQL (по умолчанию `postgresql+psycopg://aigw:aigw@localhost:55432/aigw`,
это `compose.dev.yaml`; в compose задаётся сам, пароль — `POSTGRES_PASSWORD`), `AIGW_DATA_DIR` —
загрузки и Opus-аудио истории (по умолчанию `data`, в образе — volume `/data`).

## Резервная копия

На Windows копию базы и аудио делает `scripts/backup.ps1` (PowerShell, в каталоге репозитория):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1 -Install     # включить копию раз в неделю
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1 -Force       # сделать сейчас
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1 -Uninstall   # выключить
```

- Копия всегда одна — `backups\aigw-backup` рядом с каталогом репозитория (другое место — `-Destination`). Новая
  заменяет прежнюю, только когда проверена. Держите её не на том диске, где данные Docker.
- Планировщик раз в час проверяет возраст копии: если компьютер или шлюз были выключены, она сделается позже.
  Нет свежей копии две недели — появится окно с напоминанием. Итог последнего запуска — `backups\aigw-backup.log`.
- Ключи (`secrets`) в копию не входят: после восстановления на новом компьютере их вводят заново.
- Копия одна, поэтому удалённое больше недели назад из неё уже не вернуть.

Восстановление **заменяет** текущий архив содержимым копии. Версия шлюза должна быть не старше указанной в
`info.txt`. В PowerShell, в каталоге репозитория:

```powershell
$copy = 'D:\путь\к\backups\aigw-backup'
docker compose up -d --wait postgres
docker compose stop gateway
docker compose cp "$copy\aigw.dump" postgres:/tmp/aigw.dump
docker compose exec postgres sh -c 'dropdb -U aigw --force aigw && createdb -U aigw aigw && pg_restore -U aigw -d aigw --exit-on-error /tmp/aigw.dump && rm /tmp/aigw.dump'
docker run --rm -v ai_gateway_gateway-data:/d -v "${copy}:/b:ro" postgres:17-alpine sh -c 'find /d -mindepth 1 -maxdepth 1 ! -name secrets -exec rm -rf {} + ; tar xzf /b/gateway-data.tgz -C /d'
docker compose up -d --wait
```

На Linux и Mac — теми же командами: `pg_dump -Fc` в контейнере `postgres` и архив тома `gateway-data` без `secrets`.

## Чек-лист проверки на GPU

- [ ] `docker compose exec gateway nvidia-smi` — карта видна в контейнере.
- [ ] Первый запрос: в логе (`docker compose logs -f gateway`) — `Устройство: cuda, compute_type: float16`
      и `Модель … загружена за N с`.
- [ ] Повторный запрос заметно быстрее первого (модель уже в памяти).
- [ ] После TTL простоя — `Модель … выгружена`, а потребление памяти в `nvidia-smi` падает.
      До нуля оно не опускается: процесс шлюза держит CUDA-контекст и кэш аллокатора
      CTranslate2 (обычно несколько сотен МБ) — это нормально.

## Чек-лист приёмки чата на GPU

- [ ] `git pull`, у нативной Ollama заданы переменные `OLLAMA_*` (см. «Развёртывание»),
      `docker compose up -d --build`; `ollama ps` показывает модель на GPU.
- [ ] `ollama pull gemma4:12b`; `curl.exe http://localhost:8000/health`
      возвращает `"ollama": "ok"`.
- [ ] OpenAI SDK: ответ без стрима, со стримом, полный цикл tool call; в ответе есть `reasoning_content`.
- [ ] Распознавание и чат по очереди идут без 503; в `nvidia-smi` обе модели в памяти, суммарно < 16 ГБ.
- [ ] После простоя `OLLAMA_KEEP_ALIVE` `ollama ps` пуст, память в
      `nvidia-smi` упала.

## Чек-лист приёмки Web UI на GPU

- [ ] `git pull`, `docker compose up -d --build`; `http://localhost:8000/` открывает UI,
      `curl.exe http://localhost:8000/health` и OpenAI SDK работают как раньше.
- [ ] UI открывается с ноутбука по `http://<IP>:8000/`.
- [ ] Аудиофайл и видео меньше `AIGW_MAX_UPLOAD_MB` распознаются; клик по таймкоду перематывает
      плеер; скачиваются `txt`, `srt`, `vtt`, `json`.
- [ ] Видео 2–4 ГБ: идёт «Извлечение аудио из видео…», затем загрузка небольшой дорожки и текст.
- [ ] Микрофон на `localhost:8000` записывает и распознаётся; по `http://<IP>:8000` кнопка
      неактивна с подсказкой (или работает после флага Chrome).
- [ ] Чат: стрим, «Стоп» (в логе шлюза `итог=client_disconnected`), «Размышления», картинка на
      vision-модели, правка сообщения и «Перегенерировать».
- [ ] С `AIGW_API_KEY` в `.env` UI спрашивает ключ; с неверным ключом спрашивает снова.

## Чек-лист приёмки истории (этап 4) на GPU

- [ ] `git pull`, в `.env` добавлен `POSTGRES_PASSWORD`, `docker compose up -d --build`;
      `curl.exe http://localhost:8000/health` — `"database": "ok"`.
- [ ] Часовая запись из UI: после «Загрузка…» UI переходит в запись, идёт прогресс; вкладку можно
      закрыть и открыть позже — запись в «Истории», по завершении есть текст, слова и плеер.
- [ ] `docker compose restart gateway` во время распознавания — задача возвращается в очередь и
      доводится до конца.
- [ ] Поиск по истории находит запись по словоформе; переименование и удаление работают.
- [ ] Вызов через OpenAI SDK появляется в истории с пометкой «API».
- [ ] Пословные таймкоды на GPU: время распознавания часа аудио выросло не больше чем на ~30 %.

## Чек-лист приёмки диалогов (этап 5) на GPU

- [ ] `git pull`, `docker compose up -d --build` (миграция `0002` применяется при старте).
- [ ] Диалог в UI: после первого вопроса адрес — `#chat/<id>`, диалог появился в списке слева;
      после перезагрузки страницы он на месте вместе с ответом, картинками и настройками.
- [ ] Тот же диалог открывается с другого устройства по `http://<IP>:8000/#chat/<id>` и
      продолжается; первая вкладка при следующей записи предлагает «Загрузить заново».
- [ ] Поиск находит диалог по словоформе из ответа модели; переименование и удаление работают.
- [ ] Перегенерация, правка, «Стоп» и «Повторить» после перезагрузки показывают сохранённое.
- [ ] Вызов `/v1/chat/completions` через OpenAI SDK в списке диалогов не появляется.

## Чек-лист приёмки документов (этап 6) на GPU

- [ ] `git pull`, `docker compose up -d --build` (миграция `0003` применяется при старте).
- [ ] Загрузить `.md` с таблицами, кодом, Mermaid и формулами: превью не хуже Preview в PyCharm,
      оглавление ведёт к разделам, якорные ссылки не меняют адрес.
- [ ] «Рядом»: правка в исходнике сразу видна в превью, «Сохранено» через ~1,5 с, после
      перезагрузки и перезапуска шлюза правка на месте; «Скачать» отдаёт файл с правкой.
- [ ] Выделить непонятное место → «Спросить модель» → ответ gemma по фрагменту; уточнение в том же
      вопросе; через перезагрузку вопрос и ответ в панели «Вопросы», клик по цитате ведёт к месту.
- [ ] Правка одного документа из двух вкладок: вторая показывает «Документ изменён в другой
      вкладке» и предлагает «Скачать мою версию».
- [ ] Вопросы к документу не появляются в списке вкладки «Чат»; удаление документа удаляет и их.

## Чек-лист приёмки правок моделью и архивов (этап 6.1) на GPU

- [ ] Выделить абзац → «Спросить модель» → «Перепиши этот абзац проще»: gemma отвечает
      карточкой правки с разницей; «Применить» меняет документ, «Сохранено» через ~1,5 с,
      «Отменить» возвращает текст.
- [ ] Обычный вопрос («что это значит?») — ответ без карточек правки.
- [ ] «Добавь в конец раздел „Итоги“» — карточка «Дописать в конец документа».
- [ ] Архив `.zip` из Проводника Windows с кириллическими именами и папками: документы с
      правильными названиями, картинки пропущены, итог «Из архива …» в списке.
- [ ] `.tar.gz` (например, `tar czf docs.tar.gz docs/`) загружается так же.

## Чек-лист приёмки разметки спикеров (этап 7) на GPU

- [ ] Загрузка записи разговора с галочкой «Разметить спикеров» (число — «авто»): сначала
      текст, затем «Размечаем спикеров — N%», затем реплики с цветами и легенда с долями.
- [ ] Число спикеров задано явно — в легенде ровно столько спикеров.
- [ ] Старая запись (до этапа 7) → «Разметить спикеров» работает по сохранённому аудио.
- [ ] Переименование спикера в легенде сохраняется (перезагрузка страницы), txt/srt/vtt — с именами.
- [ ] «Отмена» во время разметки, «Разметить заново», «Убрать разметку».
- [ ] Во время разметки распознавание следующей записи ждёт в очереди; `/health` показывает модель
      разметки, после TTL она выгружается.


## Чек-лист приёмки подсказки и правки (этап 8) на GPU

- [ ] Запись с именами и терминами: с «Подсказкой» они написаны верно и в конце записи, текст не
      короче, чем без неё.
- [ ] «Править» строку: слово под курсором подсвечивается и перематывает плеер по-прежнему точно;
      после перезагрузки правка на месте, она есть в `srt` и находится поиском.
- [ ] У размеченной записи правка в «Репликах» видна в «Сегментах» и не меняет спикеров.
- [ ] Две вкладки: правка во второй после первой → сообщение, набранный текст не пропал.
- [ ] «Вернуть исходный текст» возвращает распознанное.

## Чек-лист приёмки вопросов к записи (этап 9) на GPU

- [ ] «Конспект» разговора: темы по порядку, таймкоды перематывают плеер на нужное место.
- [ ] Вопрос не по теме записи — модель отвечает, что в записи этого нет.
- [ ] Запись длиннее полутора часов: «читаю по частям», затем ответ с пометкой про заметки.
- [ ] После перезагрузки страницы вопросы на месте; удаление записи удаляет и их.

## Чек-лист приёмки браузера моделей (этап 12) на GPU

- [ ] Вкладка «Модели»: видеокарта названа верно, «система» близка к `nvidia-smi` без загруженных моделей.
- [ ] Модель из каталога ставится, после проверки показаны память и скорость, она есть в чате.
- [ ] Замер не больше оценки «Нужно … ГБ» из формы установки.
- [ ] Другое окно применяется без скачивания; удаление освобождает место в Ollama.

## Чек-лист приёмки поиска (этап 11)

- [ ] `ollama pull embeddinggemma`; вкладка «Поиск» показывает, что проиндексировано всё.
- [ ] Вопрос своими словами находит нужное место; находка открывает верную минуту записи.
- [ ] Вопрос не по теме — «Ничего не нашлось».
- [ ] «Спросить модель»: номера в ответе ведут на источники, где это сказано.
- [ ] Новая запись находится не позже чем через минуту после распознавания.
- [ ] Чат-модель остаётся в видеопамяти (`ollama ps`), распознавание работает как раньше.

## Чек-лист приёмки архива для агентов (этап 15)

- [ ] Без отметок агент отвечает, что ничего не открыто.
- [ ] Открытый материал агент находит и читает; закрытый — нет, в том числе по известному `id`.
- [ ] После закрытия материала следующий запрос агента его уже не видит.

## Чек-лист приёмки проектов (этап 16)

- [ ] «Проекты» → создать, «Настроить»: имена и термины, указания, модель.
- [ ] «Добавить из архива» переносит сразу несколько отмеченных материалов; материал виден только в одном проекте.
- [ ] «Новая запись» со страницы проекта: термины видны под подсказкой, запись появляется в проекте.
- [ ] Поиск на странице проекта не показывает чужого; ответ модели сохраняется среди материалов проекта.
- [ ] Диалог проекта следует его указаниям; после удаления проекта материалы открываются как раньше.

## Чек-лист приёмки других шлюзов (этап 14)

- [ ] Шлюз подключается, неверный ключ отклоняется с понятным сообщением.
- [ ] Модель добавляется из списка и вручную; «Проверить» показывает ответ.
- [ ] Модель отвечает в чате и по записи, в списках подписана названием шлюза; по умолчанию выбрана локальная.
- [ ] Удаление шлюза убирает его модели, диалоги остаются.

## Чек-лист приёмки облачных моделей (этап 13)

- [ ] Ключ OpenRouter принят, расход совпадает с сайтом OpenRouter.
- [ ] Бесплатная и платная модели отвечают в чате; после ответа платной расход вырос.
- [ ] Предел 0 $: платная модель отказывает, бесплатная отвечает.
- [ ] В чате, документах и записях облачные модели подписаны «облако»; по умолчанию выбрана локальная.
- [ ] В настройках чата у Claude и GPT свои уровни рассуждений; у модели без рассуждений поля нет.
- [ ] «Отключить ключ» убирает облачные модели из списков, повторное подключение возвращает.

## Чек-лист приёмки задач и решений (этап 17)

- [ ] На странице проекта «Найти в новых записях»: ход виден, переход на другую вкладку поиск не прерывает.
- [ ] «Принять» и «Принять все» переносят в список; похожее из другой записи помечено и само не принимается.
- [ ] Ссылка с таймкодом открывает запись на этой минуте; на самой записи — перематывает плеер.
- [ ] «Проверить заново» не предлагает того, что уже принято или отклонено.
- [ ] Фильтр по ответственному; просроченная задача с точной датой выделена.
- [ ] Запись удалена — её принятые задачи остались в проекте.

## Чек-лист приёмки базы знаний (этап 18)

- [ ] Агент сохранил решение — на вкладке «База знаний» появилось число; до «Принять» другой агент его не находит.
- [ ] «Исправить» → «Принять» сохраняет исправленный текст; дополнение показывает только изменённое.
- [ ] Принятую страницу локальная модель в OpenCode находит по вопросу другими словами и применяет.
- [ ] Страница есть в «Поиске» и в ответе модели по архиву; после удаления её там нет.
- [ ] Прежняя версия возвращается, отклонённое предложение исчезает.
