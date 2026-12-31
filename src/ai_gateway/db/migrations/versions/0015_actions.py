"""Задачи и решения из встреч (этап 17).

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-31
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def _owner(table: str) -> sa.Column[object]:
    return sa.Column(
        f"{table.removesuffix('s')}_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey(f"{table}.id", ondelete="CASCADE"),
        index=True,
    )


def _note(name: str) -> sa.Column[str]:
    return sa.Column(name, sa.Text(), nullable=False, server_default="")


def upgrade() -> None:
    op.create_table(
        "action_items",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("number", sa.BigInteger(), sa.Identity(), nullable=False),
        _owner("transcriptions"),
        _owner("projects"),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        _note("owner"),
        _note("due"),
        sa.Column("due_date", sa.Date()),
        sa.Column("start_at", sa.Float()),
        _note("original"),
        _note("source"),
        sa.CheckConstraint(
            "num_nonnulls(transcription_id, project_id) = 1", name="ck_action_items_one"
        ),
        sa.CheckConstraint("kind IN ('task', 'decision')", name="ck_action_items_kind"),
        sa.CheckConstraint(
            "status IN ('proposed', 'open', 'done', 'rejected')", name="ck_action_items_status"
        ),
    )
    op.create_table(
        "action_scans",
        sa.Column(
            "transcription_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("transcriptions.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "scanned_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )


def downgrade() -> None:
    op.drop_table("action_scans")
    op.drop_table("action_items")
