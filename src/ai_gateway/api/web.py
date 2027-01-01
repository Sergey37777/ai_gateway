"""`/api/web` — поиск в интернете для чата и выключатель для агентов (этап 19)."""

from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from ai_gateway.api.conversations import no_nul
from ai_gateway.api.deps import get_web_access, get_web_search
from ai_gateway.errors import GatewayError
from ai_gateway.web_search.access import WebAccessStore
from ai_gateway.web_search.service import MAX_QUERIES, MAX_QUERY, WebSearch

router = APIRouter(prefix="/web")
Access = Annotated[WebAccessStore, Depends(get_web_access)]


class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    queries: Annotated[
        list[
            Annotated[
                str,
                StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_QUERY),
                AfterValidator(no_nul),
            ]
        ],
        Field(min_length=1, max_length=MAX_QUERIES),
    ]


class AgentsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    allowed: bool


@router.post("/search")
async def search(
    body: SearchRequest, web: Annotated[WebSearch | None, Depends(get_web_search)]
) -> dict[str, object]:
    if web is None:
        raise GatewayError(
            404,
            "web_search_disabled",
            "Поиск в интернете не настроен: на сервере не задан AIGW_SEARCH_URL",
        )
    return {"sources": [asdict(source) for source in await web.search(body.queries)]}


@router.get("/agents")
async def agents(access: Access) -> dict[str, bool]:
    return {"allowed": await access.get()}


@router.put("/agents")
async def set_agents(body: AgentsRequest, access: Access) -> dict[str, bool]:
    await access.set(body.allowed)
    return {"allowed": body.allowed}
