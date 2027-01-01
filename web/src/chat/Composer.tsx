import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { Icon } from "../components/Icon";
import { EMPTY_DRAFT, type Draft } from "./drafts";
import { readImage as defaultReadImage } from "./images";
import type { ImageAttachment } from "./state";

interface Props {
  disabled: boolean;
  streaming: boolean;
  onSend: (text: string, images: ImageAttachment[]) => void;
  onStop: () => void;
  /** Переключатель рядом с картинкой. */
  option?: ReactNode;
  /** Пояснение под полем. */
  note?: ReactNode;
  /** С чего начать; другой диалог — другой `key`. */
  draft?: Draft;
  /** Набранное изменилось (отправка — пустой черновик). */
  onDraft?: (draft: Draft) => void;
  /** Подмена в тестах (в jsdom нет createImageBitmap). */
  readImage?: (file: File) => Promise<ImageAttachment>;
}

/** Поле само растёт под текст (в jsdom нет и `CSS`). */
const GROWS = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

function imageFiles(files: Iterable<File>): File[] {
  return [...files].filter((f) => f.type.startsWith("image/"));
}

export function Composer({
  disabled,
  streaming,
  onSend,
  onStop,
  option,
  note,
  draft = EMPTY_DRAFT,
  onDraft,
  readImage = defaultReadImage,
}: Props) {
  const [text, setText] = useState(draft.text);
  const [images, setImages] = useState<ImageAttachment[]>(draft.images);
  const [imageError, setImageError] = useState<string | null>(null);
  // зеркало текста и картинок: второй Enter в том же тике не должен отправить повторно
  const textRef = useRef(draft.text);
  const imagesRef = useRef<ImageAttachment[]>(draft.images);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // там, где поле не растёт само (`field-sizing`), высоту считаем по содержимому
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input === null || GROWS) return;
    input.style.height = "auto";
    if (input.scrollHeight > 0) input.style.height = `${String(input.scrollHeight)}px`;
  });

  const report = () => {
    onDraft?.({ text: textRef.current, images: imagesRef.current });
  };

  const updateText = (value: string) => {
    textRef.current = value;
    setText(value);
    report();
  };
  const updateImages = (value: ImageAttachment[]) => {
    imagesRef.current = value;
    setImages(value);
    report();
  };

  const addFiles = (files: File[]) => {
    setImageError(null);
    for (const file of files) {
      readImage(file).then(
        (image) => {
          // пока картинка читалась, открыли другой диалог
          if (!mounted.current) return;
          updateImages([...imagesRef.current, image]);
        },
        (error: unknown) => {
          setImageError(error instanceof Error ? error.message : String(error));
        },
      );
    }
  };

  const submit = () => {
    const value = textRef.current.trim();
    const attached = imagesRef.current;
    if (disabled || streaming || (value === "" && attached.length === 0)) return;
    updateText("");
    updateImages([]);
    onSend(value, attached);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.items]
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    // текст вставляется как обычно — перехватываем только картинки
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const files = imageFiles(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  return (
    <div
      className="composer"
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDrop={onDrop}
    >
      {images.length > 0 && (
        <ul className="thumbs">
          {images.map((image, index) => (
            <li key={`${image.name}-${String(index)}`}>
              <img src={image.dataUrl} alt={image.name} />
              <button
                type="button"
                className="thumb-remove"
                aria-label={`Убрать ${image.name}`}
                onClick={() => {
                  updateImages(imagesRef.current.filter((_, i) => i !== index));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {imageError !== null && <p className="composer-error">{imageError}</p>}
      <div className="composer-row">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="visually-hidden"
          aria-label="Картинка"
          onChange={(event) => {
            addFiles(imageFiles(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <button
          type="button"
          className="button-icon"
          aria-label="Прикрепить картинку"
          title="Прикрепить картинку"
          disabled={disabled}
          onClick={() => {
            fileRef.current?.click();
          }}
        >
          <Icon name="image" />
        </button>
        {option}
        <textarea
          ref={inputRef}
          aria-label="Сообщение"
          placeholder="Сообщение"
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            updateText(event.target.value);
          }}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        {streaming ? (
          <button
            type="button"
            className="button-danger composer-send"
            aria-label="Стоп"
            title="Стоп"
            onClick={onStop}
          >
            <Icon name="stop" />
          </button>
        ) : (
          <button
            type="button"
            className="composer-send"
            aria-label="Отправить"
            title="Отправить — Enter, новая строка — Shift+Enter"
            disabled={disabled || (text.trim() === "" && images.length === 0)}
            onClick={submit}
          >
            <Icon name="up" />
          </button>
        )}
      </div>
      {note}
    </div>
  );
}
