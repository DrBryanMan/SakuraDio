"""Add has_franchise boolean column to animes.

Revision ID: 0021_anime_has_franchise
Revises: 0020_achievements
Create Date: 2026-12-15
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021_anime_has_franchise"
down_revision = "0020_achievements"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("animes"):
        return
    existing = {col["name"] for col in insp.get_columns("animes")}
    if "has_franchise" not in existing:
        op.add_column("animes", sa.Column("has_franchise", sa.Boolean(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("animes"):
        return
    existing = {col["name"] for col in insp.get_columns("animes")}
    if "has_franchise" in existing:
        with op.batch_alter_table("animes") as batch_op:
            batch_op.drop_column("has_franchise")
