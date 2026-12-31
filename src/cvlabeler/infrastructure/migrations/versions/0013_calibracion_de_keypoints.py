"""calibración de keypoints de modelos

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-30 21:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("prediction_requests", sa.Column("calibration", sa.Boolean(), server_default="false", nullable=False))


def downgrade() -> None:
    op.drop_column("prediction_requests", "calibration")
