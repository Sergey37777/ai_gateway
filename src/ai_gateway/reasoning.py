"""Уровни рассуждений модели (`reasoning_effort`)."""

from typing import Literal, get_args

ReasoningEffort = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]

# от «выключено» к самому сильному
EFFORTS: tuple[ReasoningEffort, ...] = get_args(ReasoningEffort)

# допустимые уровни (None — неизвестны, () — выбирать нечего) и уровень, когда он не задан
type Levels = tuple[tuple[ReasoningEffort, ...] | None, ReasoningEffort | None]


def parse_effort(value: object) -> ReasoningEffort | None:
    """Известный уровень или `None`: незнакомый — как не заданный."""
    return next((effort for effort in EFFORTS if value == effort), None)
