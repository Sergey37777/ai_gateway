"""Чат-модели, установленные из каталога (этап 12).

Revision ID: 0008
Revises: 0007
"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "installed_models",
        sa.Column("name", sa.Text(), primary_key=True),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("ollama_model", sa.Text(), nullable=False),
        sa.Column("context_length", sa.Integer(), nullable=False),
        sa.Column("max_context_length", sa.Integer()),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("expected_bytes", sa.BigInteger()),
        sa.Column("vram_mb", sa.Integer()),
        sa.Column("tokens_per_second", sa.Float()),
        sa.Column("check_error", sa.Text()),
        sa.Column("checked_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("context_length >= 2048", name="ck_installed_models_context"),
    )


def downgrade() -> None:
    op.drop_table("installed_models")
