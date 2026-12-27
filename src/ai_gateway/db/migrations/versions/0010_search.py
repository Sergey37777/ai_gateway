"""Поиск по смыслу (этап 11): индекс фрагментов и источники ответа по архиву.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_CONVERSATION_DOCUMENT = (
    "(document_id IS NULL AND transcription_id IS NULL AND quote IS NULL AND context IS NULL) "
    "OR (document_id IS NOT NULL AND transcription_id IS NULL "
    "AND quote IS NOT NULL AND context IS NOT NULL) "
    "OR (transcription_id IS NOT NULL AND document_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL)"
)
CONVERSATION_DOCUMENT = (
    "(sources IS NULL AND document_id IS NULL AND transcription_id IS NULL "
    "AND quote IS NULL AND context IS NULL) "
    "OR (sources IS NULL AND document_id IS NOT NULL AND transcription_id IS NULL "
    "AND quote IS NOT NULL AND context IS NOT NULL) "
    "OR (sources IS NULL AND transcription_id IS NOT NULL AND document_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL) "
    "OR (sources IS NOT NULL AND document_id IS NULL AND transcription_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL)"
)


def _check(condition: str) -> None:
    op.drop_constraint("ck_conversations_document", "conversations", type_="check")
    op.create_check_constraint("ck_conversations_document", "conversations", condition)


def _link(table: str) -> sa.Column[object]:
    name = table.removesuffix("s")
    return sa.Column(
        f"{name}_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey(f"{table}.id", ondelete="CASCADE"),
        unique=True,
    )


def upgrade() -> None:
    op.add_column("conversations", sa.Column("sources", postgresql.JSONB()))
    _check(CONVERSATION_DOCUMENT)
    op.create_table(
        "search_sources",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        _link("transcriptions"),
        _link("documents"),
        _link("conversations"),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("model", sa.Text()),
        sa.Column("error", sa.Text()),
        sa.Column("indexed_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id) = 1",
            name="ck_search_sources_one",
        ),
    )
    op.create_table(
        "search_chunks",
        sa.Column(
            "source_id",
            sa.BigInteger(),
            sa.ForeignKey("search_sources.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("caption", sa.Text(), nullable=False),
        sa.Column("vector", sa.LargeBinary()),
        sa.Column("start_at", sa.Float()),
        sa.Column("end_at", sa.Float()),
        sa.Column("char_start", sa.Integer()),
        sa.Column("char_end", sa.Integer()),
        sa.Column("message", sa.Integer()),
        sa.Column("speakers", postgresql.JSONB(), nullable=False),
        sa.Column(
            "search",
            postgresql.TSVECTOR(),
            sa.Computed(
                "to_tsvector('russian'::regconfig, caption || ' ' || text)", persisted=True
            ),
            nullable=False,
        ),
    )
    op.create_index("ix_search_chunks_search", "search_chunks", ["search"], postgresql_using="gin")


def downgrade() -> None:
    op.drop_table("search_chunks")
    op.drop_table("search_sources")
    # без источников ответы по архиву попали бы в список обычных диалогов
    op.execute("DELETE FROM conversations WHERE sources IS NOT NULL")
    _check(OLD_CONVERSATION_DOCUMENT)
    op.drop_column("conversations", "sources")
