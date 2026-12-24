"""dimensiones de las imágenes

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-23 21:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Las filas existentes quedan en NULL y las mide el worker.
    op.add_column("resources", sa.Column("width", sa.Integer(), nullable=True))
    op.add_column("resources", sa.Column("height", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("resources", "height")
    op.drop_column("resources", "width")
