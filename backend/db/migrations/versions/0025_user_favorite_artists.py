"""Add user_favorite_artists table for favoriting artist pages.

Revision ID: 0025_user_favorite_artists
Revises: 0024_artist_releases
Create Date: 2026-12-20
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0025_user_favorite_artists"
down_revision = "0024_artist_releases"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("user_favorite_artists"):
        op.create_table(
            "user_favorite_artists",
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                primary_key=True,
                nullable=False,
            ),
            sa.Column(
                "artist_id",
                sa.String(36),
                sa.ForeignKey("artists.id", ondelete="CASCADE"),
                primary_key=True,
                nullable=False,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index(
            "ix_user_favorite_artists_artist_id",
            "user_favorite_artists",
            ["artist_id"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("user_favorite_artists"):
        op.drop_index("ix_user_favorite_artists_artist_id", table_name="user_favorite_artists")
        op.drop_table("user_favorite_artists")
