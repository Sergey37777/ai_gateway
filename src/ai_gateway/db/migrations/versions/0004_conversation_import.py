"""Импорт диалогов (этап 6.3): источник и исходный id, поиск по началу длинных сообщений.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONVERSATION_IMPORT = (
    "(import_source IS NULL AND import_id IS NULL) "
    "OR (import_source IS NOT NULL AND import_id IS NOT NULL)"
)
# у tsvector предел — 1 МБ на уникальные лексемы в байтах UTF-8: в поиск идёт не больше
# 300 000 знаков (до 3 байт на знак); импорт приносит длинные сообщения (вложения Claude)
MESSAGE_SEARCH = "to_tsvector('russian'::regconfig, left(text, 300000))"
OLD_MESSAGE_SEARCH = "to_tsvector('russian'::regconfig, text)"


def _message_search(expression: str) -> None:
    # генерируемую колонку нельзя изменить — только пересоздать вместе с индексом
    op.drop_index("ix_conversation_messages_search", table_name="conversation_messages")
    op.drop_column("conversation_messages", "search")
    op.add_column(
        "conversation_messages",
        sa.Column(
            "search",
            postgresql.TSVECTOR(),
            sa.Computed(expression, persisted=True),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_conversation_messages_search",
        "conversation_messages",
        ["search"],
        postgresql_using="gin",
    )


def upgrade() -> None:
    op.add_column("conversations", sa.Column("import_source", sa.Text()))
    op.add_column("conversations", sa.Column("import_id", sa.Text()))
    op.create_check_constraint("ck_conversations_import", "conversations", CONVERSATION_IMPORT)
    op.create_index(
        "ux_conversations_import", "conversations", ["import_source", "import_id"], unique=True
    )
    _message_search(MESSAGE_SEARCH)


def downgrade() -> None:
    # импортированные диалоги остаются обычными; сообщение длиннее предела tsvector не даст
    # откатиться — его придётся удалить вручную
    _message_search(OLD_MESSAGE_SEARCH)
    op.drop_index("ux_conversations_import", table_name="conversations")
    op.drop_constraint("ck_conversations_import", "conversations", type_="check")
    op.drop_column("conversations", "import_id")
    op.drop_column("conversations", "import_source")
