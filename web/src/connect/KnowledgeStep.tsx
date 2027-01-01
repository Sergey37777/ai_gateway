import { CopyButton } from "../components/CopyButton";
import { Step } from "./Command";

/** Текст для файла с указаниями агенту: без него модель про базу знаний не вспоминает. */
export const AGENT_RULES = `База знаний ai_gateway (MCP-сервер ai_gateway):
- Перед разбором ошибки или настройки вызови search_knowledge; подходящее прочитай через read_solution.
- Когда нетривиальная проблема решена и решение проверено, предложи сохранить его. После согласия ещё раз
  поищи похожую страницу: есть — update_solution, нет — save_solution.
- Пиши так, чтобы решение повторила слабая модель: точный текст ошибки, команды целиком, версии, проверка.
- Не записывай пароли, токены и ключи.`;

/** Как сделать, чтобы агент искал решения в базе знаний и предлагал новые (этап 18). */
export function KnowledgeStep({ authRequired }: { authRequired: boolean }) {
  return (
    <Step title="4. Научите агента пользоваться базой знаний">
      <p>
        В базе знаний лежат решения проблем. Сильная модель предлагает страницу, вы принимаете её на
        вкладке <a href="#knowledge">База знаний</a>, и решение находят другие модели. Принятые
        страницы открыты всем подключённым агентам, отмечать их не нужно.
      </p>
      <div className="connect-pick">
        <p>
          Добавьте этот текст в файл с указаниями агенту: у Claude Code это ~/.claude/CLAUDE.md, у
          OpenCode и Codex — AGENTS.md.
        </p>
        <CopyButton text={AGENT_RULES} label="Копировать текст" />
      </div>
      <pre className="connect-code connect-rules">{AGENT_RULES}</pre>
      {!authRequired && (
        <p className="install-bad">
          Портал открыт без ключа: предложить страницу может любой в вашей сети. Ключ задаётся в
          AIGW_API_KEY на сервере.
        </p>
      )}
    </Step>
  );
}
