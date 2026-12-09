"""Add chat_messages table for live room chat and automatic song order announcements.

Revision ID: 0004_chat_messages
Revises: 0003_user_login_nick_source
Create Date: 2026-12-06
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_chat_messages"
down_revision = "0003_user_login_nick_source"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("chat_messages"):
        op.create_table(
            "chat_messages",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("kind", sa.String(20), nullable=False, server_default="text"),
            sa.Column("client_id", sa.String(64), nullable=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("nick", sa.String(30), nullable=False),
            sa.Column("text", sa.Text(), nullable=False, server_default=""),
            sa.Column("mentions_json", sa.Text(), nullable=True),
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True),
            sa.Column("meta_json", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_indexes = {idx["name"] for idx in insp.get_indexes("chat_messages")}
    if "ix_chat_messages_user_id" not in existing_indexes:
        op.create_index("ix_chat_messages_user_id", "chat_messages", ["user_id"])
    if "ix_chat_messages_track_id" not in existing_indexes:
        op.create_index("ix_chat_messages_track_id", "chat_messages", ["track_id"])
    if "ix_chat_messages_created_at" not in existing_indexes:
        op.create_index("ix_chat_messages_created_at", "chat_messages", ["created_at"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("chat_messages"):
        existing_indexes = {idx["name"] for idx in insp.get_indexes("chat_messages")}
        if "ix_chat_messages_created_at" in existing_indexes:
            op.drop_index("ix_chat_messages_created_at", table_name="chat_messages")
        if "ix_chat_messages_track_id" in existing_indexes:
            op.drop_index("ix_chat_messages_track_id", table_name="chat_messages")
        if "ix_chat_messages_user_id" in existing_indexes:
            op.drop_index("ix_chat_messages_user_id", table_name="chat_messages")
        op.drop_table("chat_messages")
