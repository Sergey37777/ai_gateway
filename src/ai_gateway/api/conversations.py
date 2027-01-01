"""`/api/conversations…` — диалоги чата, которые сохраняет Web UI (собственный API шлюза)."""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, Query
from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field
from starlette.responses import Response

from ai_gateway.api.deps import get_conversations
from ai_gateway.api.transcriptions import iso
from ai_gateway.conversations import (
    DEFAULT_LIMIT,
    MAX_CONTEXT,
    MAX_LIMIT,
    MAX_QUOTE,
    MAX_TITLE,
    MAX_VARIANTS,
    AssistantMessage,
    ChatSettings,
    Conversation,
    ConversationMeta,
    ConversationStore,
    DocumentLink,
    ImagePart,
    ImportOrigin,
    ListItem,
    ListQuery,
    Message,
    SearchLink,
    TranscriptionLink,
    Usage,
    UserMessage,
    Variants,
    message_json,
    settings_json,
)
from ai_gateway.db.session import decode_position, encode_position
from ai_gateway.errors import GatewayError, conversation_not_found
from ai_gateway.reasoning import ReasoningEffort
from ai_gateway.search.store import SourceKind
from ai_gateway.web_search.searx import MAX_URL
from ai_gateway.web_search.service import MAX_PAGE_TITLE, MAX_QUERIES, MAX_QUERY, MAX_SOURCES

router = APIRouter()


def no_nul(value: str) -> str:
    # PostgreSQL не хранит NUL ни в text, ни в jsonb: без проверки запрос упал бы с 500
    if "\x00" in value:
        raise ValueError("строка содержит символ NUL")
    return value


def _image_url(value: str) -> str:
    if not value.startswith("data:image/") or ";base64," not in value:
        raise ValueError("картинка — только base64 data URL (data:image/…;base64,…)")
    return value


Text = Annotated[str, AfterValidator(no_nul)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SettingsIn(_Strict):
    model: Annotated[Text, Field(min_length=1)]
    system_prompt: Text = ""
    temperature: Annotated[float, Field(ge=0, le=2)] | None = None
    max_tokens: Annotated[int, Field(ge=1)] | None = None
    reasoning_effort: ReasoningEffort | None = None
    web_search: bool = False

    def to_settings(self) -> ChatSettings:
        return ChatSettings(
            model=self.model,
            system_prompt=self.system_prompt,
            temperature=self.temperature,
            max_tokens=self.max_tokens,
            reasoning_effort=self.reasoning_effort,
            web_search=self.web_search,
        )


class ImageIn(_Strict):
    name: Text = ""
    data_url: Annotated[str, AfterValidator(no_nul), AfterValidator(_image_url)]


class UsageIn(_Strict):
    prompt_tokens: Annotated[int, Field(ge=0)]
    completion_tokens: Annotated[int, Field(ge=0)]


class UserMessageIn(_Strict):
    role: Literal["user"]
    text: Text
    images: list[ImageIn] = []
    variants: "VariantsIn | None" = None


class WebSourceIn(_Strict):
    """Страница, на которую опирается ответ; `text` — её начало."""

    # адрес становится ссылкой в ответе: только http(s)
    url: Annotated[Text, Field(pattern=r"^https?://", max_length=MAX_URL)]
    title: Annotated[Text, Field(max_length=MAX_PAGE_TITLE)]
    site: Annotated[Text, Field(max_length=255)]
    date: Annotated[str, Field(pattern=r"^\d{4}-\d\d-\d\d$")] | None
    text: Annotated[Text, Field(max_length=500)]
    full: bool


class WebIn(_Strict):
    """Ответ по интернету (этап 19): что искали и что нашли."""

    queries: Annotated[
        list[Annotated[Text, Field(min_length=1, max_length=MAX_QUERY)]],
        Field(min_length=1, max_length=MAX_QUERIES),
    ]
    sources: Annotated[list[WebSourceIn], Field(min_length=1, max_length=MAX_SOURCES)]
    # сколько страниц было в выдаче; у ответов до этапа 19.1 не указано
    found: Annotated[int, Field(ge=1)] | None = None


class AssistantMessageIn(_Strict):
    role: Literal["assistant"]
    text: Text
    reasoning: Text = ""
    status: Literal["done", "stopped", "error"]
    error: Text | None = None
    usage: UsageIn | None = None
    model: Text | None = None
    web: WebIn | None = None
    variants: "VariantsIn | None" = None


MessageIn = Annotated[UserMessageIn | AssistantMessageIn, Field(discriminator="role")]


class VariantsIn(_Strict):
    """Другие варианты сообщения (этап 20), каждый — с продолжением разговора."""

    index: Annotated[int, Field(ge=0)]
    others: Annotated[
        list[Annotated[list[MessageIn], Field(min_length=1)]],
        Field(min_length=1, max_length=MAX_VARIANTS - 1),
    ]


class DocumentIn(_Strict):
    """Вопрос к документу (этап 6): документ, выделенный фрагмент, контекст для модели."""

    id: uuid.UUID
    quote: str
    context: str


class TranscriptionIn(_Strict):
    """Вопрос к записи (этап 9): запись и контекст для модели."""

    id: uuid.UUID
    context: str


Seconds = Annotated[float, Field(ge=0, allow_inf_nan=False)]


class SourceIn(_Strict):
    """Находка `/api/search`, на которую опирается ответ."""

    kind: SourceKind
    id: uuid.UUID
    title: Text
    caption: Text
    created_at: Text
    text: Annotated[Text, Field(max_length=MAX_QUOTE)]
    # NaN разборщик JSON пропускает, а JSONB не хранит
    score: Annotated[float, Field(allow_inf_nan=False)]
    start: Seconds | None
    end: Seconds | None
    speakers: list[Text]
    char_start: int | None
    char_end: int | None
    message: int | None


class SearchIn(_Strict):
    """Ответ по архиву (этап 11): контекст для модели и найденные фрагменты."""

    context: str
    sources: Annotated[list[SourceIn], Field(min_length=1, max_length=50)]

    def to_link(self) -> SearchLink:
        return SearchLink(
            context=_bounded(self.context, MAX_CONTEXT, "context"),
            sources=tuple(s.model_dump(mode="json") for s in self.sources),
        )


class ImportedIn(_Strict):
    """Импортированный диалог (этап 6.3): источник, исходный id и исходные даты."""

    source: Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,32}$")]
    id: Annotated[Text, Field(min_length=1, max_length=200)]
    created_at: AwareDatetime
    updated_at: AwareDatetime

    def to_origin(self) -> ImportOrigin:
        # исходные часы могли «уйти назад» — изменение не раньше создания
        return ImportOrigin(
            source=self.source,
            id=self.id,
            created_at=self.created_at,
            updated_at=max(self.created_at, self.updated_at),
        )


class CreateIn(_Strict):
    title: str
    settings: SettingsIn
    messages: list[MessageIn]
    document: DocumentIn | None = None
    transcription: TranscriptionIn | None = None
    search: SearchIn | None = None
    imported: ImportedIn | None = None


class PatchIn(_Strict):
    title: str | None = None
    settings: SettingsIn | None = None


class TailIn(_Strict):
    revision: Annotated[int, Field(ge=0)]
    messages: list[MessageIn]


def _title(value: str) -> str:
    title = value.strip()
    if not title or len(title) > MAX_TITLE or "\x00" in title:
        raise GatewayError(
            400,
            "invalid_request_error",
            f"Название — от 1 до {MAX_TITLE} символов",
            param="title",
        )
    return title


def _bounded(value: str, limit: int, param: str) -> str:
    text = value.strip()
    if not text or len(text) > limit or "\x00" in text:
        raise GatewayError(
            400, "invalid_request_error", f"Поле {param} — от 1 до {limit} символов", param=param
        )
    return text


def _link(item: DocumentIn) -> DocumentLink:
    return DocumentLink(
        id=item.id,
        quote=_bounded(item.quote, MAX_QUOTE, "quote"),
        context=_bounded(item.context, MAX_CONTEXT, "context"),
    )


def _link_filter(value: str | None, param: str) -> uuid.UUID | None:
    if value is None:
        return None
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise GatewayError(
            400, "invalid_request_error", f"Некорректный id в параметре {param}", param=param
        ) from exc


def _variants(item: UserMessageIn | AssistantMessageIn) -> Variants | None:
    found = item.variants
    if found is None:
        return None
    if found.index > len(found.others) or any(tail[0].role != item.role for tail in found.others):
        raise GatewayError(
            400,
            "invalid_request_error",
            "Варианты сообщения начинаются с той же роли, index — место показанного среди них",
            param="variants",
        )
    return Variants(found.index, tuple(tuple(_message(m) for m in t) for t in found.others))


def _message(item: UserMessageIn | AssistantMessageIn) -> Message:
    variants = _variants(item)
    if isinstance(item, UserMessageIn):
        images = tuple(ImagePart(name=i.name, data_url=i.data_url) for i in item.images)
        return UserMessage(text=item.text, images=images, variants=variants)
    if item.status == "error" and not item.error:
        raise GatewayError(
            400, "invalid_request_error", "У ответа с ошибкой нужен текст ошибки", param="error"
        )
    return AssistantMessage(
        text=item.text,
        reasoning=item.reasoning,
        status=item.status,
        error=item.error,
        usage=None
        if item.usage is None
        else Usage(
            prompt_tokens=item.usage.prompt_tokens,
            completion_tokens=item.usage.completion_tokens,
        ),
        model=item.model,
        web=None if item.web is None else item.web.model_dump(mode="json", exclude_unset=True),
        variants=variants,
    )


def _id(value: uuid.UUID | None) -> str | None:
    return None if value is None else str(value)


def meta_json(meta: ConversationMeta) -> dict[str, object]:
    return {
        "id": str(meta.id),
        "title": meta.title,
        "settings": settings_json(meta.settings),
        "revision": meta.revision,
        "message_count": meta.message_count,
        "created_at": iso(meta.created_at),
        "updated_at": iso(meta.updated_at),
        "document_id": _id(meta.document_id),
        "quote": meta.quote,
        "context": meta.context,
        "transcription_id": _id(meta.transcription_id),
    }


def conversation_json(conversation: Conversation) -> dict[str, object]:
    sources = conversation.meta.sources
    return {
        **meta_json(conversation.meta),
        "sources": None
        if sources is None
        else [{**s, "deleted": uuid.UUID(str(s["id"])) in conversation.deleted} for s in sources],
        "messages": [message_json(m) for m in conversation.messages],
    }


def item_json(item: ListItem, *, search: bool) -> dict[str, object]:
    meta = item.meta
    body: dict[str, object] = {
        "id": str(meta.id),
        "title": meta.title,
        "model": meta.settings.model,
        "message_count": meta.message_count,
        "created_at": iso(meta.created_at),
        "updated_at": iso(meta.updated_at),
        "document_id": _id(meta.document_id),
        "quote": meta.quote,
        "transcription_id": _id(meta.transcription_id),
    }
    if search:
        body["snippet"] = item.snippet
    return body


def _parse_id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise conversation_not_found() from exc


Store = Annotated[ConversationStore, Depends(get_conversations)]


@router.post("/conversations", status_code=201)
async def create(body: CreateIn, store: Store) -> dict[str, object]:
    title = _title(body.title)
    messages = [_message(m) for m in body.messages]
    link = None if body.document is None else _link(body.document)
    asked = body.transcription
    if link is not None and asked is not None:
        raise GatewayError(
            400,
            "invalid_request_error",
            "Вопрос задаётся либо к документу, либо к записи",
            param="transcription",
        )
    linked = link is not None or asked is not None
    if linked and body.search is not None:
        raise GatewayError(
            400,
            "invalid_request_error",
            "Ответ по архиву не привязывается к документу или записи",
            param="search",
        )
    if (linked or body.search is not None) and body.imported is not None:
        raise GatewayError(
            400,
            "invalid_request_error",
            "Импортированный диалог не может быть вопросом к документу, записи или архиву",
            param="imported",
        )
    transcription = (
        None
        if asked is None
        else TranscriptionLink(asked.id, _bounded(asked.context, MAX_CONTEXT, "context"))
    )
    imported = None if body.imported is None else body.imported.to_origin()
    conversation = await store.create(
        title,
        body.settings.to_settings(),
        messages,
        link,
        imported,
        transcription,
        None if body.search is None else body.search.to_link(),
    )
    return conversation_json(conversation)


@router.get("/conversations")
async def list_conversations(
    store: Store,
    q: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    before: str | None = None,
    document: str | None = None,
    transcription: str | None = None,
    search: bool = False,
) -> dict[str, object]:
    if document is not None and transcription is not None:
        raise GatewayError(
            400,
            "invalid_request_error",
            "Нужен только один из параметров: document или transcription",
            param="transcription",
        )
    if search and (document is not None or transcription is not None):
        raise GatewayError(
            400,
            "invalid_request_error",
            "Параметр search не сочетается с document и transcription",
            param="search",
        )
    query = ListQuery(
        q=(q or "").strip() or None,
        limit=limit,
        before=decode_position(before) if before else None,
        document=_link_filter(document, "document"),
        transcription=_link_filter(transcription, "transcription"),
        search=search,
    )
    page = await store.list(query)
    return {
        "data": [item_json(i, search=query.q is not None) for i in page.items],
        "next": None if page.next is None else encode_position(*page.next),
    }


@router.get("/conversations/{cid}")
async def get_conversation(cid: str, store: Store) -> dict[str, object]:
    conversation = await store.get(_parse_id(cid))
    if conversation is None:
        raise conversation_not_found()
    return conversation_json(conversation)


@router.patch("/conversations/{cid}")
async def patch_conversation(cid: str, body: PatchIn, store: Store) -> dict[str, object]:
    conversation_id = _parse_id(cid)
    if body.title is None and body.settings is None:
        raise GatewayError(400, "invalid_request_error", "Нужно поле title или settings")
    meta = await store.update_meta(
        conversation_id,
        title=None if body.title is None else _title(body.title),
        settings=None if body.settings is None else body.settings.to_settings(),
    )
    if meta is None:
        raise conversation_not_found()
    return meta_json(meta)


@router.put("/conversations/{cid}/messages")
async def replace_tail(
    cid: str,
    store: Store,
    body: Annotated[TailIn, Body()],
    start: Annotated[int, Query(alias="from", ge=0)],
) -> dict[str, object]:
    conversation_id = _parse_id(cid)
    messages = [_message(m) for m in body.messages]
    meta = await store.replace_tail(
        conversation_id, revision=body.revision, start=start, messages=messages
    )
    return {
        "revision": meta.revision,
        "updated_at": iso(meta.updated_at),
        "message_count": meta.message_count,
    }


@router.delete("/conversations/{cid}", status_code=204)
async def delete_conversation(cid: str, store: Store) -> Response:
    if not await store.delete(_parse_id(cid)):
        raise conversation_not_found()
    return Response(status_code=204)
