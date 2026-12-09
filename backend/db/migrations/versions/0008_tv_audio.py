"""Add tv_audio column (AnisongDB MP3 filename for instant previews & YTM fallback) to tracks.

Revision ID: 0008_tv_audio
Revises: 0007_tv_videos
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0008_tv_audio"
down_revision = "0007_tv_videos"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    if "tv_audio" not in existing_cols:
        op.add_column("tracks", sa.Column("tv_audio", sa.String(255), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    if "tv_audio" in existing_cols:
        with op.batch_alter_table("tracks") as batch_op:
            batch_op.drop_column("tv_audio")
