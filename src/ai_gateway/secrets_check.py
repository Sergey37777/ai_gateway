"""Похожее на секреты в тексте страницы: подсказка пользователю, а не гарантия (этап 18)."""

import re
from collections.abc import Mapping
from typing import Literal

from ai_gateway.knowledge import Section

# значение начинается с подстановки или заглушки — это не сам секрет
_REAL = r"(?![$<{%*\[(]|\.\.\.|…|x{3}|X{3})"
_PATTERNS = tuple(
    re.compile(pattern)
    for pattern in (
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
        # ключи OpenAI, Anthropic, OpenRouter; GitHub; GitLab; Hugging Face; Slack; AWS; Google
        r"\bsk-[A-Za-z0-9_-]{20,}",
        r"\bgh[pousr]_[A-Za-z0-9]{30,}",
        r"\bgithub_pat_[A-Za-z0-9_]{30,}",
        r"\bglpat-[A-Za-z0-9_-]{20,}",
        r"\bhf_[A-Za-z0-9]{30,}",
        r"\bxox[abposr]-[A-Za-z0-9-]{10,}",
        r"\bAKIA[A-Z0-9]{16}\b",
        r"\bAIza[A-Za-z0-9_-]{35}",
        r"(?i:\bbearer)\s+" + _REAL + r"[A-Za-z0-9._~+/-]{16,}",
        r"(?i:password|passwd|pwd|secret|token|api_?key|пароль)[\"']?\s*[=:]\s*[\"']?"
        + _REAL
        + r"(?=[^\s\"']*\d)[^\s\"',;]{8,}",
        r"\b[a-z][a-z0-9+.-]*://[^\s/:@]+:" + _REAL + r"[^\s/@]+@",
    )
)


def _noticed(text: str) -> bool:
    return any(pattern.search(text) for pattern in _PATTERNS)


def find_secrets(
    title: str | None, sections: Mapping[Section, str]
) -> list[Literal["title"] | Section]:
    """Где есть похожее на ключ, токен или пароль; само значение не возвращается."""
    places: list[Literal["title"] | Section] = ["title"] if title and _noticed(title) else []
    return places + [name for name, text in sections.items() if _noticed(text)]
