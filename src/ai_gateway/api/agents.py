"""`/api/agents` — какие материалы архива открыты агентам (этап 15)."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field

from ai_gateway.agents.store import AgentAccessStore
from ai_gateway.api.deps import get_agent_access
from ai_gateway.search.store import MaterialKind

router = APIRouter(prefix="/agents")


class MaterialRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: MaterialKind
    id: uuid.UUID


class AccessRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[MaterialRef], Field(min_length=1, max_length=5000)]
    allowed: bool


@router.get("/materials")
async def materials(
    access: Annotated[AgentAccessStore, Depends(get_agent_access)],
) -> dict[str, object]:
    return {
        "data": [
            {
                "kind": m.kind,
                "id": str(m.id),
                "title": m.title,
                "created_at": m.created_at.isoformat(),
                "allowed": m.allowed,
            }
            for m in await access.materials()
        ]
    }


@router.put("/materials")
async def set_allowed(
    body: AccessRequest, access: Annotated[AgentAccessStore, Depends(get_agent_access)]
) -> dict[str, int]:
    items = [(item.kind, item.id) for item in body.items]
    return {"updated": await access.set_allowed(items, body.allowed)}
