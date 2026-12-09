"""Add playlists, playlist_tracks, and playlist_likes tables.

Revision ID: 0006_playlists
Revises: 0005_listen_logs
Create Date: 2026-12-07
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0006_playlists"
down_revision = "0005_listen_logs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if not insp.has_table("playlists"):
        op.create_table(
            "playlists",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("owner_user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
            sa.Column("title", sa.String(60), nullable=False),
            sa.Column("description", sa.String(240), nullable=True),
            sa.Column("cover", sa.Text(), nullable=True),
            sa.Column("is_public", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("is_official", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_pl_idx = {idx["name"] for idx in insp.get_indexes("playlists")}
    for idx_name, cols in (
        ("ix_playlists_owner_user_id", ["owner_user_id"]),
        ("ix_playlists_is_public", ["is_public"]),
        ("ix_playlists_is_official", ["is_official"]),
    ):
        if idx_name not in existing_pl_idx:
            op.create_index(idx_name, "playlists", cols)

    if not insp.has_table("playlist_tracks"):
        op.create_table(
            "playlist_tracks",
            sa.Column("playlist_id", sa.String(36), sa.ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("added_by_user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("added_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_pt_idx = {idx["name"] for idx in insp.get_indexes("playlist_tracks")}
    if "ix_playlist_tracks_playlist_pos" not in existing_pt_idx:
        op.create_index("ix_playlist_tracks_playlist_pos", "playlist_tracks", ["playlist_id", "position"])
    if "ix_playlist_tracks_track_id" not in existing_pt_idx:
        op.create_index("ix_playlist_tracks_track_id", "playlist_tracks", ["track_id"])

    if not insp.has_table("playlist_likes"):
        op.create_table(
            "playlist_likes",
            sa.Column("playlist_id", sa.String(36), sa.ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_plk_idx = {idx["name"] for idx in insp.get_indexes("playlist_likes")}
    if "ix_playlist_likes_user_id" not in existing_plk_idx:
        op.create_index("ix_playlist_likes_user_id", "playlist_likes", ["user_id"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("playlist_likes"):
        op.drop_table("playlist_likes")
    if insp.has_table("playlist_tracks"):
        op.drop_table("playlist_tracks")
    if insp.has_table("playlists"):
        op.drop_table("playlists")
