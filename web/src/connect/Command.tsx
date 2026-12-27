import type { ReactNode } from "react";
import { CopyButton } from "../components/CopyButton";

export function Command({ text }: { text: string }) {
  return (
    <div className="connect-command">
      <pre className="connect-code">{text}</pre>
      <CopyButton text={text} />
    </div>
  );
}

export function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="sheet connect-step">
      <h3>{title}</h3>
      {children}
    </li>
  );
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Страница открыта с самого шлюза: такой адрес с другого компьютера не сработает. */
export function LocalAddressWarning({ program }: { program: string }) {
  if (!LOCAL_HOSTS.has(window.location.hostname)) return null;
  return (
    <p className="install-bad">
      {`Адрес ${window.location.origin} работает только на этом компьютере. Если ${program} стоит на другом, откройте эту страницу по сетевому адресу шлюза.`}
    </p>
  );
}

/** Как задать `AIGW_API_KEY` в терминале. */
export function KeyCommands() {
  return (
    <>
      <p>Mac и Linux:</p>
      <Command text="export AIGW_API_KEY='ваш ключ'" />
      <p>Windows, PowerShell:</p>
      <Command text="$env:AIGW_API_KEY = 'ваш ключ'" />
    </>
  );
}
