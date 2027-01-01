"""База знаний: решения, которые предлагает агент и подтверждает пользователь (этап 18)."""

import re
from collections.abc import Mapping
from typing import Literal

from ai_gateway.errors import GatewayError

Section = Literal[
    "problem", "symptoms", "cause", "solution", "verification", "failed_attempts", "applies_to"
]
# заполненные разделы в порядке `SECTIONS`; в правках пустая строка — очистить раздел
Sections = dict[Section, str]

# заголовок раздела и предел в знаках
SECTIONS: dict[Section, tuple[str, int]] = {
    "problem": ("Проблема", 2000),
    "symptoms": ("Симптомы", 3000),
    "cause": ("Причина", 2000),
    "solution": ("Решение", 8000),
    "verification": ("Как проверить", 2000),
    "failed_attempts": ("Что не помогло", 3000),
    "applies_to": ("Версии и условия", 1000),
}
REQUIRED: tuple[Section, ...] = ("problem", "solution")
MAX_TITLE = 200
# страница читается одним вызовом и помещается в окно небольшой модели
MAX_PAGE = 15_000
MAX_PENDING = 100

_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")


def _invalid(message: str, param: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param=param)


def _clean(value: str, label: str, limit: int, param: str) -> str:
    value = value.strip()
    if len(value) > limit:
        raise _invalid(f"«{label}»: {len(value)} знаков, можно не больше {limit}", param)
    # PostgreSQL не хранит ни NUL, ни одиночные суррогаты
    if _UNSTORABLE.search(value):
        raise _invalid(f"«{label}»: недопустимый символ", param)
    return value


def clean_title(value: str) -> str:
    title = " ".join(_clean(value, "Название", MAX_TITLE, "title").split())
    if not title:
        raise _invalid("«Название» не заполнено", "title")
    return title


def clean_note(value: str, label: str, limit: int, param: str) -> str:
    """Автор или причина правки."""
    return _clean(value, label, limit, param)


def clean_changes(given: Mapping[Section, str]) -> Sections:
    """Переданные разделы в порядке страницы; пустой — очистить."""
    return {
        name: _clean(given[name], label, limit, name)
        for name, (label, limit) in SECTIONS.items()
        if name in given
    }


def apply_changes(base: Sections, changes: Sections) -> Sections:
    """Итог правки без проверок: показать можно и то, что принять нельзя."""
    both = base | changes
    return {name: both[name] for name in SECTIONS if both.get(name)}


def merge(title: str, base: Sections, changes: Sections) -> Sections:
    """Итог правки; нет обязательного раздела или страница велика — 400."""
    sections = apply_changes(base, changes)
    for name in REQUIRED:
        if name not in sections:
            raise _invalid(f"«{SECTIONS[name][0]}» не заполнено", name)
    size = len(render(title, sections))
    if size > MAX_PAGE:
        raise _invalid(f"Страница целиком: {size} знаков, можно не больше {MAX_PAGE}", "sections")
    return sections


def render(title: str, sections: Sections) -> str:
    """Markdown страницы: один и тот же для поиска, агента и экрана."""
    parts = [f"# {title}"]
    for name, text in sections.items():
        parts += [f"## {SECTIONS[name][0]}", text]
    return "\n\n".join(parts) + "\n"
