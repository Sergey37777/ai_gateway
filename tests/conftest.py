import asyncio
import contextlib
import copy
import os
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Protocol

import httpx
import pytest
from fastapi import FastAPI
from loguru import logger
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from ai_gateway.app import create_app
from ai_gateway.backends.ollama import OllamaChatBackend
from ai_gateway.backends.ollama_admin import OllamaAdmin
from ai_gateway.backends.ollama_embed import OllamaEmbedder
from ai_gateway.config import Settings
from ai_gateway.db.engine import create_engine
from ai_gateway.gpu import GpuMonitor
from ai_gateway.hub import ModelHub
from ai_gateway.lifecycle import ModelManager
from ai_gateway.registry import ModelRegistry
from tests.fakes import (
    FakeCustomGateway,
    FakeHub,
    FakeInternet,
    FakeOllama,
    FakeOllamaServer,
    FakeOpenRouter,
    FakeTranscriptionBackend,
    InMemoryActionStore,
    InMemoryAgentAccessStore,
    InMemoryCloudModelStore,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryGatewayStore,
    InMemoryKnowledgeStore,
    InMemoryModelStore,
    InMemoryProjectStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    InMemoryWebAccessStore,
    fake_encode,
)

# реестр как в models.yaml (спецификация §4.4)
REGISTRY_DATA: dict[str, Any] = {
    "default_transcription": "whisper-large-v3-turbo",
    "aliases": {"whisper-1": "whisper-large-v3-turbo", "gpt-4o-mini": "qwen3-14b"},
    "models": {
        "qwen3-14b": {"backend": "ollama", "model": "qwen3:14b"},
        "whisper-large-v3": {
            "backend": "whisper",
            "model": "large-v3",
            "ttl": 600,
            "max_concurrency": 1,
            "vad_filter": True,
        },
        "whisper-large-v3-turbo": {"backend": "whisper", "model": "large-v3-turbo", "ttl": 600},
    },
}

# модель поиска (этап 11) есть не у всех: без неё работает поиск по словам
EMBEDDING_MODEL: dict[str, Any] = {
    "backend": "ollama-embedding",
    "model": "embeddinggemma",
    "min_score": 0.5,
}


@pytest.fixture(autouse=True)
def restore_logging() -> Iterator[None]:
    # configure_logging (тесты lifespan/логов) меняет глобальный loguru: вернуть как было
    yield
    logger.remove()
    logger.configure(extra={"request_id": "-"})
    logger.add(sys.stderr)


class GatewayClient(httpx.AsyncClient):
    """HTTP-клиент к приложению с доступом к фейковому бэкенду."""

    backend: FakeTranscriptionBackend
    ollama: FakeOllama
    store: InMemoryTranscriptionStore
    conversations: InMemoryConversationStore
    documents: InMemoryDocumentStore
    models: InMemoryModelStore
    server: FakeOllamaServer
    hub: FakeHub
    cloud: FakeOpenRouter
    custom: FakeCustomGateway
    search: InMemorySearchStore
    app: FastAPI


class MakeClient(Protocol):
    def __call__(
        self,
        *,
        api_key: str | None = None,
        max_upload_mb: int = 200,
        max_document_mb: int = 5,
        backend: FakeTranscriptionBackend | None = None,
        ollama: FakeOllama | None = None,
        web_dir: Path | None = None,
        embedding: bool = False,
        internet: FakeInternet | None = None,
    ) -> Awaitable[GatewayClient]: ...


@pytest.fixture
async def make_client(tmp_path: Path) -> AsyncIterator[MakeClient]:
    clients: list[GatewayClient] = []
    chat_backends: list[OllamaChatBackend] = []
    embedders: list[OllamaEmbedder] = []
    # lifespan каждого приложения (воркер, хранилище) закрывается после теста
    lifespans = contextlib.AsyncExitStack()

    async def _make(
        *,
        api_key: str | None = None,
        max_upload_mb: int = 200,
        max_document_mb: int = 5,
        backend: FakeTranscriptionBackend | None = None,
        ollama: FakeOllama | None = None,
        web_dir: Path | None = None,
        embedding: bool = False,
        internet: FakeInternet | None = None,
    ) -> GatewayClient:
        fake_ollama = ollama if ollama is not None else FakeOllama()
        chat_backend = OllamaChatBackend(
            "http://ollama", read_timeout=5, transport=fake_ollama.transport
        )
        chat_backends.append(chat_backend)
        embedder = OllamaEmbedder("http://ollama", read_timeout=5, transport=fake_ollama.transport)
        embedders.append(embedder)
        fake = backend if backend is not None else FakeTranscriptionBackend()
        settings = Settings(
            _env_file=None,
            device="cpu",
            api_key=api_key,
            max_upload_mb=max_upload_mb,
            max_document_mb=max_document_mb,
            # без явного каталога — несуществующий: тесты не зависят от наличия сборки UI
            web_dir=web_dir if web_dir is not None else tmp_path / "no-web",
            data_dir=tmp_path / f"data-{len(clients)}",
        )
        data = copy.deepcopy(REGISTRY_DATA)
        if embedding:
            data["models"]["search"] = EMBEDDING_MODEL
            data["default_embedding"] = "search"
        registry = ModelRegistry.from_dict(data, default_ttl=600)
        factory: Callable[..., FakeTranscriptionBackend] = lambda _spec: fake  # noqa: E731
        manager = ModelManager(registry.whisper_specs(), factory)
        store = InMemoryTranscriptionStore()
        documents = InMemoryDocumentStore()
        conversations = InMemoryConversationStore(documents=documents, transcriptions=store)
        store.conversations = conversations
        documents.conversations = conversations
        models, server, hub = InMemoryModelStore(), FakeOllamaServer(), FakeHub()
        router, custom = FakeOpenRouter(), FakeCustomGateway()
        search = InMemorySearchStore(store, documents, conversations)
        projects = InMemoryProjectStore(search)
        app = create_app(
            settings,
            registry=registry,
            manager=manager,
            chat_backend=chat_backend,
            embedder=embedder,
            store=store,
            conversations=conversations,
            documents=documents,
            models_store=models,
            cloud_store=InMemoryCloudModelStore(),
            cloud_client=router.client,
            gateway_store=InMemoryGatewayStore(),
            gateway_client=httpx.AsyncClient(transport=custom.transport),
            search_store=search,
            agent_store=InMemoryAgentAccessStore(search),
            project_store=projects,
            action_store=InMemoryActionStore(store, projects),
            knowledge_store=InMemoryKnowledgeStore(projects),
            web_search=None if internet is None else internet.search(),
            web_access=InMemoryWebAccessStore(),
            hub=ModelHub(transport=hub.transport),
            ollama_admin=OllamaAdmin(
                "http://ollama", transport=server.transport, sleep=lambda _s: asyncio.sleep(0)
            ),
            gpu=GpuMonitor(server.gpu),
        )
        await lifespans.enter_async_context(app.router.lifespan_context(app))
        # индексацию тесты двигают сами: `client.app.state.indexer.step()`
        app.state.indexing.cancel()
        # тестовые байты — не аудио: Opus кодирует фейк (настоящий — tests/test_opus.py)
        app.state.service._encode = fake_encode
        client = GatewayClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        client.backend = fake
        client.ollama = fake_ollama
        client.store = store
        client.conversations = conversations
        client.documents = documents
        client.models, client.server, client.hub = models, server, hub
        client.cloud, client.custom = router, custom
        client.search = search
        client.app = app
        clients.append(client)
        return client

    yield _make
    for client in clients:
        await client.aclose()
    await lifespans.aclose()
    for chat_backend in chat_backends:
        await chat_backend.aclose()
    for embedder in embedders:
        await embedder.aclose()


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """Настоящий PostgreSQL (`postgres:17-alpine`, локальный образ) с применёнными миграциями.

    `AIGW_TEST_DATABASE_URL` — готовая ПУСТАЯ БД вместо контейнера (Docker на другой машине):
    тесты стирают в ней все таблицы.
    """
    external = os.environ.get("AIGW_TEST_DATABASE_URL")
    if external:
        from ai_gateway.db.engine import migrate as migrate_external

        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(migrate_external, external).result()
        yield external
        return
    try:
        import docker

        docker.from_env().ping()
    except Exception as exc:  # Docker нет или он не запущен — PostgreSQL-тесты пропускаются
        pytest.skip(f"Docker недоступен: {exc}")
    from testcontainers.community.postgres import PostgresContainer

    from ai_gateway.db.engine import migrate

    with PostgresContainer("postgres:17-alpine", driver="psycopg") as container:
        url = container.get_connection_url()
        # env.py Alembic крутит свой asyncio.run — фикстура может подниматься внутри цикла теста
        with ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(migrate, url).result()
        yield url


@pytest.fixture
async def pg_engine(postgres_url: str) -> AsyncIterator[AsyncEngine]:
    """Движок к тестовой БД; после теста таблицы очищаются."""
    engine = create_engine(postgres_url)
    yield engine
    async with engine.begin() as connection:
        tables = (
            "transcriptions, conversations, documents, installed_models, cloud_models, gateways, "
            "projects, web_access"
        )
        # search_sources, search_chunks, agent_access и gateway_models чистит CASCADE
        await connection.execute(text(f"TRUNCATE {tables} CASCADE"))
    await engine.dispose()
