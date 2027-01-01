import { useState } from "react";
import type * as agentsApi from "../api/agents";
import { CopyButton } from "../components/CopyButton";
import { KeyCommands, LocalAddressWarning, Step } from "./Command";
import { KnowledgeStep } from "./KnowledgeStep";
import { MaterialsPicker } from "./MaterialsPicker";
import { MCP_CLIENTS } from "./mcpClients";
import { WebAccess } from "./WebAccess";

interface Props {
  authRequired: boolean;
  /** Поиск в интернете настроен на сервере. */
  webSearch: boolean;
  deps?: Partial<typeof agentsApi>;
}

/** Подключение агента к архиву по MCP: что открыть и как настроить программу (этап 15). */
export function ArchiveGuide({ authRequired, webSearch, deps }: Props) {
  const [picked, setPicked] = useState("opencode");
  const client = MCP_CLIENTS.find(({ id }) => id === picked);
  if (client === undefined) return null;
  const url = `${window.location.origin}/mcp`;
  const config = client.config(url, authRequired);
  return (
    <>
      <h2>Архив для ИИ-агентов</h2>
      <p>
        Агент сам находит и читает в архиве то, что решили на встрече или записали в документе.
        Например: «Сделай авторизацию так, как договорились на последней встрече». Менять и удалять
        он ничего не может, только предлагать страницы для базы знаний. Подключение работает по
        стандарту MCP.
      </p>
      <ol className="connect-steps">
        <Step title="1. Выберите, что видят агенты">
          <p>
            По умолчанию записи, документы и диалоги закрыты. Прочитанное агент отправляет своей
            модели: у Claude Code и Codex это обычно серверы Anthropic и OpenAI, у OpenCode с
            локальной моделью всё остаётся в вашей сети.
          </p>
          <MaterialsPicker {...(deps !== undefined && { deps })} />
        </Step>

        <Step title="2. Настройте программу">
          <LocalAddressWarning program={client.name === "Другая программа" ? "она" : client.name} />
          <div className="connect-pick">
            <div className="field">
              <label htmlFor="mcp-client">Программа</label>
              <select
                id="mcp-client"
                value={client.id}
                onChange={(event) => {
                  setPicked(event.target.value);
                }}
              >
                {MCP_CLIENTS.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <CopyButton text={config} label="Копировать настройку" />
          </div>
          <p>{client.where}</p>
          <pre className="connect-code connect-config">{config}</pre>
          <p>{client.check}</p>
          <p className="muted">
            {client.verified === undefined
              ? "Составлено по документации, с самой программой не проверялось."
              : `Проверено с ${client.verified}.`}
          </p>
          {authRequired && (
            <>
              <p>
                Шлюз защищён ключом. В настройке его нет: программа берёт ключ из переменной
                окружения AIGW_API_KEY.
              </p>
              {client.keyPlace === undefined ? <KeyCommands /> : <p>{client.keyPlace}</p>}
            </>
          )}
        </Step>

        <Step title="3. Проверьте">
          <p>
            {
              "Спросите агента: «Какие материалы есть в моём архиве ai_gateway?» Он должен перечислить то, что вы открыли."
            }
          </p>
        </Step>

        <KnowledgeStep authRequired={authRequired} />
        {webSearch && <WebAccess authRequired={authRequired} />}
      </ol>

      <section className="sheet" aria-labelledby="archive-problems">
        <h3 id="archive-problems">Если не работает</h3>
        <dl className="connect-problems">
          <dt>Агент отвечает, что ничего не открыто</dt>
          <dd>Отметьте материалы в первом шаге. Перезапускать программу не нужно.</dd>
          <dt>Агент не обращается к архиву</dt>
          <dd>
            Попросите прямо: «Поищи в архиве ai_gateway». Небольшие модели не всегда догадываются
            сами.
          </dd>
          <dt>Ошибка 401</dt>
          <dd>Программа не передала ключ. Задайте AIGW_API_KEY там, где её запускаете.</dd>
          <dt>ChatGPT и Claude в браузере</dt>
          <dd>
            Так их не подключить: к архиву обращались бы их серверы, а они не видят вашу домашнюю
            сеть.
          </dd>
        </dl>
      </section>
    </>
  );
}
