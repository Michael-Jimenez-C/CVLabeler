"""tags de las imágenes

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-24 23:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("resources", sa.Column("tags", postgresql.ARRAY(sa.Text()), server_default="{}", nullable=False))
    op.create_index("ix_resources_tags", "resources", ["tags"], postgresql_using="gin")


def downgrade() -> None:
    op.drop_index("ix_resources_tags", table_name="resources", postgresql_using="gin")
    op.drop_column("resources", "tags")
