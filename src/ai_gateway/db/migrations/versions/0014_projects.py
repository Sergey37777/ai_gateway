"""Проекты и их материалы (этап 16).

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-31
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def _link(table: str) -> sa.Column[object]:
    return sa.Column(
        f"{table.removesuffix('s')}_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey(f"{table}.id", ondelete="CASCADE"),
        unique=True,
    )


def upgrade() -> None:
    op.create_table(
        "projects",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("hint", sa.Text(), nullable=False, server_default=""),
        sa.Column("instructions", sa.Text(), nullable=False, server_default=""),
        sa.Column("model", sa.Text()),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_table(
        "project_items",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "project_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        _link("transcriptions"),
        _link("documents"),
        _link("conversations"),
        sa.CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id) = 1",
            name="ck_project_items_one",
        ),
    )


def downgrade() -> None:
    op.drop_table("project_items")
    op.drop_table("projects")
