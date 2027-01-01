import type { ReactNode } from "react";
import { PageBar } from "../components/PageBar";
import { Segments } from "../components/Segments";

export type ViewMode = "preview" | "split" | "source";

const MODES: readonly { id: ViewMode; label: string }[] = [
  { id: "preview", label: "Превью" },
  { id: "split", label: "Рядом" },
  { id: "source", label: "Исходник" },
];

interface Props {
  title: string;
  mode: ViewMode;
  canSplit: boolean;
  onMode: (mode: ViewMode) => void;
  saveLabel: string | null;
  questionCount: number;
  questionsOpen: boolean;
  onToggleQuestions: () => void;
  onRename: (title: string) => void;
  onDownload: () => void;
  onDelete: () => void;
  /** «Оглавление» в меню (когда колонки оглавления нет). */
  onOutline: (() => void) | null;
  /** Проект и «Доступно агентам» — в меню. */
  access?: ReactNode;
  /** Кнопка списка документов на узком экране. */
  before?: ReactNode;
}

/** Строка документа: название с состоянием сохранения, вид, вопросы и «⋯» с остальным. */
export function DocumentHeader({
  title,
  mode,
  canSplit,
  onMode,
  saveLabel,
  questionCount,
  questionsOpen,
  onToggleQuestions,
  onRename,
  onDownload,
  onDelete,
  onOutline,
  access,
  before,
}: Props) {
  return (
    <PageBar
      title={title}
      onRename={onRename}
      before={before}
      {...(saveLabel !== null && { meta: saveLabel })}
      menu={{
        label: "Действия с документом",
        renderItems: (close) => (
          <>
            {access}
            {onOutline !== null && (
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  close();
                  onOutline();
                }}
              >
                Оглавление
              </button>
            )}
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close();
                onDownload();
              }}
            >
              Скачать
            </button>
          </>
        ),
        remove: { label: "Удалить", onClick: onDelete },
      }}
    >
      <Segments
        label="Вид"
        options={MODES.filter((m) => canSplit || m.id !== "split")}
        value={mode}
        onChange={onMode}
      />
      <button
        type="button"
        className={questionsOpen ? "button-secondary button-on" : "button-secondary"}
        aria-pressed={questionsOpen}
        onClick={onToggleQuestions}
      >
        {questionCount > 0 ? `Вопросы (${String(questionCount)})` : "Вопросы"}
      </button>
    </PageBar>
  );
}
