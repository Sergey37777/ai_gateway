"""Уровни рассуждений облачных моделей.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-31
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # NULL — неизвестно: у добавленных раньше заполнится из каталога при старте
    op.add_column("cloud_models", sa.Column("efforts", postgresql.ARRAY(sa.Text())))
    op.add_column("cloud_models", sa.Column("default_effort", sa.Text()))


def downgrade() -> None:
    op.drop_column("cloud_models", "default_effort")
    op.drop_column("cloud_models", "efforts")
