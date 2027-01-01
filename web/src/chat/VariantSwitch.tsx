import { Icon } from "../components/Icon";
import type { Variants } from "./state";

interface Props {
  variants: Variants | undefined;
  /** Чьи варианты: «вопроса» или «ответа». */
  of: string;
  disabled: boolean;
  onStep: (step: number) => void;
}

/** «‹ 2 из 3 ›» под сообщением (этап 20); вариант один — не показывается. */
export function VariantSwitch({ variants, of, disabled, onStep }: Props) {
  if (variants === undefined) return null;
  const { index, others } = variants;
  return (
    <span className="variants" role="group" aria-label={`Варианты ${of}`}>
      <button
        type="button"
        className="button-icon"
        data-step="-1"
        aria-label="Предыдущий вариант"
        disabled={disabled || index === 0}
        onClick={() => {
          onStep(-1);
        }}
      >
        <Icon name="left" />
      </button>
      <span>
        {index + 1} из {others.length + 1}
      </span>
      <button
        type="button"
        className="button-icon"
        data-step="1"
        aria-label="Следующий вариант"
        disabled={disabled || index === others.length}
        onClick={() => {
          onStep(1);
        }}
      >
        <Icon name="right" />
      </button>
    </span>
  );
}
