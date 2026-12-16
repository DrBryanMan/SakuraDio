"""Add profile customization columns, user_follows, and profile_wall_posts tables.

Revision ID: 0022_profile_customization
Revises: 0021_anime_has_franchise
Create Date: 2026-12-16
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0022_profile_customization"
down_revision = "0021_anime_has_franchise"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("users"):
        existing = {col["name"] for col in insp.get_columns("users")}
        new_cols = [
            ("bio", sa.Column("bio", sa.String(160), nullable=True)),
            ("gender", sa.Column("gender", sa.String(16), nullable=True)),
            ("social_links_json", sa.Column("social_links_json", sa.Text(), nullable=True)),
            ("cover_preset", sa.Column("cover_preset", sa.String(32), nullable=True)),
            (
                "cover_layout",
                sa.Column("cover_layout", sa.String(16), nullable=False, server_default="tall"),
            ),
            ("pinned_track_id", sa.Column("pinned_track_id", sa.String(36), nullable=True)),
            ("showcase_anime_ids_json", sa.Column("showcase_anime_ids_json", sa.Text(), nullable=True)),
            ("profile_accent_hue", sa.Column("profile_accent_hue", sa.Integer(), nullable=True)),
            (
                "wall_enabled",
                sa.Column("wall_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            ),
            ("privacy_json", sa.Column("privacy_json", sa.Text(), nullable=True)),
        ]
        for col_name, col_def in new_cols:
            if col_name not in existing:
                op.add_column("users", col_def)

        existing_indexes = {idx["name"] for idx in insp.get_indexes("users")}
        if "ix_users_pinned_track_id" not in existing_indexes:
            op.create_index("ix_users_pinned_track_id", "users", ["pinned_track_id"], unique=False)

    if not insp.has_table("user_follows"):
        op.create_table(
            "user_follows",
            sa.Column(
                "follower_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column(
                "following_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_user_follows_following_id", "user_follows", ["following_id"], unique=False)

    if not insp.has_table("profile_wall_posts"):
        op.create_table(
            "profile_wall_posts",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "profile_user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "author_user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("text", sa.String(300), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index(
            "ix_profile_wall_posts_profile_user_id",
            "profile_wall_posts",
            ["profile_user_id"],
            unique=False,
        )
        op.create_index(
            "ix_profile_wall_posts_author_user_id",
            "profile_wall_posts",
            ["author_user_id"],
            unique=False,
        )
        op.create_index(
            "ix_profile_wall_posts_created_at",
            "profile_wall_posts",
            ["created_at"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("profile_wall_posts"):
        op.drop_table("profile_wall_posts")
    if insp.has_table("user_follows"):
        op.drop_table("user_follows")
    if insp.has_table("users"):
        existing = {col["name"] for col in insp.get_columns("users")}
        drop_cols = [
            "bio",
            "gender",
            "social_links_json",
            "cover_preset",
            "cover_layout",
            "pinned_track_id",
            "showcase_anime_ids_json",
            "profile_accent_hue",
            "wall_enabled",
            "privacy_json",
        ]
        with op.batch_alter_table("users") as batch_op:
            for col_name in drop_cols:
                if col_name in existing:
                    batch_op.drop_column(col_name)
