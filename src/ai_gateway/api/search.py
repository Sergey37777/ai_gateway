"""`/api/search` — поиск по записям, документам и диалогам (этап 11)."""

import uuid
from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from ai_gateway.api.deps import get_indexer, get_projects, get_registry, get_search
from ai_gateway.errors import project_not_found
from ai_gateway.projects import ProjectStore
from ai_gateway.registry import ModelRegistry
from ai_gateway.search.indexer import Indexer
from ai_gateway.search.service import Hit, SearchService
from ai_gateway.search.store import SourceKind

router = APIRouter()


class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    # без поля — везде
    kinds: Annotated[list[SourceKind], Field(min_length=1)] | None = None
    limit: Annotated[int, Field(ge=1, le=50)] = 20
    # только материалы этого проекта (этап 16)
    project: uuid.UUID | None = None


def _hit(hit: Hit) -> dict[str, object]:
    found, chunk = hit.found, hit.found.chunk
    return {
        "kind": found.kind,
        "id": str(found.id),
        "title": found.title,
        # название и путь заголовков документа или вопрос, на который отвечает сообщение
        "caption": chunk.caption,
        "created_at": found.created_at.isoformat(),
        "text": chunk.text,
        "score": hit.score,
        "start": chunk.start_at,
        "end": chunk.end_at,
        "speakers": list(chunk.speakers),
        "char_start": chunk.char_start,
        "char_end": chunk.char_end,
        "message": chunk.message,
    }


@router.post("/search")
async def search(
    body: SearchRequest,
    service: Annotated[SearchService, Depends(get_search)],
    projects: Annotated[ProjectStore, Depends(get_projects)],
) -> dict[str, object]:
    sources = None
    if body.project is not None:
        sources = await projects.sources(body.project)
        if sources is None:
            raise project_not_found()
    result = await service.search(body.query, body.kinds, body.limit, sources)
    return {"mode": result.mode, "data": [_hit(hit) for hit in result.hits]}


@router.get("/search/status")
async def status(
    indexer: Annotated[Indexer, Depends(get_indexer)],
    registry: Annotated[ModelRegistry, Depends(get_registry)],
) -> dict[str, object]:
    name = registry.default_embedding
    current = await indexer.status()
    return {
        "enabled": name is not None,
        # False — модель настроена, но не отвечает: не скачана или Ollama не запущена
        "available": name is not None and indexer.available,
        "model": None if name is None else registry.resolve(name, "embedding").model,
        "total": current.total,
        "indexed": current.indexed,
        "failed": [asdict(f) | {"id": str(f.id)} for f in current.failed],
    }
