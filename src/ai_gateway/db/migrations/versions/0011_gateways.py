"""Сторонние шлюзы и их модели (этап 14).

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def _created_at() -> sa.Column[object]:
    return sa.Column(
        "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
    )


def upgrade() -> None:
    op.create_table(
        "gateways",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.Text(), nullable=False, unique=True),
        sa.Column("url", sa.Text(), nullable=False),
        _created_at(),
    )
    op.create_table(
        "gateway_models",
        sa.Column("name", sa.Text(), primary_key=True),
        sa.Column(
            "gateway_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("gateways.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("model", sa.Text(), nullable=False),
        sa.Column("context_length", sa.Integer(), nullable=False),
        _created_at(),
    )


def downgrade() -> None:
    op.drop_table("gateway_models")
    op.drop_table("gateways")
