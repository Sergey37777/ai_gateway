"""OpenRouter: чат, каталог с ценами и расход по ключу (этап 13)."""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

import httpx
from loguru import logger

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.openai_proxy import LOG_LIMIT, OpenAiProxy
from ai_gateway.errors import GatewayError, model_unavailable
from ai_gateway.reasoning import EFFORTS, ReasoningEffort, parse_effort
from ai_gateway.registry import CloudSpec

BASE_URL = "https://openrouter.ai/api/v1"
_PER_MILLION = 1_000_000


@dataclass(frozen=True, slots=True)
class CloudOffer:
    """Модель каталога; цены — USD за миллион токенов."""

    id: str
    title: str
    context_length: int
    input_price: float
    output_price: float
    vision: bool
    tools: bool
    efforts: tuple[ReasoningEffort, ...] | None
    default_effort: ReasoningEffort | None


def parse_reasoning(
    raw: object, parameters: Sequence[object]
) -> tuple[tuple[ReasoningEffort, ...] | None, ReasoningEffort | None]:
    """Допустимые уровни рассуждений (от слабого) и уровень, когда он не задан.

    Уровни `None` — неизвестны: модель рассуждает, но каталог их не называет. Пустые — выбирать
    нечего: не рассуждает или рассуждает всегда одинаково.
    """
    if "reasoning" not in parameters:
        return (), None
    if not isinstance(raw, dict):
        return None, None
    mandatory = raw.get("mandatory") is True
    enabled = raw.get("default_enabled")
    efforts: tuple[ReasoningEffort, ...] | None
    supported = raw.get("supported_efforts")
    if isinstance(supported, list):
        efforts = tuple(effort for effort in EFFORTS if effort in supported)
    elif supported is None and "supported_efforts" in raw:
        efforts = EFFORTS  # так каталог отмечает «любой уровень»
    else:
        efforts = () if mandatory else None
    if efforts is not None and mandatory:
        # отключить нельзя: такой запрос модель отклонит
        efforts = tuple(effort for effort in efforts if effort != "none")
    if not mandatory and enabled is False:
        return efforts, "none"
    default = parse_effort(raw.get("default_effort"))
    known = (mandatory or enabled is True) and efforts is not None and default in efforts
    return efforts, default if known else None


def _price(pricing: Mapping[str, object], key: str) -> float | None:
    try:
        value = float(str(pricing.get(key)))
    except ValueError:
        return None
    # -1 — цена зависит от того, какую модель выберет OpenRouter
    return round(value * _PER_MILLION, 6) if value >= 0 else None


def parse_offer(raw: object) -> CloudOffer | None:
    """Запись каталога; не чат, пакетная обработка, псевдоним или нет цены — `None`."""
    if not isinstance(raw, dict):
        return None
    model_id, title, context = raw.get("id"), raw.get("name"), raw.get("context_length")
    pricing, architecture = raw.get("pricing"), raw.get("architecture")
    if (
        not isinstance(model_id, str)
        or not isinstance(title, str)
        or not isinstance(context, int)
        or not isinstance(pricing, dict)
        or not isinstance(architecture, dict)
        or context < 2048
        or model_id.startswith("~")
        or model_id.endswith(":batch")
        or architecture.get("output_modalities") != ["text"]
    ):
        return None
    input_price, output_price = _price(pricing, "prompt"), _price(pricing, "completion")
    if input_price is None or output_price is None:
        return None
    parameters = raw.get("supported_parameters") or []
    efforts, default_effort = parse_reasoning(raw.get("reasoning"), parameters)
    return CloudOffer(
        id=model_id,
        title=title,
        context_length=context,
        input_price=input_price,
        output_price=output_price,
        vision="image" in (architecture.get("input_modalities") or []),
        tools="tools" in parameters,
        efforts=efforts,
        default_effort=default_effort,
    )


class OpenRouterClient(OpenAiProxy[CloudSpec]):
    label = "OpenRouter"
    path = "/chat/completions"
    bad_response = "OpenRouter вернул некорректный ответ"

    def __init__(
        self,
        key: Callable[[], str | None],
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(
            httpx.AsyncClient(
                base_url=BASE_URL,
                timeout=httpx.Timeout(connect=10.0, read=300.0, write=60.0, pool=10.0),
                transport=transport,
            )
        )
        self._key = key

    def headers(self) -> dict[str, str]:
        key = self._key()
        return {} if key is None else {"Authorization": f"Bearer {key}"}

    def map_error(
        self,
        spec: CloudSpec | None,
        status: int | None,
        message: str,
        raw: str,
        headers: Mapping[str, str],
    ) -> GatewayError:
        logger.warning("OpenRouter: статус {}, тело {}", status, raw[:LOG_LIMIT])
        if status == 401:
            # не 401: клиент решил бы, что не подошёл ключ самого шлюза
            return GatewayError(502, "cloud_key_rejected", "OpenRouter не принял ключ")
        if status == 402:
            return GatewayError(402, "cloud_no_credits", "На счёте OpenRouter не хватает средств")
        if status == 403:
            return GatewayError(403, "cloud_forbidden", f"OpenRouter отклонил запрос: {message}")
        if status == 404:
            return model_unavailable(f"OpenRouter не может выполнить запрос: {message}")
        if status == 429:
            retry = headers.get("retry-after")
            return GatewayError(
                429,
                "rate_limited",
                "Облачная модель перегружена или исчерпан лимит запросов: повторите позже "
                "или выберите другую",
                headers=None if retry is None else {"Retry-After": retry},
            )
        if status in (400, 413, 422):
            return GatewayError(400, "invalid_request_error", message)
        if status == 408:
            return GatewayError(504, "upstream_timeout", "Облачная модель не ответила вовремя")
        if status == 503:
            return model_unavailable("Облачная модель сейчас недоступна")
        return GatewayError(502, "upstream_error", f"Ошибка OpenRouter: {message[:200]}")

    def map_transport_error(self, error: httpx.TransportError) -> GatewayError:
        if isinstance(error, httpx.ConnectError | httpx.ConnectTimeout):
            return model_unavailable("OpenRouter недоступен: проверьте интернет на шлюзе")
        if isinstance(error, httpx.TimeoutException):
            return GatewayError(504, "upstream_timeout", "OpenRouter не ответил вовремя")
        return GatewayError(502, "upstream_error", "Соединение с OpenRouter прервано")

    async def _get(self, path: str, headers: dict[str, str]) -> JsonObject:
        try:
            response = await self._client.get(path, headers=headers, timeout=20.0)
        except httpx.TransportError as error:
            raise self.map_transport_error(error) from error
        if response.status_code != 200:
            raise self.map_error(
                None, response.status_code, "нет ответа", response.text, response.headers
            )
        return self.parse_object(response.text)

    async def month_usage(self, key: str) -> float:
        """Расход по ключу за текущий месяц (UTC), USD; заодно проверка ключа."""
        body = await self._get("/key", {"Authorization": f"Bearer {key}"})
        data = body.get("data")
        usage = data.get("usage_monthly") if isinstance(data, dict) else None
        if not isinstance(usage, int | float):
            raise GatewayError(502, "upstream_error", "OpenRouter не сообщил расход по ключу")
        return float(usage)

    async def offers(self) -> list[CloudOffer]:
        """Чат-модели каталога; ключ не нужен и не отправляется."""
        data = (await self._get("/models", {})).get("data")
        offers = [parse_offer(raw) for raw in data] if isinstance(data, list) else []
        return [offer for offer in offers if offer is not None]
