"""Разметка спикеров (этап 7): вторая очередь у распознаваний и реплики спикеров у результата.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DIARIZATION_STATUS = (
    "diarization_status IS NULL OR diarization_status IN ('queued', 'running', 'done', 'failed')"
)


def upgrade() -> None:
    op.add_column("transcriptions", sa.Column("diarization_status", sa.Text()))
    op.add_column("transcriptions", sa.Column("diarization_error", sa.Text()))
    op.add_column("transcriptions", sa.Column("diarization_options", postgresql.JSONB()))
    op.add_column(
        "transcriptions",
        sa.Column("diarization_requested_at", sa.DateTime(timezone=True)),
    )
    op.add_column("transcriptions", sa.Column("diarization_speakers", sa.Integer()))
    op.create_check_constraint(
        "ck_transcriptions_diarization_status", "transcriptions", DIARIZATION_STATUS
    )
    op.create_index(
        "ix_transcriptions_diarization_queued",
        "transcriptions",
        ["diarization_requested_at"],
        postgresql_where=sa.text("diarization_status = 'queued'"),
    )
    op.add_column("transcription_results", sa.Column("speakers", postgresql.JSONB()))


def downgrade() -> None:
    op.drop_column("transcription_results", "speakers")
    op.drop_index("ix_transcriptions_diarization_queued", table_name="transcriptions")
    op.drop_constraint("ck_transcriptions_diarization_status", "transcriptions", type_="check")
    for column in (
        "diarization_speakers",
        "diarization_requested_at",
        "diarization_options",
        "diarization_error",
        "diarization_status",
    ):
        op.drop_column("transcriptions", column)
