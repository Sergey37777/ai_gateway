"""Поиск в интернете: источники у ответа чата и выключатель для агентов (этап 19).

Revision ID: 0017
Revises: 0016
Create Date: 2027-01-01
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

NAME = "ck_conversation_messages_role_fields"


def _role_fields(extra: str) -> None:
    op.create_check_constraint(
        NAME,
        "conversation_messages",
        "(role = 'user' AND status IS NULL AND reasoning IS NULL AND error IS NULL "
        f"AND usage IS NULL AND model IS NULL{extra}) "
        "OR (role = 'assistant' AND status IS NOT NULL AND images IS NULL)",
    )


def upgrade() -> None:
    op.add_column("conversation_messages", sa.Column("web", postgresql.JSONB()))
    op.drop_constraint(NAME, "conversation_messages")
    _role_fields(" AND web IS NULL")
    op.create_table(
        "web_access",
        sa.Column("id", sa.SmallInteger(), primary_key=True, autoincrement=False),
        sa.Column("agents", sa.Boolean(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_web_access_one"),
    )


def downgrade() -> None:
    op.drop_table("web_access")
    op.drop_constraint(NAME, "conversation_messages")
    op.drop_column("conversation_messages", "web")
    _role_fields("")
