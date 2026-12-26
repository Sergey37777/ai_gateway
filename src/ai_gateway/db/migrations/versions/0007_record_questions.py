"""Вопросы к записям (этап 9): диалог, привязанный к распознаванию.

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONVERSATION_DOCUMENT = (
    "(document_id IS NULL AND transcription_id IS NULL AND quote IS NULL AND context IS NULL) "
    "OR (document_id IS NOT NULL AND transcription_id IS NULL "
    "AND quote IS NOT NULL AND context IS NOT NULL) "
    "OR (transcription_id IS NOT NULL AND document_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL)"
)
OLD_CONVERSATION_DOCUMENT = (
    "(document_id IS NULL AND quote IS NULL AND context IS NULL) "
    "OR (document_id IS NOT NULL AND quote IS NOT NULL AND context IS NOT NULL)"
)


def _check(condition: str) -> None:
    op.drop_constraint("ck_conversations_document", "conversations", type_="check")
    op.create_check_constraint("ck_conversations_document", "conversations", condition)


def upgrade() -> None:
    op.add_column(
        "conversations",
        sa.Column(
            "transcription_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("transcriptions.id", ondelete="CASCADE"),
        ),
    )
    op.create_index(
        "ix_conversations_transcription", "conversations", ["transcription_id", "updated_at", "id"]
    )
    _check(CONVERSATION_DOCUMENT)


def downgrade() -> None:
    # без привязки вопросы к записям попали бы в список обычных диалогов
    op.execute("DELETE FROM conversations WHERE transcription_id IS NOT NULL")
    _check(OLD_CONVERSATION_DOCUMENT)
    op.drop_index("ix_conversations_transcription", table_name="conversations")
    op.drop_column("conversations", "transcription_id")
