import type { ReactNode } from "react";
import type { UiConfig } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { ConfigBlock } from "./ConfigBlock";

function Command({ text }: { text: string }) {
  return (
    <div className="connect-command">
      <pre className="connect-code">{text}</pre>
      <CopyButton text={text} />
    </div>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="sheet connect-step">
      <h3>{title}</h3>
      {children}
    </li>
  );
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Инструкция: как подключить ИИ-агента OpenCode к моделям шлюза. */
export function ConnectScreen({ config }: { config: UiConfig }) {
  const chat = config.models.filter((m) => m.kind === "chat");
  return (
    <article className="connect">
      <h2>Подключение OpenCode</h2>
      <p>
        <a href="https://opencode.ai/docs/" target="_blank" rel="noreferrer">
          OpenCode
        </a>
        {
          " — ИИ-агент для работы с кодом: читает файлы проекта, правит их и запускает команды. Он работает на вашем компьютере, а думает за него модель шлюза. С локальной моделью код из запросов уходит только на шлюз, с облачной — ещё и её провайдеру. Сам OpenCode может обращаться в интернет, например за обновлениями."
        }
      </p>

      <ol className="connect-steps">
        <Step title="1. Выберите модель с окном от 64k">
          <p>
            Инструкции и описания инструментов агента занимают около 11 тысяч токенов ещё до первого
            вопроса, и дальше в окно попадают файлы проекта. Модель также должна уметь вызывать
            инструменты: проверена <code>gemma4:12b</code>.
          </p>
          <p>
            {"Если окно меньше, найдите ту же модель на вкладке "}
            <a href="#models">«Модели»</a>
            {" и установите её под другим именем с окном 64k. Веса заново не скачиваются."}
          </p>
        </Step>

        <Step title="2. Установите OpenCode">
          <p>На Mac и Linux:</p>
          <Command text="curl -fsSL https://opencode.ai/v2/install | bash" />
          <p>На любой системе, где есть Node.js:</p>
          <Command text="npm install -g @opencode/cli" />
          <p>
            Если OpenCode уже стоит, обновлять его не нужно: файл ниже подходит и для первой, и для
            второй версии.
          </p>
        </Step>

        <Step title="3. Сохраните файл настроек">
          <p>
            {"Создайте в папке проекта файл "}
            <code>opencode.json</code>
            {" с этим содержимым. Чтобы модели были во всех проектах, добавьте раздел "}
            <code>provider</code>
            {" в общий файл "}
            <code>~/.config/opencode/opencode.json</code>.
          </p>
          {LOCAL_HOSTS.has(window.location.hostname) && (
            <p className="install-bad">
              {`Адрес ${window.location.origin} работает только на этом компьютере. Если OpenCode стоит на другом, откройте эту страницу по сетевому адресу шлюза.`}
            </p>
          )}
          <ConfigBlock models={chat} authRequired={config.auth_required} />
          {config.auth_required && (
            <>
              <p>
                Шлюз защищён ключом. В файле его нет, поэтому файл можно хранить в git: OpenCode
                берёт ключ из переменной окружения. Задайте её в том терминале, где запускаете
                агента.
              </p>
              <p>Mac и Linux:</p>
              <Command text="export AIGW_API_KEY='ваш ключ'" />
              <p>Windows, PowerShell:</p>
              <Command text="$env:AIGW_API_KEY = 'ваш ключ'" />
            </>
          )}
        </Step>

        <Step title="4. Запустите и проверьте">
          <p>Откройте терминал в папке проекта:</p>
          <Command text="opencode" />
          <p>
            {"Команда "}
            <code>/models</code>
            {
              " внутри OpenCode покажет модели раздела ai_gateway. Для проверки попросите: «Прочитай файлы проекта и коротко опиши, что он делает». Первый ответ идёт дольше, потому что модель загружается в видеопамять."
            }
          </p>
          <p>
            Агент меняет файлы и запускает команды. Работайте в проекте под git, чтобы любую правку
            можно было посмотреть и отменить.
          </p>
        </Step>
      </ol>

      <section className="sheet" aria-labelledby="connect-problems">
        <h3 id="connect-problems">Если не работает</h3>
        <dl className="connect-problems">
          <dt>Ошибка 401</dt>
          <dd>
            {"Шлюз не принял ключ. Проверьте, что "}
            <code>AIGW_API_KEY</code>
            {" задана в том же терминале, и перезапустите OpenCode."}
          </dd>
          <dt>Модель не найдена (404)</dt>
          <dd>Модель удалили или переименовали. Скопируйте файл с этой страницы заново.</dd>
          <dt>Ollama недоступна (503)</dt>
          <dd>На компьютере со шлюзом не запущена Ollama.</dd>
          <dt>Нет соединения</dt>
          <dd>
            Откройте адрес шлюза в браузере на том же компьютере, где запускаете OpenCode. Если
            страница не открывается, дело в сети или брандмауэре.
          </dd>
          <dt>Агент забывает задачу или начало разговора</dt>
          <dd>Модели не хватает окна: установите её с большим окном или начните новую сессию.</dd>
          <dt>Агент описывает правки, но не вносит их</dt>
          <dd>Модель плохо вызывает инструменты. Возьмите другую или более крупную.</dd>
        </dl>
      </section>

      <p className="muted">
        Проверено с OpenCode 1.19.5 и 2.6.7 на модели gemma4:12b с окном 64k. Другие агенты не
        проверялись: подойти могут те, что работают через OpenAI Chat Completions.
      </p>
    </article>
  );
}
