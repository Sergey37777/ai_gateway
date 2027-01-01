"""Варианты сообщений диалога (этап 20).

Revision ID: 0018
Revises: 0017
Create Date: 2027-01-01
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("conversation_messages", sa.Column("variants", postgresql.JSONB()))


def downgrade() -> None:
    # скрытые варианты теряются, показанная ветка остаётся
    op.drop_column("conversation_messages", "variants")
