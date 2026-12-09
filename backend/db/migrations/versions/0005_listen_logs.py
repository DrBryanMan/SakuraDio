"""Add listen_logs table for tracking authenticated user listening statistics on non-random plays.

Revision ID: 0005_listen_logs
Revises: 0004_ignored_animes
Create Date: 2026-12-06
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0005_listen_logs"
down_revision = "0004_ignored_animes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("listen_logs"):
        op.create_table(
            "listen_logs",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("play_log_id", sa.Integer(), sa.ForeignKey("play_logs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True),
            sa.Column("anime_id", sa.String(36), nullable=True),
            sa.Column("listened_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("play_log_id", "user_id", name="uq_listen_logs_play_user"),
        )

    existing_indexes = {idx["name"] for idx in insp.get_indexes("listen_logs")}
    if "ix_listen_logs_play_log_id" not in existing_indexes:
        op.create_index("ix_listen_logs_play_log_id", "listen_logs", ["play_log_id"])
    if "ix_listen_logs_user_id" not in existing_indexes:
        op.create_index("ix_listen_logs_user_id", "listen_logs", ["user_id"])
    if "ix_listen_logs_track_id" not in existing_indexes:
        op.create_index("ix_listen_logs_track_id", "listen_logs", ["track_id"])
    if "ix_listen_logs_anime_id" not in existing_indexes:
        op.create_index("ix_listen_logs_anime_id", "listen_logs", ["anime_id"])
    if "ix_listen_logs_listened_at" not in existing_indexes:
        op.create_index("ix_listen_logs_listened_at", "listen_logs", ["listened_at"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("listen_logs"):
        existing_indexes = {idx["name"] for idx in insp.get_indexes("listen_logs")}
        for idx_name in (
            "ix_listen_logs_listened_at",
            "ix_listen_logs_anime_id",
            "ix_listen_logs_track_id",
            "ix_listen_logs_user_id",
            "ix_listen_logs_play_log_id",
        ):
            if idx_name in existing_indexes:
                op.drop_index(idx_name, table_name="listen_logs")
        op.drop_table("listen_logs")
