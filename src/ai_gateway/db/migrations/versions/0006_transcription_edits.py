"""Правка расшифровки (этап 8): счётчик записей и исходный результат.

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "transcription_results",
        sa.Column("revision", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("transcription_results", sa.Column("original", postgresql.JSONB()))


def downgrade() -> None:
    op.drop_column("transcription_results", "original")
    op.drop_column("transcription_results", "revision")
