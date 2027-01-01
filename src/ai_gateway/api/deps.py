"""Зависимости FastAPI: объекты из `app.state` и проверка API-ключа."""

import secrets

from fastapi import Request

from ai_gateway.actions import ActionStore
from ai_gateway.agents.store import AgentAccessStore
from ai_gateway.backends.base import ChatBackend, EmbeddingBackend
from ai_gateway.cloud import CloudService
from ai_gateway.config import Settings
from ai_gateway.conversations import ConversationStore
from ai_gateway.documents import DocumentStore
from ai_gateway.errors import GatewayError
from ai_gateway.gateways import GatewayService
from ai_gateway.hub import ModelHub
from ai_gateway.installer import ModelInstaller
from ai_gateway.jobs import TranscriptionService
from ai_gateway.knowledge import KnowledgeStore
from ai_gateway.lifecycle import ModelManager
from ai_gateway.local_efforts import LocalEfforts
from ai_gateway.projects import ProjectStore
from ai_gateway.registry import ModelRegistry
from ai_gateway.search.indexer import Indexer
from ai_gateway.search.service import SearchService
from ai_gateway.search.store import SearchStore
from ai_gateway.store import TranscriptionStore
from ai_gateway.web_search.access import WebAccessStore
from ai_gateway.web_search.service import WebSearch


def get_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_registry(request: Request) -> ModelRegistry:
    registry: ModelRegistry = request.app.state.registry
    return registry


def get_manager(request: Request) -> ModelManager:
    manager: ModelManager = request.app.state.manager
    return manager


def get_chat_backend(request: Request) -> ChatBackend:
    backend: ChatBackend = request.app.state.chat_backend
    return backend


def get_embedder(request: Request) -> EmbeddingBackend:
    embedder: EmbeddingBackend = request.app.state.embedder
    return embedder


def get_store(request: Request) -> TranscriptionStore:
    store: TranscriptionStore = request.app.state.store
    return store


def get_conversations(request: Request) -> ConversationStore:
    conversations: ConversationStore = request.app.state.conversations
    return conversations


def get_documents(request: Request) -> DocumentStore:
    documents: DocumentStore = request.app.state.documents
    return documents


def get_service(request: Request) -> TranscriptionService:
    service: TranscriptionService = request.app.state.service
    return service


def get_hub(request: Request) -> ModelHub:
    hub: ModelHub = request.app.state.hub
    return hub


def get_installer(request: Request) -> ModelInstaller:
    installer: ModelInstaller = request.app.state.installer
    return installer


def get_cloud(request: Request) -> CloudService:
    cloud: CloudService = request.app.state.cloud
    return cloud


def get_local_efforts(request: Request) -> LocalEfforts:
    efforts: LocalEfforts = request.app.state.local_efforts
    return efforts


def get_gateways(request: Request) -> GatewayService:
    gateways: GatewayService = request.app.state.gateways
    return gateways


def get_search(request: Request) -> SearchService:
    search: SearchService = request.app.state.search
    return search


def get_indexer(request: Request) -> Indexer:
    indexer: Indexer = request.app.state.indexer
    return indexer


def get_agent_access(request: Request) -> AgentAccessStore:
    access: AgentAccessStore = request.app.state.agent_access
    return access


def get_projects(request: Request) -> ProjectStore:
    projects: ProjectStore = request.app.state.projects
    return projects


def get_actions(request: Request) -> ActionStore:
    actions: ActionStore = request.app.state.actions
    return actions


def get_knowledge(request: Request) -> KnowledgeStore:
    knowledge: KnowledgeStore = request.app.state.knowledge
    return knowledge


def get_web_search(request: Request) -> WebSearch | None:
    """`None` — поиск в интернете не настроен."""
    web: WebSearch | None = request.app.state.web_search
    return web


def get_web_access(request: Request) -> WebAccessStore:
    access: WebAccessStore = request.app.state.web_access
    return access


def get_search_store(request: Request) -> SearchStore:
    search_store: SearchStore = request.app.state.search_store
    return search_store


def api_key_valid(authorization: str, expected: str) -> bool:
    """Совпадает ли `Authorization: Bearer <key>` с ожидаемым ключом (за постоянное время)."""
    scheme, _, token = authorization.partition(" ")
    return scheme.lower() == "bearer" and secrets.compare_digest(
        token.strip().encode(), expected.encode()
    )


def invalid_api_key() -> GatewayError:
    return GatewayError(401, "invalid_api_key", "Неверный или отсутствующий API-ключ")
