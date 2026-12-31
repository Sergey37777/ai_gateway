"""`/api/projects` — проекты и их материалы (этап 16)."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from ai_gateway.api.agents import MaterialRef
from ai_gateway.api.deps import get_projects
from ai_gateway.errors import project_not_found
from ai_gateway.projects import (
    MAX_HINT,
    MAX_INSTRUCTIONS,
    MAX_NAME,
    ItemRef,
    Project,
    ProjectChanges,
    ProjectFields,
    ProjectStore,
)

router = APIRouter(prefix="/projects")
Store = Annotated[ProjectStore, Depends(get_projects)]


def _no_nul(value: str) -> str:
    # PostgreSQL не хранит символ NUL
    if "\x00" in value:
        raise ValueError("Символ NUL недопустим")
    return value


def _text(limit: int, minimum: int = 0) -> tuple[StringConstraints, AfterValidator]:
    length = StringConstraints(strip_whitespace=True, min_length=minimum, max_length=limit)
    return length, AfterValidator(_no_nul)


Name = Annotated[str, *_text(MAX_NAME, 1)]
Hint = Annotated[str, *_text(MAX_HINT)]
Instructions = Annotated[str, *_text(MAX_INSTRUCTIONS)]
Model = Annotated[str, *_text(MAX_NAME, 1)]


class CreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    hint: Hint = ""
    instructions: Instructions = ""
    model: Model | None = None


class PatchRequest(BaseModel):
    """Меняются только переданные поля; `model: null` — модель не задана."""

    model_config = ConfigDict(extra="forbid")

    name: Name = ""
    hint: Hint = ""
    instructions: Instructions = ""
    model: Model | None = None

    def changes(self) -> ProjectChanges:
        changes = ProjectChanges()
        given = self.model_fields_set
        if "name" in given:
            changes["name"] = self.name
        if "hint" in given:
            changes["hint"] = self.hint
        if "instructions" in given:
            changes["instructions"] = self.instructions
        if "model" in given:
            changes["model"] = self.model
        return changes


class MoveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[MaterialRef], Field(min_length=1, max_length=5000)]
    # null — убрать из проекта
    project: uuid.UUID | None


def _item(item: ItemRef) -> dict[str, str]:
    kind, sid = item
    return {"kind": kind, "id": str(sid)}


def _project(project: Project) -> dict[str, object]:
    fields = project.fields
    return {
        "id": str(project.id),
        "name": fields.name,
        "hint": fields.hint,
        "instructions": fields.instructions,
        "model": fields.model,
        "created_at": project.created_at.isoformat(),
        "items": [_item(item) for item in project.items],
    }


def _parse_id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise project_not_found() from exc


@router.get("")
async def list_projects(store: Store) -> dict[str, object]:
    return {"data": [_project(project) for project in await store.all_projects()]}


@router.post("", status_code=201)
async def create(body: CreateRequest, store: Store) -> dict[str, object]:
    fields = ProjectFields(body.name, body.hint, body.instructions, body.model)
    return _project(await store.create(fields))


@router.get("/materials")
async def materials(store: Store) -> dict[str, object]:
    return {
        "data": [
            {
                **_item((m.kind, m.id)),
                "title": m.title,
                "created_at": m.created_at.isoformat(),
                "answer": m.answer,
                "project": None if m.project is None else str(m.project),
            }
            for m in await store.materials()
        ]
    }


@router.put("/materials")
async def move(body: MoveRequest, store: Store) -> dict[str, int]:
    updated = await store.move([(item.kind, item.id) for item in body.items], body.project)
    if updated is None:
        raise project_not_found()
    return {"updated": updated}


@router.patch("/{project_id}")
async def update(project_id: str, body: PatchRequest, store: Store) -> dict[str, object]:
    project = await store.update(_parse_id(project_id), body.changes())
    if project is None:
        raise project_not_found()
    return _project(project)


@router.delete("/{project_id}", status_code=204)
async def delete(project_id: str, store: Store) -> Response:
    if not await store.delete(_parse_id(project_id)):
        raise project_not_found()
    return Response(status_code=204)
