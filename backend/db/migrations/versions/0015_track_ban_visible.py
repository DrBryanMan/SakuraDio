"""Add ban_visible column to tracks for visibly blocked catalog cards.

Revision ID: 0015_track_ban_visible
Revises: 0014_anime_title_ja
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015_track_ban_visible"
down_revision = "0014_anime_title_ja"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "tracks" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("tracks")}
    if "ban_visible" not in existing_cols:
        op.add_column(
            "tracks",
            sa.Column("ban_visible", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "tracks" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("tracks")}
    if "ban_visible" in existing_cols:
        with op.batch_alter_table("tracks") as batch_op:
            batch_op.drop_column("ban_visible")
