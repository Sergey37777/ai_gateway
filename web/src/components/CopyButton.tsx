import { useEffect, useState } from "react";
import { copyText } from "./copyText";
import { Icon } from "./Icon";

interface Props {
  text: string;
  label?: string;
  /** Значок вместо подписи. */
  icon?: boolean;
}

export function CopyButton({ text, label = "Копировать", icon = false }: Props) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, 1500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copied]);

  const name = copied ? "Скопировано" : label;
  return (
    <button
      type="button"
      className={icon ? "button-icon" : "button-secondary"}
      {...(icon && { "aria-label": name, title: name })}
      onClick={() => {
        void copyText(text).then(() => {
          setCopied(true);
        });
      }}
    >
      {icon ? <Icon name={copied ? "done" : "copy"} /> : name}
    </button>
  );
}
