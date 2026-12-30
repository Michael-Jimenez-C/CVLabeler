"""miniaturas de las copias aumentadas

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-30 19:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("version_items", sa.Column("augmented_thumb", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("version_items", "augmented_thumb")
