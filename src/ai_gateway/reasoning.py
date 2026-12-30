"""Уровни рассуждений модели (`reasoning_effort`)."""

from typing import Literal, get_args

ReasoningEffort = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]

# от «выключено» к самому сильному
EFFORTS: tuple[ReasoningEffort, ...] = get_args(ReasoningEffort)


def parse_effort(value: object) -> ReasoningEffort | None:
    """Известный уровень или `None`: незнакомый — как не заданный."""
    return next((effort for effort in EFFORTS if value == effort), None)
