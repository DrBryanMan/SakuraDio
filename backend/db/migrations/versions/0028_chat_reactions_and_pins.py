"""Add chat message reactions table and pinned message columns on chat_messages.

Revision ID: 0028_chat_reactions_and_pins
Revises: 0027_user_cover_position
Create Date: 2026-12-20
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0028_chat_reactions_and_pins"
down_revision = "0027_user_cover_position"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("chat_messages"):
        existing = {col["name"] for col in insp.get_columns("chat_messages")}
        if "is_pinned" not in existing:
            op.add_column(
                "chat_messages",
                sa.Column("is_pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
            )
        if "pinned_at" not in existing:
            op.add_column(
                "chat_messages",
                sa.Column("pinned_at", sa.DateTime(timezone=True), nullable=True),
            )
        existing_idx = {idx["name"] for idx in insp.get_indexes("chat_messages")}
        if "ix_chat_messages_is_pinned" not in existing_idx:
            op.create_index("ix_chat_messages_is_pinned", "chat_messages", ["is_pinned"], unique=False)

    if not insp.has_table("chat_message_reactions"):
        op.create_table(
            "chat_message_reactions",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "message_id",
                sa.String(36),
                sa.ForeignKey("chat_messages.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("emoji", sa.String(16), nullable=False),
            sa.Column("reactor_key", sa.String(72), nullable=False),
            sa.Column("reactor_nick", sa.String(32), nullable=False, server_default="Анонім"),
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint("message_id", "emoji", "reactor_key", name="uq_chat_msg_reaction"),
        )
        op.create_index(
            "ix_chat_message_reactions_message_id",
            "chat_message_reactions",
            ["message_id"],
            unique=False,
        )
        op.create_index(
            "ix_chat_message_reactions_reactor_key",
            "chat_message_reactions",
            ["reactor_key"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("chat_message_reactions"):
        op.drop_table("chat_message_reactions")
    if insp.has_table("chat_messages"):
        existing = {col["name"] for col in insp.get_columns("chat_messages")}
        if "pinned_at" in existing:
            op.drop_column("chat_messages", "pinned_at")
        if "is_pinned" in existing:
            op.drop_column("chat_messages", "is_pinned")
