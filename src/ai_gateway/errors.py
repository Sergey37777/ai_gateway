"""Ошибки шлюза в формате OpenAI: `{"error": {message, type, param, code}}`."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from loguru import logger
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse, Response


class GatewayError(Exception):
    """Ошибка, которая отдаётся клиенту как есть, с HTTP-статусом и кодом OpenAI."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        param: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.param = param
        self.headers = headers

    @property
    def error_type(self) -> str:
        """Поле `type` в теле ошибки OpenAI."""
        if self.status_code == 401:
            return "authentication_error"
        if self.status_code >= 500:
            return "server_error"
        return "invalid_request_error"

    def to_body(self) -> dict[str, dict[str, str | None]]:
        """Тело ответа в формате OpenAI."""
        return {
            "error": {
                "message": self.message,
                "type": self.error_type,
                "param": self.param,
                "code": self.code,
            }
        }


def model_unavailable(message: str) -> GatewayError:
    """503: модель не удалось загрузить или ей не хватило памяти; клиент может повторить."""
    return GatewayError(503, "model_unavailable", message, headers={"Retry-After": "30"})


def database_unavailable() -> GatewayError:
    """503: PostgreSQL недоступна (история и очередь); клиент может повторить."""
    return GatewayError(
        503, "database_unavailable", "База данных недоступна", headers={"Retry-After": "5"}
    )


def transcription_not_found(tid: object) -> GatewayError:
    return GatewayError(404, "transcription_not_found", f"Распознавание '{tid}' не найдено")


def linked_transcription_not_found() -> GatewayError:
    """404: запись, к которой задают вопрос (этап 9), удалена."""
    return GatewayError(
        404, "transcription_not_found", "Запись не найдена", param="transcription.id"
    )


def transcription_conflict() -> GatewayError:
    """409: `revision` не совпал — расшифровку исправили в другой вкладке (этап 8)."""
    return GatewayError(
        409, "transcription_conflict", "Запись изменена в другом месте — загрузите её заново"
    )


def conversation_not_found() -> GatewayError:
    return GatewayError(404, "conversation_not_found", "Диалог не найден")


def project_not_found() -> GatewayError:
    return GatewayError(404, "project_not_found", "Проект не найден — возможно, его удалили")


def action_not_found() -> GatewayError:
    return GatewayError(404, "action_not_found", "Пункт не найден — возможно, его удалили")


def knowledge_not_found() -> GatewayError:
    return GatewayError(
        404, "knowledge_not_found", "Страницы или предложения больше нет — возможно, их удалили"
    )


def knowledge_conflict() -> GatewayError:
    """409: `revision` не совпал — страницу базы знаний изменили (этап 18)."""
    return GatewayError(409, "knowledge_conflict", "Страница изменилась — загрузите её заново")


def knowledge_queue_full(limit: int) -> GatewayError:
    return GatewayError(
        409,
        "knowledge_queue_full",
        f"Подтверждения ждут уже {limit} предложений: сначала разберите их в ai_gateway",
    )


def conversation_conflict() -> GatewayError:
    """409: `revision` не совпал — диалог изменили в другой вкладке или на другом устройстве."""
    return GatewayError(
        409, "conversation_conflict", "Диалог изменён в другом месте — загрузите его заново"
    )


def conversation_exists() -> GatewayError:
    """409: диалог с этими `source + id` уже импортирован (этап 6.3)."""
    return GatewayError(409, "conversation_exists", "Диалог уже импортирован")


def document_not_found(param: str | None = None) -> GatewayError:
    return GatewayError(404, "document_not_found", "Документ не найден", param=param)


def document_conflict() -> GatewayError:
    """409: `revision` не совпал — документ изменили в другой вкладке или на другом устройстве."""
    return GatewayError(
        409, "document_conflict", "Документ изменён в другом месте — загрузите его заново"
    )


def installed_model_not_found(name: str) -> GatewayError:
    return GatewayError(404, "model_not_found", f"Модель '{name}' не установлена из каталога")


def model_exists(name: str) -> GatewayError:
    """409: имя занято другой моделью, алиасом или идущей установкой (этап 12)."""
    return GatewayError(409, "model_exists", f"Имя '{name}' уже занято", param="name")


def invalid_state(message: str) -> GatewayError:
    """409: действие не подходит к текущему статусу распознавания."""
    return GatewayError(409, "invalid_state", message)


def diarization_unavailable() -> GatewayError:
    """400: разметка спикеров не настроена (в реестре нет `default_diarization`)."""
    return GatewayError(
        400, "diarization_unavailable", "Разметка спикеров не настроена", param="diarize"
    )


def audio_not_found() -> GatewayError:
    return GatewayError(409, "audio_not_found", "Аудио для этой записи нет")


def transcription_cancelled() -> GatewayError:
    """409 клиенту синхронного запроса, если его распознавание отменили (из UI)."""
    return GatewayError(409, "transcription_cancelled", "Распознавание отменено")


def error_response(error: GatewayError) -> JSONResponse:
    """JSON-ответ с ошибкой в формате OpenAI."""
    return JSONResponse(error.to_body(), status_code=error.status_code, headers=error.headers)


def internal_error() -> GatewayError:
    """500 без деталей: трейсбек пишется только в лог."""
    return GatewayError(500, "internal_error", "Внутренняя ошибка сервера")


async def _gateway_error_handler(_request: Request, exc: Exception) -> Response:
    assert isinstance(exc, GatewayError)
    return error_response(exc)


async def _validation_error_handler(_request: Request, exc: Exception) -> Response:
    assert isinstance(exc, RequestValidationError)
    errors = exc.errors()
    first = errors[0] if errors else {}
    loc = first.get("loc") or ()
    param = str(loc[-1]) if loc else None
    # неизвестное значение дискриминатора (роль сообщения): виновато поле, а не индекс в списке
    if first.get("type") in ("union_tag_invalid", "union_tag_not_found"):
        ctx = first.get("ctx") or {}
        param = str(ctx.get("discriminator", param)).strip("'")
    message = str(first.get("msg", "Некорректный запрос"))
    return error_response(GatewayError(400, "invalid_request_error", message, param=param))


async def _http_error_handler(_request: Request, exc: Exception) -> Response:
    assert isinstance(exc, StarletteHTTPException)
    error = GatewayError(
        exc.status_code,
        "invalid_request_error",
        str(exc.detail),
        headers=dict(exc.headers) if exc.headers else None,
    )
    return error_response(error)


async def _unhandled_error_handler(_request: Request, exc: Exception) -> Response:
    logger.opt(exception=exc).error("Необработанная ошибка")
    return error_response(internal_error())


def install_error_handlers(app: FastAPI) -> None:
    """Все ошибки приложения — в формате OpenAI."""
    app.add_exception_handler(GatewayError, _gateway_error_handler)
    app.add_exception_handler(RequestValidationError, _validation_error_handler)
    app.add_exception_handler(StarletteHTTPException, _http_error_handler)
    app.add_exception_handler(Exception, _unhandled_error_handler)
