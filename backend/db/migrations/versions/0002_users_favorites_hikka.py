"""Add users, user_favorites, Hikka OAuth columns, and user_id attribution.

Revision ID: 0002_users_favorites_hikka
Revises: 0001_initial
Create Date: 2026-12-06
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0002_users_favorites_hikka"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("username", sa.String(30), nullable=False),
        sa.Column("username_normalized", sa.String(30), nullable=False, unique=True),
        sa.Column("password_hash", sa.Text(), nullable=True),
        sa.Column("role", sa.String(20), nullable=False, server_default="user"),
        sa.Column("avatar", sa.Text(), nullable=True),
        sa.Column("cover", sa.Text(), nullable=True),
        sa.Column("hikka_reference", sa.String(64), nullable=True, unique=True),
        sa.Column("hikka_username", sa.String(64), nullable=True),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_users_username_normalized", "users", ["username_normalized"], unique=True)
    op.create_index("ix_users_hikka_reference", "users", ["hikka_reference"], unique=True)

    op.create_table(
        "user_favorites",
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    with op.batch_alter_table("queue_votes") as batch:
        batch.add_column(sa.Column("user_id", sa.String(36), nullable=True))
        batch.create_foreign_key("fk_queue_votes_user_id", "users", ["user_id"], ["id"], ondelete="SET NULL")
        batch.create_index("ix_queue_votes_user_id", ["user_id"])

    with op.batch_alter_table("song_proposals") as batch:
        batch.add_column(sa.Column("user_id", sa.String(36), nullable=True))
        batch.create_foreign_key("fk_song_proposals_user_id", "users", ["user_id"], ["id"], ondelete="SET NULL")
        batch.create_index("ix_song_proposals_user_id", ["user_id"])

    with op.batch_alter_table("play_logs") as batch:
        batch.add_column(sa.Column("requested_by_user_id", sa.String(36), nullable=True))
        batch.create_foreign_key(
            "fk_play_logs_requested_by_user_id", "users", ["requested_by_user_id"], ["id"], ondelete="SET NULL"
        )
        batch.create_index("ix_play_logs_requested_by_user_id", ["requested_by_user_id"])

    with op.batch_alter_table("request_logs") as batch:
        batch.add_column(sa.Column("user_id", sa.String(36), nullable=True))
        batch.create_foreign_key("fk_request_logs_user_id", "users", ["user_id"], ["id"], ondelete="SET NULL")
        batch.create_index("ix_request_logs_user_id", ["user_id"])


def downgrade() -> None:
    with op.batch_alter_table("request_logs") as batch:
        batch.drop_index("ix_request_logs_user_id")
        batch.drop_constraint("fk_request_logs_user_id", type_="foreignkey")
        batch.drop_column("user_id")

    with op.batch_alter_table("play_logs") as batch:
        batch.drop_index("ix_play_logs_requested_by_user_id")
        batch.drop_constraint("fk_play_logs_requested_by_user_id", type_="foreignkey")
        batch.drop_column("requested_by_user_id")

    with op.batch_alter_table("song_proposals") as batch:
        batch.drop_index("ix_song_proposals_user_id")
        batch.drop_constraint("fk_song_proposals_user_id", type_="foreignkey")
        batch.drop_column("user_id")

    with op.batch_alter_table("queue_votes") as batch:
        batch.drop_index("ix_queue_votes_user_id")
        batch.drop_constraint("fk_queue_votes_user_id", type_="foreignkey")
        batch.drop_column("user_id")

    op.drop_table("user_favorites")
    op.drop_index("ix_users_hikka_reference", table_name="users")
    op.drop_index("ix_users_username_normalized", table_name="users")
    op.drop_table("users")
