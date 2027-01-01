import { useEffect, useId, useRef, type ReactNode } from "react";

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** Окно поверх страницы с кнопкой «Готово»: Esc и нажатие мимо тоже закрывают. */
export function Dialog({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="dialog dialog-modal"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // нажатие на подложку приходит самому <dialog>
        if (event.target === event.currentTarget) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <h2 id={titleId}>{title}</h2>
        {children}
        <div className="dialog-actions">
          <button type="button" onClick={() => ref.current?.close()}>
            Готово
          </button>
        </div>
      </div>
    </dialog>
  );
}
