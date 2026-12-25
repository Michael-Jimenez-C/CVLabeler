"""hash de las imágenes

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-24 21:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Las filas existentes quedan en NULL y las calcula el worker. El índice no es único: ya puede haber imágenes repetidas.
    op.add_column("resources", sa.Column("hash", sa.String(length=64), nullable=True))
    op.create_index("ix_resources_workspace_id_hash", "resources", ["workspace_id", "hash"])


def downgrade() -> None:
    op.drop_index("ix_resources_workspace_id_hash", table_name="resources")
    op.drop_column("resources", "hash")
