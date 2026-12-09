"""Add ytm_clip_video_id column for manual YouTube music video (clip) selection per track.

Revision ID: 0009_ytm_clip_video_id
Revises: 0008_tv_audio
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0009_ytm_clip_video_id"
down_revision = "0008_tv_audio"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    if "ytm_clip_video_id" not in existing_cols:
        op.add_column("tracks", sa.Column("ytm_clip_video_id", sa.String(32), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("tracks"):
        return

    existing_cols = {col["name"] for col in insp.get_columns("tracks")}
    if "ytm_clip_video_id" in existing_cols:
        with op.batch_alter_table("tracks") as batch_op:
            batch_op.drop_column("ytm_clip_video_id")
