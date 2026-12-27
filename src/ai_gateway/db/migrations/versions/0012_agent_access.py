"""Материалы, открытые ИИ-агентам (этап 15).

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0012"
down_revision = "0011"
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
        "agent_access",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        _link("transcriptions"),
        _link("documents"),
        _link("conversations"),
        sa.CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id) = 1",
            name="ck_agent_access_one",
        ),
    )


def downgrade() -> None:
    op.drop_table("agent_access")
