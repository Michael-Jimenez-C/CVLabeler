"""archivos de descarga de versiones preparados en el worker

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-30 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "version_exports",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("version_id", sa.Integer(), nullable=False),
        sa.Column("export_format", sa.String(length=20), nullable=False),
        sa.Column("compression", sa.String(length=10), nullable=False),
        sa.Column("key", sa.String(length=255), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("processed", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("heartbeat_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["version_id"], ["dataset_versions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("version_id", "export_format", "compression"),
    )
    # Las copias temporales anteriores solo se borraban al volver a pedirlas.
    op.execute(
        "INSERT INTO pending_deletions (key, created_at) "
        "SELECT regexp_replace(key, 'raw/annotations\\.json$', 'cache/'), now() FROM dataset_versions WHERE key LIKE '%/raw/annotations.json'"
    )


def downgrade() -> None:
    op.drop_table("version_exports")
