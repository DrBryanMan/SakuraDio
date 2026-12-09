"""Add TV-size OP/ED video columns (tv_video_hq, tv_video_mq, tv_video_duration) to tracks.

Revision ID: 0007_tv_videos
Revises: 0006_playlists
Create Date: 2026-12-07
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0007_tv_videos"
down_revision = "0006_playlists"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    if "tv_video_hq" not in existing_cols:
        op.add_column("tracks", sa.Column("tv_video_hq", sa.String(255), nullable=True))
    if "tv_video_mq" not in existing_cols:
        op.add_column("tracks", sa.Column("tv_video_mq", sa.String(255), nullable=True))
    if "tv_video_duration" not in existing_cols:
        op.add_column("tracks", sa.Column("tv_video_duration", sa.Float(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    with op.batch_alter_table("tracks") as batch_op:
        if "tv_video_duration" in existing_cols:
            batch_op.drop_column("tv_video_duration")
        if "tv_video_mq" in existing_cols:
            batch_op.drop_column("tv_video_mq")
        if "tv_video_hq" in existing_cols:
            batch_op.drop_column("tv_video_hq")
