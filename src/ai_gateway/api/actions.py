"""`/api/actions` — задачи и решения из встреч (этап 17)."""

import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Response
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from ai_gateway.actions import (
    MAX_NOTE,
    MAX_TEXT,
    ActionChanges,
    ActionItem,
    ActionKind,
    ActionStatus,
    ActionStore,
    FoundAction,
    NewAction,
    Scope,
)
from ai_gateway.api.deps import get_actions
from ai_gateway.errors import (
    GatewayError,
    action_not_found,
    project_not_found,
    transcription_not_found,
)

router = APIRouter(prefix="/actions")
Store = Annotated[ActionStore, Depends(get_actions)]


def _no_nul(value: str) -> str:
    # PostgreSQL не хранит символ NUL
    if "\x00" in value:
        raise ValueError("Символ NUL недопустим")
    return value


Text = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TEXT),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=MAX_NOTE), AfterValidator(_no_nul)
]


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateRequest(Body):
    project: str | None = None
    transcription: str | None = None
    kind: ActionKind
    text: Text
    owner: Note = ""
    due: Note = ""
    due_date: date | None = None


class PatchRequest(Body):
    """Меняются только переданные поля; `due_date: null` — без даты."""

    kind: ActionKind = "task"
    status: ActionStatus = "open"
    text: Text = ""
    owner: Note = ""
    due: Note = ""
    due_date: date | None = None

    def changes(self) -> ActionChanges:
        given = self.model_fields_set
        changes = ActionChanges()
        if "kind" in given:
            changes["kind"] = self.kind
        if "status" in given:
            changes["status"] = self.status
        if "text" in given:
            changes["text"] = self.text
        if "owner" in given:
            changes["owner"] = self.owner
        if "due" in given:
            changes["due"] = self.due
        if "due_date" in given:
            changes["due_date"] = self.due_date
        return changes


class StatusRequest(Body):
    """«Принять все», «Отклонить все»."""

    items: Annotated[list[uuid.UUID], Field(min_length=1, max_length=5000)]
    status: Literal["open", "rejected"]


class Found(Body):
    kind: ActionKind
    text: Text
    owner: Note = ""
    due: Note = ""
    start: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None


class ScanRequest(Body):
    items: Annotated[list[Found], Field(max_length=500)]


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _scope(project: str | None, transcription: str | None) -> Scope:
    if project is not None and transcription is None:
        pid = _uuid(project)
        if pid is None:
            raise project_not_found()
        return Scope("project", pid)
    if transcription is not None and project is None:
        tid = _uuid(transcription)
        if tid is None:
            raise transcription_not_found(transcription)
        return Scope("transcription", tid)
    raise GatewayError(
        400, "invalid_request_error", "Укажите либо project, либо transcription", param="project"
    )


def _gone(scope: Scope) -> GatewayError:
    return project_not_found() if scope.kind == "project" else transcription_not_found(scope.id)


def _action_id(value: str) -> uuid.UUID:
    aid = _uuid(value)
    if aid is None:
        raise action_not_found()
    return aid


def _item(item: ActionItem) -> dict[str, object]:
    return {
        "id": str(item.id),
        "kind": item.kind,
        "status": item.status,
        "text": item.text,
        "owner": item.owner,
        "due": item.due,
        "due_date": None if item.due_date is None else item.due_date.isoformat(),
        "start": item.start,
        "original": item.original,
        "source": item.source,
        "transcription": None if item.transcription is None else str(item.transcription),
    }


@router.get("")
async def board(
    store: Store, project: str | None = None, transcription: str | None = None
) -> dict[str, object]:
    scope = _scope(project, transcription)
    found = await store.board(scope)
    if found is None:
        raise _gone(scope)
    return {
        "data": [_item(item) for item in found.items],
        "records": [
            {
                "id": str(record.id),
                "title": record.title,
                "scanned_at": record.scanned_at and record.scanned_at.isoformat(),
            }
            for record in found.records
        ],
    }


@router.post("", status_code=201)
async def create(body: CreateRequest, store: Store) -> dict[str, object]:
    scope = _scope(body.project, body.transcription)
    action = NewAction(body.kind, body.text, body.owner, body.due, body.due_date)
    item = await store.create(scope, action)
    if item is None:
        raise _gone(scope)
    return _item(item)


@router.patch("")
async def set_status(body: StatusRequest, store: Store) -> dict[str, int]:
    return {"updated": await store.set_status(body.items, body.status)}


@router.put("/scans/{transcription_id}")
async def save_scan(transcription_id: str, body: ScanRequest, store: Store) -> dict[str, int]:
    scope = _scope(None, transcription_id)
    found = [FoundAction(i.kind, i.text, i.owner, i.due, i.start) for i in body.items]
    added = await store.save_scan(scope.id, found)
    if added is None:
        raise _gone(scope)
    return {"added": added}


@router.patch("/{action_id}")
async def update(action_id: str, body: PatchRequest, store: Store) -> dict[str, object]:
    item = await store.update(_action_id(action_id), body.changes())
    if item is None:
        raise action_not_found()
    return _item(item)


@router.delete("/{action_id}", status_code=204)
async def delete(action_id: str, store: Store) -> Response:
    if not await store.delete(_action_id(action_id)):
        raise action_not_found()
    return Response(status_code=204)
