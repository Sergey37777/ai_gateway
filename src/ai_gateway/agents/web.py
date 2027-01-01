"""Поиск в интернете для агентов: за выключателем пользователя (этап 19)."""

from ai_gateway.errors import GatewayError
from ai_gateway.web_search.access import WebAccessStore
from ai_gateway.web_search.service import MAX_QUERY, WebSearch, WebSource


def _source(number: int, source: WebSource) -> str:
    lines = [f"[{number}] {source.title}", source.url]
    if source.date is not None:
        lines.append(f"Дата: {source.date}")
    if not source.full:
        lines.append("Страница не открылась, ниже только описание из поисковика.")
    return "\n".join([*lines, "", source.text])


class WebTools:
    def __init__(self, web: WebSearch, access: WebAccessStore) -> None:
        self._web = web
        self._access = access

    async def allowed(self) -> bool:
        return await self._access.get()

    async def search(self, query: str, limit: int) -> str:
        if not await self.allowed():
            raise GatewayError(
                403,
                "web_search_closed",
                "Поиск в интернете закрыт для агентов. Пользователь может открыть его на портале "
                "ai_gateway: вкладка «Подключение», «Архив для агентов»",
            )
        wanted = query.replace("\x00", "").strip()
        if not wanted or len(wanted) > MAX_QUERY:
            raise GatewayError(
                400, "invalid_request_error", f"Запрос — от 1 до {MAX_QUERY} символов"
            )
        answer = await self._web.search([wanted], limit)
        numbered = enumerate(answer.sources, 1)
        return "\n\n---\n\n".join(_source(n, source) for n, source in numbered)
