"""creación de versiones en segundo plano

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-30 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("dataset_versions", sa.Column("config", postgresql.JSONB(), server_default="{}", nullable=False))
    # Las versiones que ya existen se crearon dentro de la petición: están completas.
    op.add_column("dataset_versions", sa.Column("status", sa.String(length=20), server_default="completed", nullable=False))
    op.alter_column("dataset_versions", "status", server_default=None)
    op.add_column("dataset_versions", sa.Column("processed", sa.Integer(), server_default="0", nullable=False))
    op.add_column("dataset_versions", sa.Column("message", sa.Text(), nullable=True))
    op.add_column("dataset_versions", sa.Column("error", sa.Text(), nullable=True))
    op.add_column("dataset_versions", sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_version_items_version_id_split", "version_items", ["version_id", "split"])


def downgrade() -> None:
    op.drop_index("ix_version_items_version_id_split", table_name="version_items")
    for name in ("heartbeat_at", "error", "message", "processed", "status", "config"):
        op.drop_column("dataset_versions", name)
