"""Add Telegram linking and notification preferences columns to users.

Revision ID: 0026_telegram_notifications
Revises: 0025_user_favorite_artists
Create Date: 2026-12-20
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0026_telegram_notifications"
down_revision = "0025_user_favorite_artists"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("users"):
        return
    cols = {c["name"] for c in insp.get_columns("users")}
    indexes = {i["name"] for i in insp.get_indexes("users")}

    with op.batch_alter_table("users") as batch:
        if "telegram_chat_id" not in cols:
            batch.add_column(sa.Column("telegram_chat_id", sa.String(32), nullable=True))
        if "telegram_username" not in cols:
            batch.add_column(sa.Column("telegram_username", sa.String(64), nullable=True))
        if "telegram_linked_at" not in cols:
            batch.add_column(sa.Column("telegram_linked_at", sa.DateTime(timezone=True), nullable=True))
        if "telegram_link_token" not in cols:
            batch.add_column(sa.Column("telegram_link_token", sa.String(64), nullable=True))
        if "telegram_link_expires_at" not in cols:
            batch.add_column(sa.Column("telegram_link_expires_at", sa.DateTime(timezone=True), nullable=True))
        if "notification_prefs_json" not in cols:
            batch.add_column(sa.Column("notification_prefs_json", sa.Text(), nullable=True))

    if "ix_users_telegram_chat_id" not in indexes:
        op.create_index("ix_users_telegram_chat_id", "users", ["telegram_chat_id"], unique=True)
    if "ix_users_telegram_link_token" not in indexes:
        op.create_index("ix_users_telegram_link_token", "users", ["telegram_link_token"], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("users"):
        return
    cols = {c["name"] for c in insp.get_columns("users")}
    indexes = {i["name"] for i in insp.get_indexes("users")}

    if "ix_users_telegram_link_token" in indexes:
        op.drop_index("ix_users_telegram_link_token", table_name="users")
    if "ix_users_telegram_chat_id" in indexes:
        op.drop_index("ix_users_telegram_chat_id", table_name="users")

    with op.batch_alter_table("users") as batch:
        for col_name in (
            "notification_prefs_json",
            "telegram_link_expires_at",
            "telegram_link_token",
            "telegram_linked_at",
            "telegram_username",
            "telegram_chat_id",
        ):
            if col_name in cols:
                batch.drop_column(col_name)
