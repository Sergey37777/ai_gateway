"""Инструменты агентов: поиск, чтение и список открытых материалов, ответы — текстом (этап 15).

О протоколе MCP этот модуль не знает — его добавляет `server.py`.
"""

import asyncio
import re
import uuid
from collections.abc import Collection

from loguru import logger

from ai_gateway.agents.store import KINDS, AgentAccessStore, Material
from ai_gateway.agents.text import (
    Page,
    clock,
    conversation_page,
    document_page,
    transcription_page,
)
from ai_gateway.conversations import ConversationStore
from ai_gateway.documents import DocumentStore
from ai_gateway.errors import GatewayError
from ai_gateway.search.service import Hit, SearchService
from ai_gateway.search.store import MaterialKind, SourceKind
from ai_gateway.store import TranscriptionStore

NAMES: dict[SourceKind, str] = {
    "transcription": "Запись",
    "document": "Документ",
    "conversation": "Диалог",
    "knowledge": "Решение",
}
NOTHING_OPEN = (
    "Владелец архива пока не открыл агентам ни одного материала. "
    "Это делается в ai_gateway на вкладке «Подключение»."
)
_CLOCK = re.compile(r"(?:(\d{1,3}):)?(\d{1,3}):(\d{2}(?:\.\d+)?)", re.ASCII)
_SECONDS = re.compile(r"\d{1,9}(?:\.\d+)?", re.ASCII)
_WHOLE = re.compile(r"(\d{1,9})(?:\.0+)?", re.ASCII)
_MESSAGE = re.compile(r"(\d{1,9})(?:\.0+|\+(\d{1,9}))?", re.ASCII)


def _wrong_start(expected: str) -> GatewayError:
    return GatewayError(400, "invalid_start", f"Неверный start: нужен {expected}", param="start")


def _not_found() -> GatewayError:
    return GatewayError(
        404,
        "material_not_found",
        "Материал не найден или не открыт агентам. Возьмите id из search_archive или "
        "list_materials.",
        param="id",
    )


def _reference(kind: SourceKind, sid: uuid.UUID) -> str:
    return f"{kind}:{sid}"


def _parse_reference(value: str) -> tuple[MaterialKind, uuid.UUID]:
    name, _, raw = value.strip().partition(":")
    try:
        return next(kind for kind in KINDS if kind == name), uuid.UUID(raw)
    except (StopIteration, ValueError):
        raise GatewayError(
            400,
            "invalid_id",
            "Неверный id: нужна строка вида document:<uuid> из search_archive или list_materials",
            param="id",
        ) from None


def _place(hit: Hit) -> tuple[str, str]:
    """Где нашлось — для человека и `start` для чтения."""
    chunk = hit.found.chunk
    if chunk.start_at is not None:
        end = chunk.start_at if chunk.end_at is None else chunk.end_at
        return f"{clock(chunk.start_at)}–{clock(end)}", str(chunk.start_at)
    if chunk.message is not None:
        return f"сообщение {chunk.message + 1}", str(chunk.message + 1)
    # подпись документа — его название и путь заголовков
    return chunk.caption, str(chunk.char_start or 0)


class ArchiveTools:
    def __init__(
        self,
        access: AgentAccessStore,
        search: SearchService,
        records: TranscriptionStore,
        documents: DocumentStore,
        conversations: ConversationStore,
    ) -> None:
        self._access = access
        self._search = search
        self._records = records
        self._documents = documents
        self._conversations = conversations

    async def search(self, query: str, kinds: Collection[MaterialKind] | None, limit: int) -> str:
        sources = await self._access.sources()
        if not sources:
            if not any(m.allowed for m in await self._access.materials()):
                return NOTHING_OPEN
            return "Открытые материалы ещё не подготовлены к поиску. Повторите через минуту."
        result = await self._search.search(query, kinds, limit, sources)
        logger.info("Агент: search_archive, найдено {}", len(result.hits))
        if not result.hits:
            return "Ничего не найдено. Попробуйте другие слова или list_materials."
        blocks = []
        for number, hit in enumerate(result.hits, 1):
            found = hit.found
            place, start = _place(hit)
            blocks.append(
                f"{number}. {NAMES[found.kind]} «{found.title}», {found.created_at:%Y-%m-%d}, "
                f"{place}\nid: {_reference(found.kind, found.id)}  start: {start}\n"
                f"{found.chunk.text}"
            )
        return "\n\n".join(blocks)

    async def read(self, reference: str, start: str | float | None) -> str:
        kind, sid = _parse_reference(reference)
        material = await self._access.find(kind, sid)
        page = None if material is None else await self._page(material, str(start or 0).strip())
        if material is None or page is None:
            raise _not_found()
        logger.info("Агент: read_material {} {}, знаков {}", kind, sid, len(page.text))
        title = f"{NAMES[kind]} «{material.title}», {material.created_at:%Y-%m-%d}"
        text = f"{title}\n\n{page.text or '(пусто)'}"
        if page.next is None:
            return text
        return f"{text}\n\n[Это не конец. Следующая часть — start: {page.next} ]"

    async def _page(self, material: Material, start: str) -> Page | None:
        """Часть материала; `None` — его успели удалить. Разбор длинного — в потоке."""
        if material.kind == "transcription":
            seconds = _seconds(start)
            result = await self._records.get_result(material.id)
            if result is None:
                return None
            speakers = await self._records.get_speakers(material.id)
            return await asyncio.to_thread(transcription_page, result, speakers, seconds)
        if material.kind == "document":
            whole = _WHOLE.fullmatch(start)
            if whole is None:
                raise _wrong_start("номер знака из прошлого ответа")
            document = await self._documents.get(material.id)
            if document is None:
                return None
            return await asyncio.to_thread(document_page, document.text, int(whole[1]))
        place = _MESSAGE.fullmatch(start)
        if place is None:
            raise _wrong_start("номер сообщения")
        dialog = await self._conversations.get(material.id)
        if dialog is None:
            return None
        # без start — с первого сообщения
        return conversation_page(dialog.messages, int(place[1]) or 1, int(place[2] or 0))

    async def list(
        self, kind: MaterialKind | None, title: str | None, limit: int, offset: int
    ) -> str:
        opened = [m for m in await self._access.materials() if m.allowed]
        if not opened:
            return NOTHING_OPEN
        wanted = (title or "").strip().casefold()
        found = [
            m for m in opened if (kind is None or m.kind == kind) and wanted in m.title.casefold()
        ]
        shown = found[offset : offset + limit]
        logger.info("Агент: list_materials, показано {} из {}", len(shown), len(found))
        if not shown:
            return "Подходящих материалов нет."
        lines = [
            f"- {m.created_at:%Y-%m-%d} {NAMES[m.kind]} «{m.title}»\n"
            f"  id: {_reference(m.kind, m.id)}"
            for m in shown
        ]
        end = offset + len(shown)
        more = f"\n\nПоказано до {end} из {len(found)}, дальше — offset={end}"
        return "\n".join(lines) + (more if end < len(found) else "")


def _seconds(start: str) -> float:
    if _SECONDS.fullmatch(start):
        return float(start)
    parts = _CLOCK.fullmatch(start)
    if parts is None:
        raise _wrong_start("секунда записи или время ЧЧ:ММ:СС")
    return int(parts[1] or 0) * 3600 + int(parts[2]) * 60 + float(parts[3])
