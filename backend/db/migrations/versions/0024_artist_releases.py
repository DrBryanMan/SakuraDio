"""Add artist_releases table and release_id/track_number to tracks (making anime_id nullable).

Revision ID: 0024_artist_releases
Revises: 0023_user_notifications
Create Date: 2026-12-18
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0024_artist_releases"
down_revision = "0023_user_notifications"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("artist_releases"):
        op.create_table(
            "artist_releases",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "artist_id",
                sa.String(36),
                sa.ForeignKey("artists.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("title", sa.String(255), nullable=False),
            sa.Column("release_type", sa.String(20), nullable=False, server_default="single"),
            sa.Column("year", sa.Integer(), nullable=True),
            sa.Column("cover", sa.Text(), nullable=True),
            sa.Column("ytm_browse_id", sa.String(64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_artist_releases_artist_id", "artist_releases", ["artist_id"], unique=False)

    cols = {c["name"]: c for c in insp.get_columns("tracks")}
    with op.batch_alter_table("tracks") as batch:
        if cols.get("anime_id") and not cols["anime_id"].get("nullable", True):
            batch.alter_column("anime_id", existing_type=sa.String(36), nullable=True)
        if "release_id" not in cols:
            batch.add_column(sa.Column("release_id", sa.String(36), nullable=True))
            batch.create_foreign_key(
                "fk_tracks_release_id_artist_releases",
                "artist_releases",
                ["release_id"],
                ["id"],
                ondelete="CASCADE",
            )
            batch.create_index("ix_tracks_release_id", ["release_id"], unique=False)
        if "track_number" not in cols:
            batch.add_column(sa.Column("track_number", sa.Integer(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"]: c for c in insp.get_columns("tracks")}
    with op.batch_alter_table("tracks") as batch:
        if "track_number" in cols:
            batch.drop_column("track_number")
        if "release_id" in cols:
            batch.drop_index("ix_tracks_release_id")
            batch.drop_column("release_id")
    if insp.has_table("artist_releases"):
        op.drop_table("artist_releases")
