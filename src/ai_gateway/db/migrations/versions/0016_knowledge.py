"""База знаний: страницы, версии и предложения (этап 18).

Revision ID: 0016
Revises: 0015
Create Date: 2027-01-01
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

LINKS = "transcription_id, document_id, conversation_id"


def _one_source(links: str) -> None:
    op.create_check_constraint(
        "ck_search_sources_one", "search_sources", f"num_nonnulls({links}) = 1"
    )


def _page(*, primary_key: bool = False, index: bool = False) -> sa.Column[object]:
    return sa.Column(
        "page_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("knowledge_pages.id", ondelete="CASCADE"),
        primary_key=primary_key,
        index=index,
    )


def _now(name: str) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def _note(name: str) -> sa.Column[str]:
    return sa.Column(name, sa.Text(), nullable=False, server_default="")


def upgrade() -> None:
    op.create_table(
        "knowledge_pages",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("sections", postgresql.JSONB(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column(
            "project_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="SET NULL"),
            index=True,
        ),
        _now("created_at"),
        _now("updated_at"),
    )
    op.create_table(
        "knowledge_versions",
        _page(primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("sections", postgresql.JSONB(), nullable=False),
        _note("author"),
        _note("reason"),
        _now("created_at"),
    )
    op.create_table(
        "knowledge_proposals",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("number", sa.BigInteger(), sa.Identity(), nullable=False),
        _page(index=True),
        sa.Column("base_revision", sa.Integer()),
        sa.Column("title", sa.Text()),
        sa.Column("sections", postgresql.JSONB(), nullable=False),
        _note("author"),
        _note("reason"),
        _now("created_at"),
    )
    op.add_column(
        "search_sources",
        sa.Column(
            "knowledge_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("knowledge_pages.id", ondelete="CASCADE"),
            unique=True,
        ),
    )
    op.drop_constraint("ck_search_sources_one", "search_sources", type_="check")
    _one_source(f"{LINKS}, knowledge_id")


def downgrade() -> None:
    op.execute("DELETE FROM search_sources WHERE knowledge_id IS NOT NULL")
    op.drop_constraint("ck_search_sources_one", "search_sources", type_="check")
    op.drop_column("search_sources", "knowledge_id")
    _one_source(LINKS)
    op.drop_table("knowledge_proposals")
    op.drop_table("knowledge_versions")
    op.drop_table("knowledge_pages")
