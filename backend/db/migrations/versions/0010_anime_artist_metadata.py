"""Add rich metadata and banner columns to animes and artists.

Revision ID: 0010_anime_artist_metadata
Revises: 0009_ytm_clip_video_id
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0010_anime_artist_metadata"
down_revision = "0009_ytm_clip_video_id"
branch_labels = None
depends_on = None

ANIME_COLUMNS: list[tuple[str, sa.types.TypeEngine]] = [
    ("banner", sa.Text()),
    ("year", sa.Integer()),
    ("season", sa.String(20)),
    ("media_type", sa.String(20)),
    ("status", sa.String(24)),
    ("episodes", sa.Integer()),
    ("score", sa.Float()),
    ("studio", sa.String(200)),
    ("genres_json", sa.Text()),
]

ARTIST_COLUMNS: list[tuple[str, sa.types.TypeEngine]] = [
    ("banner", sa.Text()),
    ("bio", sa.Text()),
    ("ytm_channel_id", sa.String(64)),
    ("subscribers", sa.String(40)),
    ("link_youtube_music", sa.String(500)),
    ("link_spotify", sa.String(500)),
]


def _add_missing_columns(insp: sa.Inspector, table_name: str, columns: list[tuple[str, sa.types.TypeEngine]]) -> None:
    if not insp.has_table(table_name):
        return
    existing = {col["name"] for col in insp.get_columns(table_name)}
    for col_name, col_type in columns:
        if col_name not in existing:
            op.add_column(table_name, sa.Column(col_name, col_type, nullable=True))


def _drop_existing_columns(insp: sa.Inspector, table_name: str, columns: list[tuple[str, sa.types.TypeEngine]]) -> None:
    if not insp.has_table(table_name):
        return
    existing = {col["name"] for col in insp.get_columns(table_name)}
    to_drop = [col_name for col_name, _ in columns if col_name in existing]
    if to_drop:
        with op.batch_alter_table(table_name) as batch_op:
            for col_name in to_drop:
                batch_op.drop_column(col_name)


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    _add_missing_columns(insp, "animes", ANIME_COLUMNS)
    _add_missing_columns(insp, "artists", ARTIST_COLUMNS)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    _drop_existing_columns(insp, "artists", ARTIST_COLUMNS)
    _drop_existing_columns(insp, "animes", ANIME_COLUMNS)
