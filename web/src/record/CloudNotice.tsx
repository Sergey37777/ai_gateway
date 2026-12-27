/** Выбрана облачная модель: текст покинет компьютер. */
export function CloudNotice({ what = "расшифровка" }: { what?: string }) {
  return (
    <p className="muted small">
      Облачная модель: {what} и вопрос уйдут в интернет — в OpenRouter и провайдеру модели.
    </p>
  );
}
