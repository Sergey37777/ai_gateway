/**
 * Настройки MCP-клиентов для архива шлюза. Ключ в текст не попадает: каждый клиент берёт его из
 * переменной окружения своим способом. Форматы — из документации программ на декабрь 2026.
 */

export const SERVER_NAME = "ai_gateway";

export interface McpClient {
  id: string;
  name: string;
  /** С какой версией программы проверено; нет — только по документации. */
  verified?: string;
  /** Куда вставить настройку. */
  where: string;
  config: (url: string, authRequired: boolean) => string;
  /** Как убедиться, что подключилось. */
  check: string;
  /** Где программа берёт ключ, если не из переменной терминала. */
  keyPlace?: string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);
const bearer = (variable: string, authRequired: boolean) =>
  authRequired ? { headers: { Authorization: `Bearer ${variable}` } } : {};

export const MCP_CLIENTS: readonly McpClient[] = [
  {
    id: "opencode",
    name: "OpenCode",
    verified: "OpenCode 1.19.5 и 2.6.7 на модели gemma4:12b",
    where:
      "Добавьте раздел mcp в opencode.json проекта или в общий файл ~/.config/opencode/opencode.json.",
    config: (url, auth) =>
      json({
        $schema: "https://opencode.ai/config.json",
        mcp: {
          [SERVER_NAME]: {
            type: "remote",
            url,
            oauth: false,
            ...bearer("{env:AIGW_API_KEY}", auth),
          },
        },
      }),
    check:
      "Команда opencode mcp list покажет ai_gateway со словом connected. OpenCode 2 при первом запуске в папке может ответить «No MCP servers configured» — повторите команду.",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    verified: "Claude Code 2.1.358 и Claude Opus 5.6, шлюз без ключа",
    where: "Выполните в терминале. С --scope user архив будет доступен во всех проектах.",
    config: (url, auth) =>
      `claude mcp add --transport http --scope user ${SERVER_NAME} ${url}` +
      (auth ? " --header 'Authorization: Bearer ${AIGW_API_KEY}'" : ""),
    check: "Команда claude mcp list покажет сервер, а /mcp внутри Claude Code — его инструменты.",
  },
  {
    id: "codex",
    name: "Codex",
    where: "Добавьте в файл ~/.codex/config.toml.",
    config: (url, auth) =>
      [
        `[mcp_servers.${SERVER_NAME}]`,
        `url = "${url}"`,
        ...(auth ? ['bearer_token_env_var = "AIGW_API_KEY"'] : []),
      ].join("\n"),
    check: "Перезапустите Codex: команда /mcp покажет ai_gateway.",
  },
  {
    id: "hermes",
    name: "Hermes",
    where: "Добавьте в файл ~/.hermes/config.yaml.",
    config: (url, auth) =>
      [
        "mcp_servers:",
        `  ${SERVER_NAME}:`,
        `    url: "${url}"`,
        ...(auth ? ["    headers:", '      Authorization: "Bearer ${AIGW_API_KEY}"'] : []),
      ].join("\n"),
    check: "Команда /reload-mcp в чате Hermes подключит сервер без перезапуска.",
    keyPlace: "Hermes читает ключ из файла ~/.hermes/.env: добавьте туда строку AIGW_API_KEY=…",
  },
  {
    id: "cursor",
    name: "Cursor",
    where: "Добавьте в файл ~/.cursor/mcp.json или .cursor/mcp.json проекта.",
    config: (url, auth) =>
      json({ mcpServers: { [SERVER_NAME]: { url, ...bearer("${env:AIGW_API_KEY}", auth) } } }),
    check: "Сервер появится в настройках Cursor, в разделе MCP.",
  },
  {
    id: "vscode",
    name: "VS Code (Copilot)",
    where: "Сохраните как .mcp.json в корне проекта.",
    config: (url, auth) =>
      json({
        mcpServers: { [SERVER_NAME]: { type: "http", url, ...bearer("${AIGW_API_KEY}", auth) } },
      }),
    check: "Команда «MCP: List Servers» в палитре команд покажет ai_gateway.",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    where: "Добавьте раздел mcpServers в файл ~/.gemini/settings.json.",
    config: (url, auth) =>
      json({
        mcpServers: { [SERVER_NAME]: { httpUrl: url, ...bearer("$AIGW_API_KEY", auth) } },
      }),
    check: "Команда /mcp внутри Gemini CLI покажет ai_gateway.",
  },
  {
    id: "other",
    name: "Другая программа",
    where:
      "Подойдёт программа с поддержкой MCP по адресу: этот способ называется Streamable HTTP, или просто HTTP. Чаще всего настройка выглядит так, но имена полей и запись ключа сверьте с её документацией.",
    config: (url, auth) =>
      json({
        mcpServers: { [SERVER_NAME]: { type: "http", url, ...bearer("${AIGW_API_KEY}", auth) } },
      }),
    check:
      "Программа должна показать семь инструментов, среди них search_archive и search_knowledge.",
  },
];
