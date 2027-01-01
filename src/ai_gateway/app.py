"""Сборка FastAPI-приложения: lifespan, middleware, роутеры, логирование."""

import asyncio
import contextlib
import sys
import uuid
from collections.abc import AsyncIterator
from typing import TextIO

import httpx
from fastapi import FastAPI
from loguru import logger
from starlette.routing import Route
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ai_gateway.actions import ActionStore, SqlActionStore
from ai_gateway.agents.knowledge import KnowledgeTools
from ai_gateway.agents.server import McpEndpoint
from ai_gateway.agents.store import AgentAccessStore, SqlAgentAccessStore
from ai_gateway.agents.tools import ArchiveTools
from ai_gateway.agents.web import WebTools
from ai_gateway.api import actions as actions_api
from ai_gateway.api import (
    agents,
    audio,
    catalog,
    chat,
    cloud,
    embeddings,
    gateways,
    health,
    models,
    transcriptions,
    ui,
)
from ai_gateway.api import conversations as conversations_api
from ai_gateway.api import documents as documents_api
from ai_gateway.api import knowledge as knowledge_api
from ai_gateway.api import projects as projects_api
from ai_gateway.api import search as search_api
from ai_gateway.api import web as web_api
from ai_gateway.api.deps import api_key_valid, invalid_api_key
from ai_gateway.backends import build_backend
from ai_gateway.backends.base import ChatBackend, EmbeddingBackend
from ai_gateway.backends.ollama import OllamaChatBackend
from ai_gateway.backends.ollama_admin import OllamaAdmin
from ai_gateway.backends.ollama_embed import OllamaEmbedder
from ai_gateway.backends.openrouter import OpenRouterClient
from ai_gateway.cloud import CloudModelStore, CloudService, ConfigFile, SqlCloudModelStore
from ai_gateway.config import (
    Settings,
    detect_cuda_device_count,
    resolve_compute_type,
    resolve_device,
)
from ai_gateway.conversations import ConversationStore, SqlConversationStore
from ai_gateway.db.engine import create_engine, make_sessions, migrate
from ai_gateway.documents import DocumentStore, SqlDocumentStore
from ai_gateway.errors import (
    GatewayError,
    error_response,
    install_error_handlers,
    internal_error,
)
from ai_gateway.files import DataDir, file_too_large
from ai_gateway.gateways import GatewayService, GatewayStore, KeysFile, SqlGatewayStore
from ai_gateway.gpu import GpuMonitor
from ai_gateway.hub import ModelHub
from ai_gateway.installed import ModelStore, SqlModelStore
from ai_gateway.installer import ModelInstaller
from ai_gateway.jobs import TranscriptionService, Worker
from ai_gateway.knowledge import KnowledgeStore, SqlKnowledgeStore
from ai_gateway.lifecycle import ModelManager
from ai_gateway.local_efforts import LocalEfforts
from ai_gateway.projects import ProjectStore, SqlProjectStore
from ai_gateway.registry import ModelRegistry
from ai_gateway.search.indexer import Indexer
from ai_gateway.search.service import SearchService
from ai_gateway.search.store import SearchStore, SqlSearchStore
from ai_gateway.store import SqlTranscriptionStore, TranscriptionStore
from ai_gateway.web import mount_web
from ai_gateway.web_search.access import SqlWebAccessStore, WebAccessStore
from ai_gateway.web_search.fetch import PageFetcher, parse_networks
from ai_gateway.web_search.searx import SearxClient
from ai_gateway.web_search.service import WebSearch

TRANSCRIPTIONS_PATH = "/v1/audio/transcriptions"
CHAT_PATH = "/v1/chat/completions"
EMBEDDINGS_PATH = "/v1/embeddings"
JOBS_PATH = "/api/transcriptions"
CONVERSATIONS_PATH = "/api/conversations"
DOCUMENTS_PATH = "/api/documents"
SEARCH_PATH = "/api/search"
MCP_PATH = "/mcp"
GUARDED_PATHS = frozenset(
    {
        TRANSCRIPTIONS_PATH,
        CHAT_PATH,
        EMBEDDINGS_PATH,
        JOBS_PATH,
        CONVERSATIONS_PATH,
        SEARCH_PATH,
    }
)
# ключ API нужен OpenAI-совместимому API, собственному API шлюза и агентам
PROTECTED_PREFIXES = ("/v1/", "/api/", MCP_PATH)
MIB = 1024 * 1024
LOG_FORMAT = (
    "<green>{time:YYYY-MM-DD HH:mm:ss.SSS}</green> | <level>{level: <8}</level> | "
    "{extra[request_id]} | <cyan>{name}</cyan>:<cyan>{line}</cyan> - <level>{message}</level>"
)


def configure_logging(level: str, *, sink: TextIO | None = None) -> None:
    """loguru в `sink` (по умолчанию stderr); `request_id` вне запроса — `-`."""
    logger.remove()
    logger.configure(extra={"request_id": "-"})
    # diagnose=False: не печатать значения переменных в трейсбеках (ключи, содержимое запросов)
    logger.add(
        sink if sink is not None else sys.stderr,
        level=level.upper(),
        format=LOG_FORMAT,
        diagnose=False,
        colorize=False if sink is not None else None,
    )


class RequestContextMiddleware:
    """`X-Request-ID` в контексте логов и в каждом ответе; необработанные ошибки → 500.

    500 формируется здесь, а не в ServerErrorMiddleware Starlette: тот работает снаружи
    пользовательских middleware, и ответ ушёл бы без `X-Request-ID`.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        incoming = dict(scope["headers"]).get(b"x-request-id", b"").decode("latin-1").strip()
        request_id = incoming or uuid.uuid4().hex
        started = False

        async def send_with_id(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = [
                    (k, v) for k, v in message.get("headers", []) if k.lower() != b"x-request-id"
                ]
                headers.append((b"x-request-id", request_id.encode("latin-1")))
                message["headers"] = headers
            await send(message)

        with logger.contextualize(request_id=request_id):
            try:
                await self.app(scope, receive, send_with_id)
            except Exception:
                logger.exception("Необработанная ошибка")
                if started:
                    raise
                response = error_response(internal_error())
                await response(scope, receive, send_with_id)


class ApiKeyMiddleware:
    """Проверяет `Authorization: Bearer <key>` для `/v1/*`, `/api/*` и `/mcp`, если ключ задан.

    Именно middleware, а не зависимость FastAPI: зависимости выполняются после разбора
    multipart, и клиент без ключа успевал бы записать файл на диск.
    """

    def __init__(self, app: ASGIApp, *, api_key: str | None) -> None:
        self.app = app
        self.api_key = api_key

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            self.api_key
            and scope["type"] == "http"
            and scope["path"].startswith(PROTECTED_PREFIXES)
        ):
            authorization = dict(scope["headers"]).get(b"authorization", b"").decode("latin-1")
            if not api_key_valid(authorization, self.api_key):
                await error_response(invalid_api_key())(scope, receive, send)
                return
        await self.app(scope, receive, send)


def _guarded(method: str, path: str) -> bool:
    """Запросы с большим телом: загрузки, чат, создание диалога и запись его сообщений."""
    if method == "POST":
        return path in GUARDED_PATHS
    return (
        method == "PUT" and path.startswith(CONVERSATIONS_PATH + "/") and path.endswith("/messages")
    )


def _document_body(method: str, path: str) -> bool:
    """Создание документа и запись его текста — со своим лимитом `max_document_mb`."""
    if method == "POST":
        return path == DOCUMENTS_PATH
    return method == "PUT" and path.startswith(DOCUMENTS_PATH + "/") and path.endswith("/text")


class UploadSizeGuardMiddleware:
    """Ограничивает размер тела загрузки, не дочитывая лишнее.

    Нужен именно middleware: FastAPI разбирает multipart (и пишет файл на диск) до эндпоинта
    и зависимостей. При известном `Content-Length` отказ сразу; при chunked-передаче байты
    считаются по мере чтения, и при превышении клиент получает 413, а приложение — disconnect.
    """

    def __init__(self, app: ASGIApp, *, max_upload_mb: int, max_document_mb: int = 5) -> None:
        self.app = app
        self.max_upload_mb = max_upload_mb
        self.max_document_mb = max_document_mb
        # запас 1 МиБ на multipart-обвязку и остальные поля формы (у документа — на JSON)
        self.max_body = max_upload_mb * MIB + MIB
        self.max_document_body = max_document_mb * MIB + MIB

    def _error(self, path: str) -> GatewayError:
        # JSON-тела (чат, диалоги, документы) — «запрос слишком большой», загрузки — «файл…»
        if path.startswith(DOCUMENTS_PATH):
            return chat.request_too_large(self.max_document_mb)
        if path in (CHAT_PATH, EMBEDDINGS_PATH, SEARCH_PATH) or path.startswith(CONVERSATIONS_PATH):
            return chat.request_too_large(self.max_upload_mb)
        return file_too_large(self.max_upload_mb)

    async def _reject(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = error_response(self._error(scope["path"]))
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        method, path = scope["method"], scope["path"]
        if _document_body(method, path):
            max_body = self.max_document_body
        elif _guarded(method, path):
            max_body = self.max_body
        else:
            await self.app(scope, receive, send)
            return

        raw = dict(scope["headers"]).get(b"content-length")
        if raw is not None and raw.isdigit() and int(raw) > max_body:
            await self._reject(scope, receive, send)
            return

        received = 0
        rejected = False

        async def counting_receive() -> Message:
            nonlocal received, rejected
            if rejected:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_body:
                    rejected = True
                    await self._reject(scope, receive, send)
                    # приложение видит обрыв соединения и прекращает разбор тела
                    return {"type": "http.disconnect"}
            return message

        async def guarded_send(message: Message) -> None:
            # ответ 413 уже отправлен — всё, что после него пишет приложение, отбрасывается
            if not rejected:
                await send(message)

        try:
            await self.app(scope, counting_receive, guarded_send)
        except Exception:
            if not rejected:
                raise


def create_app(
    settings: Settings | None = None,
    *,
    registry: ModelRegistry | None = None,
    manager: ModelManager | None = None,
    chat_backend: ChatBackend | None = None,
    store: TranscriptionStore | None = None,
    conversations: ConversationStore | None = None,
    documents: DocumentStore | None = None,
    models_store: ModelStore | None = None,
    hub: ModelHub | None = None,
    ollama_admin: OllamaAdmin | None = None,
    gpu: GpuMonitor | None = None,
    cloud_store: CloudModelStore | None = None,
    cloud_client: OpenRouterClient | None = None,
    gateway_store: GatewayStore | None = None,
    gateway_client: httpx.AsyncClient | None = None,
    embedder: EmbeddingBackend | None = None,
    search_store: SearchStore | None = None,
    agent_store: AgentAccessStore | None = None,
    project_store: ProjectStore | None = None,
    action_store: ActionStore | None = None,
    knowledge_store: KnowledgeStore | None = None,
    web_search: WebSearch | None = None,
    web_access: WebAccessStore | None = None,
) -> FastAPI:
    """Фабрика приложения; реестр, менеджер, чат-бэкенд и хранилища можно внедрить (тесты)."""
    settings = settings if settings is not None else Settings()
    mcp = McpEndpoint()

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        configure_logging(settings.log_level)
        cuda_count = detect_cuda_device_count() if settings.device == "auto" else 0
        device = resolve_device(settings.device, cuda_count)
        compute_type = resolve_compute_type(settings.compute_type, device)
        app.state.device = device
        logger.info("Устройство: {}, compute_type: {}", device, compute_type)

        reg: ModelRegistry = app.state.registry or ModelRegistry.from_file(
            settings.models_file, default_ttl=settings.default_ttl
        )
        models_dir = str(settings.models_dir or settings.data_dir / "models")
        mgr: ModelManager = app.state.manager or ModelManager(
            reg.managed_specs(),
            lambda spec: build_backend(
                spec, device=device, compute_type=compute_type, models_dir=models_dir
            ),
        )
        app.state.registry, app.state.manager = reg, mgr
        # закрываем только созданный здесь бэкенд; внедрённый принадлежит вызывающему
        own_chat: OllamaChatBackend | None = None
        if app.state.chat_backend is None:
            own_chat = OllamaChatBackend(
                settings.ollama_url, read_timeout=settings.ollama_read_timeout
            )
            app.state.chat_backend = own_chat
        own_embedder: OllamaEmbedder | None = None
        if embedder is None:
            own_embedder = OllamaEmbedder(
                settings.ollama_url, read_timeout=settings.ollama_read_timeout
            )
        app.state.embedder = embedder or own_embedder

        # история, очередь и диалоги: невнедрённые хранилища — PostgreSQL с миграциями при старте
        engine = None
        jobs_store: TranscriptionStore | None = app.state.store
        chats: ConversationStore | None = app.state.conversations
        docs: DocumentStore | None = app.state.documents
        installed: ModelStore | None = models_store
        cloud_models: CloudModelStore | None = cloud_store
        custom: GatewayStore | None = gateway_store
        index: SearchStore | None = search_store
        access: AgentAccessStore | None = agent_store
        projects: ProjectStore | None = project_store
        actions: ActionStore | None = action_store
        knowledge: KnowledgeStore | None = knowledge_store
        switch: WebAccessStore | None = web_access
        stores = (jobs_store, chats, docs, installed, cloud_models, custom, index, access)
        if None in (*stores, projects, actions, knowledge, switch):
            engine = create_engine(settings.database_url)
            await asyncio.to_thread(migrate, settings.database_url)
            sessions = make_sessions(engine)
            jobs_store = jobs_store or SqlTranscriptionStore(sessions)
            chats = chats or SqlConversationStore(sessions)
            docs = docs or SqlDocumentStore(sessions)
            installed = installed or SqlModelStore(sessions)
            cloud_models = cloud_models or SqlCloudModelStore(sessions)
            custom = custom or SqlGatewayStore(sessions)
            index = index or SqlSearchStore(sessions)
            access = access or SqlAgentAccessStore(sessions)
            projects = projects or SqlProjectStore(sessions)
            actions = actions or SqlActionStore(sessions)
            knowledge = knowledge or SqlKnowledgeStore(sessions)
            switch = switch or SqlWebAccessStore(sessions)
        assert jobs_store is not None and chats is not None and docs is not None
        assert installed is not None and cloud_models is not None and index is not None
        assert custom is not None and access is not None and projects is not None
        assert actions is not None and knowledge is not None and switch is not None
        app.state.web_access = switch
        app.state.actions = actions
        app.state.knowledge = knowledge
        app.state.search_store = index
        app.state.agent_access = access
        app.state.projects = projects
        app.state.conversations = chats
        app.state.documents = docs
        files = DataDir(settings.data_dir)
        files.ensure()
        service = TranscriptionService(
            jobs_store,
            mgr,
            files,
            max_upload_mb=settings.max_upload_mb,
            diarization_model=reg.default_diarization,
        )
        app.state.store, app.state.service = jobs_store, service
        await service.recover()

        # каталог моделей (этап 12); внедрённые клиенты закрывает вызывающий
        own_hub = ModelHub() if hub is None else None
        own_admin = OllamaAdmin(settings.ollama_url) if ollama_admin is None else None
        model_hub, admin = hub or own_hub, ollama_admin or own_admin
        assert model_hub is not None
        assert admin is not None
        local_efforts = LocalEfforts(admin.show)
        app.state.local_efforts = local_efforts
        installer = ModelInstaller(
            store=installed,
            registry=reg,
            manager=mgr,
            hub=model_hub,
            admin=admin,
            gpu=gpu or GpuMonitor(),
        )
        app.state.hub, app.state.installer = model_hub, installer
        await installer.restore()

        # облачные модели (этап 13) — после локальных: имя локальной главнее
        cloud_service = CloudService(
            store=cloud_models,
            registry=reg,
            file=ConfigFile(settings.data_dir / "secrets" / "cloud.json"),
            env_key=settings.openrouter_api_key,
            client=cloud_client,
        )
        app.state.cloud = cloud_service
        await cloud_service.restore()

        async def cloud_names() -> set[str]:
            return {model.name for model in await cloud_service.models()}

        # сторонние шлюзы (этап 14) — последними: занятые имена остаются за прежними моделями
        gateway_service = GatewayService(
            store=custom,
            registry=reg,
            file=KeysFile(settings.data_dir / "secrets" / "gateways.json"),
            client=gateway_client,
            taken=cloud_names,
        )
        app.state.gateways = gateway_service
        await gateway_service.restore()
        # каталог — в фоне: без интернета шлюз стартует как обычно
        refreshing = asyncio.create_task(cloud_service.refresh())

        sweeper = asyncio.create_task(mgr.run_sweeper(settings.sweep_interval))
        worker = asyncio.create_task(Worker(service, jobs_store).run())
        search_spec = (
            None
            if reg.default_embedding is None
            else reg.resolve(reg.default_embedding, "embedding")
        )
        indexer = Indexer(
            index,
            jobs_store,
            docs,
            chats,
            app.state.embedder,
            search_spec,
            knowledge=knowledge,
        )
        app.state.indexer = indexer
        app.state.search = SearchService(index, app.state.embedder, search_spec)
        indexing = asyncio.create_task(indexer.run())
        app.state.indexing = indexing
        # поиск в интернете (этап 19); внедрённый закрывает вызывающий
        own_web: WebSearch | None = None
        if web_search is None and settings.search_url:
            allowed = parse_networks(settings.search_allowed_networks)
            own_web = WebSearch(SearxClient(settings.search_url), PageFetcher(allowed=allowed))
        app.state.web_search = web_search or own_web
        tools = ArchiveTools(access, app.state.search, jobs_store, docs, chats)
        try:
            web = app.state.web_search
            web_tools = None if web is None else WebTools(web, switch)
            async with mcp.serve(tools, KnowledgeTools(knowledge, app.state.search), web_tools):
                yield
        finally:
            # прерванная задача останется running и при следующем старте вернётся в очередь
            for task in (worker, sweeper, indexing, refreshing):
                task.cancel()
            for task in (worker, sweeper, indexing, refreshing):
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            await installer.shutdown()
            await mgr.shutdown()
            if own_chat is not None:
                await own_chat.aclose()
            if own_embedder is not None:
                await own_embedder.aclose()
            if cloud_client is None:
                await cloud_service.aclose()
            if gateway_client is None:
                await gateway_service.aclose()
            if own_web is not None:
                await own_web.aclose()
            if own_hub is not None:
                await own_hub.aclose()
            await local_efforts.aclose()
            if own_admin is not None:
                await own_admin.aclose()
            if engine is not None:
                await engine.dispose()

    app = FastAPI(title="ai_gateway", lifespan=lifespan)
    app.state.settings = settings
    app.state.registry = registry
    app.state.manager = manager
    app.state.chat_backend = chat_backend
    app.state.store = store
    app.state.conversations = conversations
    app.state.documents = documents
    app.state.service = None
    app.state.web_search = web_search
    # без lifespan (тесты) устройство берётся из настроек; lifespan уточняет его
    app.state.device = "cpu" if settings.device == "auto" else settings.device

    install_error_handlers(app)
    app.include_router(audio.router, prefix="/v1")
    app.include_router(chat.router, prefix="/v1")
    app.include_router(embeddings.router, prefix="/v1")
    app.include_router(models.router, prefix="/v1")
    app.include_router(transcriptions.router, prefix="/api")
    app.include_router(conversations_api.router, prefix="/api")
    app.include_router(documents_api.router, prefix="/api")
    app.include_router(catalog.router, prefix="/api")
    app.include_router(cloud.router, prefix="/api")
    app.include_router(gateways.router, prefix="/api")
    app.include_router(search_api.router, prefix="/api")
    app.include_router(agents.router, prefix="/api")
    app.include_router(projects_api.router, prefix="/api")
    app.include_router(actions_api.router, prefix="/api")
    app.include_router(knowledge_api.router, prefix="/api")
    app.include_router(web_api.router, prefix="/api")
    app.router.routes.append(Route(MCP_PATH, mcp))
    app.include_router(health.router)
    app.include_router(ui.router)
    # статика UI — последней: `/v1/*`, `/health`, `/ui/config` матчатся раньше
    mount_web(app, settings.web_dir)

    # последний добавленный middleware — внешний: request id оборачивает всё (включая 401/413),
    # ключ проверяется раньше, чем считается размер тела
    app.add_middleware(
        UploadSizeGuardMiddleware,
        max_upload_mb=settings.max_upload_mb,
        max_document_mb=settings.max_document_mb,
    )
    app.add_middleware(ApiKeyMiddleware, api_key=settings.api_key)
    app.add_middleware(RequestContextMiddleware)
    return app
