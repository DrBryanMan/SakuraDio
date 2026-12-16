"""Add user_notifications table for the in-app Notification Center.

Revision ID: 0023_user_notifications
Revises: 0022_profile_customization
Create Date: 2026-12-16
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0023_user_notifications"
down_revision = "0022_profile_customization"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("user_notifications"):
        op.create_table(
            "user_notifications",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column(
                "user_id",
                sa.String(36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("kind", sa.String(32), nullable=False, server_default="system"),
            sa.Column("title", sa.String(160), nullable=False),
            sa.Column("body", sa.Text(), nullable=False, server_default=""),
            sa.Column("link", sa.String(256), nullable=True),
            sa.Column("actor_username", sa.String(64), nullable=True),
            sa.Column("actor_avatar", sa.String(256), nullable=True),
            sa.Column("is_read", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_user_notifications_user_id", "user_notifications", ["user_id"], unique=False)
        op.create_index("ix_user_notifications_kind", "user_notifications", ["kind"], unique=False)
        op.create_index("ix_user_notifications_is_read", "user_notifications", ["is_read"], unique=False)
        op.create_index("ix_user_notifications_created_at", "user_notifications", ["created_at"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("user_notifications"):
        op.drop_table("user_notifications")
