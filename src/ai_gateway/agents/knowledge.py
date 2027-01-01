"""Инструменты базы знаний: агент ищет и читает принятое, записывает — только предложения (этап 18).

О протоколе MCP этот модуль не знает — его добавляет `server.py`.
"""

import uuid
from collections.abc import Mapping

from loguru import logger

from ai_gateway.errors import GatewayError
from ai_gateway.knowledge import (
    SECTIONS,
    KnowledgeStore,
    NewProposal,
    Page,
    Proposal,
    Section,
    Sections,
    clean_changes,
    clean_note,
    clean_title,
    merge,
    render,
)
from ai_gateway.search.pages import find_pages
from ai_gateway.search.service import SearchService
from ai_gateway.secrets_check import find_secrets

MAX_AUTHOR = 200
MAX_REASON = 500
# начало проблемы в списке находок
PREVIEW = 300


def _not_found() -> GatewayError:
    # ждущее подтверждения и несуществующее отвечают одинаково
    return GatewayError(
        404,
        "knowledge_not_found",
        "Страница не найдена или ещё не принята. Возьмите id из search_knowledge.",
        param="id",
    )


def _page_id(reference: str) -> uuid.UUID:
    name, _, raw = reference.strip().partition(":")
    try:
        if name == "solution":
            return uuid.UUID(raw)
    except ValueError:
        pass
    raise GatewayError(
        400,
        "invalid_id",
        "Неверный id: нужна строка вида solution:<uuid> из search_knowledge",
        param="id",
    )


def _short(text: str) -> str:
    line = " ".join(text.split())
    return line if len(line) <= PREVIEW else f"{line[:PREVIEW].rstrip()}…"


class KnowledgeTools:
    def __init__(self, store: KnowledgeStore, search: SearchService) -> None:
        self._store = store
        self._search = search

    async def search(self, query: str, limit: int) -> str:
        pages = await find_pages(self._search, self._store, query, limit)
        logger.info("Агент: search_knowledge, найдено {}", len(pages))
        if not pages:
            if not await self._store.pages():
                return "В базе знаний пока нет решений."
            return "Ничего не найдено. Попробуйте другие слова: текст ошибки, название программы."
        blocks = []
        for number, page in enumerate(pages, 1):
            lines = [
                f"{number}. «{page.title}», {page.updated_at:%Y-%m-%d}",
                f"id: solution:{page.id}",
                f"Проблема: {_short(page.sections.get('problem', ''))}",
            ]
            if applies := page.sections.get("applies_to"):
                lines.append(f"Версии и условия: {_short(applies)}")
            blocks.append("\n".join(lines))
        return "\n\n".join(blocks) + "\n\nЦеликом — read_solution с этим id."

    async def read(self, reference: str) -> str:
        page = await self._page(reference)
        text = render(page.title, page.sections)
        logger.info("Агент: read_solution {}, знаков {}", page.id, len(text))
        return (
            f"id: solution:{page.id}  revision: {page.revision}  "
            f"изменено: {page.updated_at:%Y-%m-%d}\n\n{text}"
        )

    async def _page(self, reference: str) -> Page:
        page = await self._store.page(_page_id(reference))
        if page is None:
            raise _not_found()
        return page

    async def save(self, title: str, sections: Mapping[Section, str], author: str) -> str:
        title = clean_title(title)
        content = merge(title, {}, clean_changes(sections))
        author = clean_note(author, "Автор", MAX_AUTHOR, "author")
        proposal = await self._store.propose(NewProposal(None, None, title, content, author, ""))
        logger.info("Агент: save_solution {}, разделов {}", proposal.id, len(content))
        return _waiting(proposal)

    async def update(
        self,
        reference: str,
        revision: int,
        title: str | None,
        sections: Mapping[Section, str],
        reason: str,
        author: str,
    ) -> str:
        page = await self._page(reference)
        if page.revision != revision:
            raise GatewayError(
                409,
                "knowledge_conflict",
                "Страница изменилась: прочитайте её снова через read_solution и возьмите "
                "новый revision",
                param="revision",
            )
        given = clean_changes(sections)
        changes: Sections = {
            name: text for name, text in given.items() if text != page.sections.get(name, "")
        }
        name = None if title is None else clean_title(title)
        name = None if name == page.title else name
        if not changes and name is None:
            raise GatewayError(
                400, "invalid_request_error", "Дополнение ничего не меняет в странице"
            )
        merge(name or page.title, page.sections, changes)
        note = clean_note(reason, "Причина правки", MAX_REASON, "reason")
        author = clean_note(author, "Автор", MAX_AUTHOR, "author")
        proposal = await self._store.propose(
            NewProposal(page.id, page.revision, name, changes, author, note)
        )
        logger.info("Агент: update_solution {} → {}", page.id, proposal.id)
        return _waiting(proposal)


def _waiting(proposal: Proposal) -> str:
    text = (
        "Записано и ждёт подтверждения: пользователь примет или отклонит это в ai_gateway, на "
        "вкладке «База знаний». До этого другие модели страницу не видят.\n"
        f"id: proposal:{proposal.id}"
    )
    if secrets := find_secrets(proposal.content.title, proposal.content.sections):
        places = ", ".join(
            f"«{'Название' if name == 'title' else SECTIONS[name][0]}»" for name in secrets
        )
        text += (
            f"\nВнимание: есть похожее на секрет: {places}. Скажите об этом пользователю: "
            "ключ или пароль надо убрать до подтверждения."
        )
    return text
