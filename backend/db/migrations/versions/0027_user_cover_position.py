"""Add cover_position column to users for custom banner positioning.

Revision ID: 0027_user_cover_position
Revises: 0026_telegram_notifications
Create Date: 2026-12-20
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0027_user_cover_position"
down_revision = "0026_telegram_notifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("users"):
        return
    cols = {c["name"] for c in insp.get_columns("users")}
    if "cover_position" not in cols:
        with op.batch_alter_table("users") as batch:
            batch.add_column(sa.Column("cover_position", sa.String(16), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("users"):
        return
    cols = {c["name"] for c in insp.get_columns("users")}
    if "cover_position" in cols:
        with op.batch_alter_table("users") as batch:
            batch.drop_column("cover_position")
