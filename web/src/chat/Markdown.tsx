import { useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { copyText } from "../components/copyText";

export function CodeBlock(props: ComponentPropsWithoutRef<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <button
        type="button"
        className="button-secondary code-copy"
        onClick={() => {
          void copyText(ref.current?.textContent ?? "").then(() => {
            setCopied(true);
            window.setTimeout(() => {
              setCopied(false);
            }, 1500);
          });
        }}
      >
        {copied ? "Скопировано" : "Копировать"}
      </button>
      <pre ref={ref} {...props} />
    </div>
  );
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Адрес, на который нажимать нельзя: виден целиком, чтобы было понятно, куда он вёл. */
function Inert({ href, children }: { href: string; children: ReactNode }) {
  return (
    <span>
      {children}
      {children !== href && ` (${href})`}
    </span>
  );
}

function components(trusted: ReadonlySet<string> | null): Components {
  const link = (href: string, children: ReactNode) =>
    trusted === null || trusted.has(href) ? (
      <External href={href}>{children}</External>
    ) : (
      <Inert href={href}>{children}</Inert>
    );
  return {
    pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
    a: ({ href, children }) => link(href ?? "", children),
    // сама не загружается: адрес картинки придумала модель, и чужая страница могла подсказать ей
    // адрес, который унесёт текст диалога
    img: ({ src, alt }) =>
      typeof src === "string" && src !== ""
        ? link(src, `Картинка: ${alt === undefined || alt === "" ? src : alt}`)
        : null,
  };
}

const COMPONENTS = components(null);

interface Props {
  text: string;
  /** Нажимаются только эти адреса; нет — любые. */
  trusted?: ReadonlySet<string>;
}

/** Markdown ответа модели; сырой HTML не рендерится (нет rehype-raw). */
export function Markdown({ text, trusted }: Props) {
  const own = useMemo(() => (trusted === undefined ? COMPONENTS : components(trusted)), [trusted]);
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={own}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
