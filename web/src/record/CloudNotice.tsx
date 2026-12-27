import { useGatewayName } from "../cloud/label";

interface Props {
  /** Имя выбранной модели. */
  model: string;
  what?: string;
}

/** Выбрана облачная модель: текст покинет компьютер. */
export function CloudNotice({ model, what = "расшифровка" }: Props) {
  const gateway = useGatewayName(model);
  return (
    <p className="muted small">
      {gateway === undefined
        ? `Облачная модель: ${what} и вопрос уйдут в интернет — в OpenRouter и провайдеру модели.`
        : `Модель стороннего шлюза: ${what} и вопрос уйдут владельцу «${gateway}».`}
    </p>
  );
}
