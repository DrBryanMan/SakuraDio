"""Add Track soft-ban columns and ignored_tracks table for track ignore/ban system.

Revision ID: 0011_ignored_tracks
Revises: 0010_anime_artist_metadata
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0011_ignored_tracks"
down_revision = "0010_anime_artist_metadata"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("tracks"):
        existing_cols = {col["name"] for col in insp.get_columns("tracks")}
        if "is_banned" not in existing_cols:
            op.add_column(
                "tracks",
                sa.Column("is_banned", sa.Boolean(), nullable=False, server_default=sa.false()),
            )
        if "banned_reason" not in existing_cols:
            op.add_column("tracks", sa.Column("banned_reason", sa.String(200), nullable=True))
        if "banned_at" not in existing_cols:
            op.add_column("tracks", sa.Column("banned_at", sa.DateTime(timezone=True), nullable=True))

        track_indexes = {idx["name"] for idx in insp.get_indexes("tracks")}
        if "ix_tracks_is_banned" not in track_indexes:
            op.create_index("ix_tracks_is_banned", "tracks", ["is_banned"], unique=False)

    if not insp.has_table("ignored_tracks"):
        op.create_table(
            "ignored_tracks",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "anime_id",
                sa.String(36),
                sa.ForeignKey("animes.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("mal_id", sa.Integer(), nullable=True),
            sa.Column("hikka_slug", sa.String(255), nullable=True),
            sa.Column("animethemes_id", sa.Integer(), nullable=True),
            sa.Column("anime_title", sa.String(255), nullable=False),
            sa.Column("anime_title_ua", sa.String(255), nullable=True),
            sa.Column("anime_poster", sa.Text(), nullable=True),
            sa.Column("track_slug", sa.String(100), nullable=True),
            sa.Column("track_type", sa.String(10), nullable=True),
            sa.Column("type_number", sa.Integer(), nullable=True),
            sa.Column("title", sa.String(255), nullable=False),
            sa.Column("canonical_title", sa.String(255), nullable=False),
            sa.Column("artists_display", sa.String(500), nullable=True),
            sa.Column("reason", sa.String(200), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_indexes = {idx["name"] for idx in insp.get_indexes("ignored_tracks")}
    for idx_name, cols in (
        ("ix_ignored_tracks_anime_id", ["anime_id"]),
        ("ix_ignored_tracks_mal_id", ["mal_id"]),
        ("ix_ignored_tracks_hikka_slug", ["hikka_slug"]),
        ("ix_ignored_tracks_animethemes_id", ["animethemes_id"]),
        ("ix_ignored_tracks_canonical_title", ["canonical_title"]),
    ):
        if idx_name not in existing_indexes:
            op.create_index(idx_name, "ignored_tracks", cols, unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("ignored_tracks"):
        existing_indexes = {idx["name"] for idx in insp.get_indexes("ignored_tracks")}
        for idx_name in (
            "ix_ignored_tracks_canonical_title",
            "ix_ignored_tracks_animethemes_id",
            "ix_ignored_tracks_hikka_slug",
            "ix_ignored_tracks_mal_id",
            "ix_ignored_tracks_anime_id",
        ):
            if idx_name in existing_indexes:
                op.drop_index(idx_name, table_name="ignored_tracks")
        op.drop_table("ignored_tracks")

    if insp.has_table("tracks"):
        track_indexes = {idx["name"] for idx in insp.get_indexes("tracks")}
        if "ix_tracks_is_banned" in track_indexes:
            op.drop_index("ix_tracks_is_banned", table_name="tracks")
        existing_cols = {col["name"] for col in insp.get_columns("tracks")}
        to_drop = [c for c in ("banned_at", "banned_reason", "is_banned") if c in existing_cols]
        if to_drop:
            with op.batch_alter_table("tracks") as batch_op:
                for col_name in to_drop:
                    batch_op.drop_column(col_name)
