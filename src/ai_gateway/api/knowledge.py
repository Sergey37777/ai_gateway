"""`/api/knowledge` — страницы базы знаний и подтверждение предложений (этап 18)."""

import asyncio
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from loguru import logger
from pydantic import BaseModel, ConfigDict, StringConstraints

from ai_gateway.api.deps import get_knowledge, get_search, get_search_store
from ai_gateway.errors import GatewayError, knowledge_not_found
from ai_gateway.knowledge import (
    KnowledgeStore,
    Page,
    Proposal,
    Section,
    Sections,
    Version,
    apply_changes,
    clean_changes,
    clean_title,
    merge,
    render,
)
from ai_gateway.search.pages import find_pages
from ai_gateway.search.service import SearchService
from ai_gateway.search.store import SearchStore
from ai_gateway.secrets_check import find_secrets

router = APIRouter(prefix="/knowledge")
Store = Annotated[KnowledgeStore, Depends(get_knowledge)]
Index = Annotated[SearchStore, Depends(get_search_store)]
Search = Annotated[SearchService, Depends(get_search)]

SIMILAR = 3


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TextBody(Body):
    title: str
    sections: dict[Section, str]

    def clean(self) -> tuple[str, Sections]:
        title = clean_title(self.title)
        return title, merge(title, {}, clean_changes(self.sections))


# черновик бывает длиннее предела страницы, но не бесконечным
Draft = Annotated[str, StringConstraints(max_length=100_000)]


class CheckRequest(Body):
    """Черновик как есть: пустой и слишком длинный — не ошибка."""

    title: Draft
    sections: dict[Section, Draft]


class SaveRequest(TextBody):
    revision: int


class AcceptRequest(TextBody):
    """Текст, который видел пользователь; `revision` — страницы на экране, у новой `null`."""

    revision: int | None
    project: uuid.UUID | None = None


class RestoreRequest(Body):
    revision: int
    version: int


class ProjectRequest(Body):
    project: uuid.UUID | None


def _id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError:
        raise knowledge_not_found() from None


def _found[T](value: T | None) -> T:
    if value is None:
        raise knowledge_not_found()
    return value


def _head(page: Page) -> dict[str, object]:
    return {
        "id": str(page.id),
        "title": page.title,
        "project": None if page.project is None else str(page.project),
        "revision": page.revision,
        "updated_at": page.updated_at.isoformat(),
    }


def _version(version: Version) -> dict[str, object]:
    return {
        "revision": version.revision,
        "author": version.author,
        "reason": version.reason,
        "created_at": version.created_at.isoformat(),
    }


async def _page(page: Page, store: KnowledgeStore, index: SearchStore) -> dict[str, object]:
    versions, searchable = await asyncio.gather(
        store.versions(page.id), index.is_current("knowledge", page.id)
    )
    return {
        **_head(page),
        "sections": page.sections,
        "text": render(page.title, page.sections),
        "created_at": page.created_at.isoformat(),
        "searchable": searchable,
        "versions": [_version(v) for v in versions],
    }


def _result(proposal: Proposal, page: Page | None) -> tuple[str, Sections]:
    """Название и текст после принятия — поверх нынешней страницы."""
    content = proposal.content
    title = content.title or ("" if page is None else page.title)
    return title, apply_changes({} if page is None else page.sections, content.sections)


@router.get("")
async def board(store: Store) -> dict[str, object]:
    pages, proposals = await asyncio.gather(store.pages(), store.proposals())
    known = {page.id: page for page in pages}
    return {
        "pages": [_head(page) for page in pages],
        "proposals": [
            {
                "id": str(p.id),
                "page": None if p.content.page is None else str(p.content.page),
                "title": _result(p, None if p.content.page is None else known.get(p.content.page))[
                    0
                ],
                "author": p.content.author,
                "created_at": p.created_at.isoformat(),
            }
            for p in proposals
        ],
    }


@router.get("/pages/{page_id}")
async def page(page_id: str, store: Store, index: Index) -> dict[str, object]:
    return await _page(_found(await store.page(_id(page_id))), store, index)


@router.put("/pages/{page_id}")
async def save(page_id: str, body: SaveRequest, store: Store, index: Index) -> dict[str, object]:
    title, sections = body.clean()
    saved = await store.save(_id(page_id), body.revision, title, sections)
    return await _page(_found(saved), store, index)


@router.delete("/pages/{page_id}", status_code=204)
async def delete(page_id: str, store: Store) -> Response:
    if not await store.delete(_id(page_id)):
        raise knowledge_not_found()
    return Response(status_code=204)


async def _old(store: KnowledgeStore, pid: uuid.UUID, revision: int) -> Version:
    versions = await store.versions(pid)
    return _found(next((v for v in versions if v.revision == revision), None))


@router.get("/pages/{page_id}/versions/{revision}")
async def version(page_id: str, revision: int, store: Store) -> dict[str, object]:
    old = await _old(store, _id(page_id), revision)
    return {
        **_version(old),
        "title": old.title,
        "sections": old.sections,
        "text": render(old.title, old.sections),
    }


@router.post("/pages/{page_id}/restore")
async def restore(
    page_id: str, body: RestoreRequest, store: Store, index: Index
) -> dict[str, object]:
    pid = _id(page_id)
    old = await _old(store, pid, body.version)
    reason = f"Возвращена версия {old.revision}"
    saved = await store.save(pid, body.revision, old.title, old.sections, reason)
    return await _page(_found(saved), store, index)


@router.put("/pages/{page_id}/project")
async def set_project(
    page_id: str, body: ProjectRequest, store: Store, index: Index
) -> dict[str, object]:
    moved = await store.set_project(_id(page_id), body.project)
    return await _page(_found(moved), store, index)


@router.post("/check")
async def check(body: CheckRequest) -> dict[str, object]:
    """Похожее на секреты в черновике; ничего не хранится."""
    return {"warnings": find_secrets(body.title, body.sections)}


async def _similar(search: SearchService, store: KnowledgeStore, query: str) -> list[Page]:
    try:
        return await find_pages(search, store, query[:1000], SIMILAR)
    except GatewayError as error:
        # подсказка не стоит того, чтобы не показать само предложение
        logger.warning("Похожие страницы не найдены: {}", error.message)
        return []


@router.get("/proposals/{proposal_id}")
async def proposal(
    proposal_id: str, store: Store, index: Index, search: Search
) -> dict[str, object]:
    found = _found(await store.proposal(_id(proposal_id)))
    content = found.content
    current = None if content.page is None else _found(await store.page(content.page))
    title, sections = _result(found, current)
    similar = (
        await _similar(search, store, f"{title}\n{sections.get('problem', '')}")
        if current is None
        else []
    )
    return {
        "id": str(found.id),
        "page": None if current is None else await _page(current, store, index),
        "base_revision": content.base_revision,
        "title": title,
        "sections": sections,
        "text": render(title, sections),
        "author": content.author,
        "reason": content.reason,
        "created_at": found.created_at.isoformat(),
        "similar": [{"id": str(p.id), "title": p.title} for p in similar],
        "warnings": find_secrets(content.title, content.sections),
    }


@router.post("/proposals/{proposal_id}/accept")
async def accept(
    proposal_id: str, body: AcceptRequest, store: Store, index: Index
) -> dict[str, object]:
    pid = _id(proposal_id)
    found = _found(await store.proposal(pid))
    if found.content.page is not None and body.project is not None:
        raise GatewayError(
            400, "invalid_request_error", "Проект выбирают на самой странице", param="project"
        )
    title, sections = body.clean()
    page = await store.accept(pid, body.revision, title, sections, body.project)
    return await _page(_found(page), store, index)


@router.delete("/proposals/{proposal_id}", status_code=204)
async def reject(proposal_id: str, store: Store) -> Response:
    if not await store.reject(_id(proposal_id)):
        raise knowledge_not_found()
    return Response(status_code=204)
