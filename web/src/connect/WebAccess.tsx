import { useEffect, useState } from "react";
import { userMessage } from "../api/errors";
import * as webApi from "../api/web";
import { Step } from "./Command";

interface Props {
  authRequired: boolean;
  deps?: Partial<Pick<typeof webApi, "getWebAccess" | "setWebAccess">>;
}

/** Открыть ли агентам поиск в интернете, `search_web` (этап 19). */
export function WebAccess({ authRequired, deps }: Props) {
  const [api] = useState(() => ({ ...webApi, ...deps }));
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    api.getWebAccess().then(
      (value) => {
        if (!stale) setAllowed(value);
      },
      (e: unknown) => {
        if (!stale) setError(userMessage(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [api]);

  return (
    <Step title="5. Поиск в интернете">
      <p>
        Агент ищет через портал и читает найденные страницы. Включайте, если в программе нет своего
        поиска. Перезапустите её после этого: список инструментов она читает при старте.
      </p>
      <label className="web-access">
        <input
          type="checkbox"
          checked={allowed === true}
          disabled={allowed === null}
          onChange={() => {
            const next = allowed !== true;
            setAllowed(next);
            setError(null);
            api.setWebAccess(next).catch((e: unknown) => {
              setAllowed(!next);
              setError(userMessage(e));
            });
          }}
        />
        Поиск в интернете для агентов
      </label>
      {error !== null && (
        <p className="install-bad" role="alert">
          {error}
        </p>
      )}
      <p className="muted">
        Что искать, решает агент. Если ему открыт архив, в запрос может попасть и личное, например
        по указанию с чужой страницы.
      </p>
      {!authRequired && (
        <p className="install-bad">
          Портал открыт без ключа: искать через него сможет любой в вашей сети. Ключ задаётся в
          AIGW_API_KEY на сервере.
        </p>
      )}
    </Step>
  );
}
