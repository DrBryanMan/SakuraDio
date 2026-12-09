"""Add guest identity tables (profiles, client_ids, ips, nick history) and ChatMessage.guest_id.

Revision ID: 0012_guest_profiles
Revises: 0011_ignored_tracks
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0012_guest_profiles"
down_revision = "0011_ignored_tracks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if not insp.has_table("guest_profiles"):
        op.create_table(
            "guest_profiles",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("current_nick", sa.String(30), nullable=True),
            sa.Column("current_nick_normalized", sa.String(30), nullable=True),
            sa.Column("avatar_hue", sa.Integer(), nullable=False, server_default="200"),
            sa.Column("last_nick_changed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        )
    gp_indexes = {idx["name"] for idx in insp.get_indexes("guest_profiles")}
    if "ix_guest_profiles_current_nick_normalized" not in gp_indexes:
        op.create_index(
            "ix_guest_profiles_current_nick_normalized",
            "guest_profiles",
            ["current_nick_normalized"],
            unique=False,
        )

    if not insp.has_table("guest_client_ids"):
        op.create_table(
            "guest_client_ids",
            sa.Column("client_id", sa.String(64), primary_key=True),
            sa.Column(
                "guest_id",
                sa.String(36),
                sa.ForeignKey("guest_profiles.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("last_ip", sa.String(64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        )
    gc_indexes = {idx["name"] for idx in insp.get_indexes("guest_client_ids")}
    if "ix_guest_client_ids_guest_id" not in gc_indexes:
        op.create_index("ix_guest_client_ids_guest_id", "guest_client_ids", ["guest_id"], unique=False)

    if not insp.has_table("guest_ips"):
        op.create_table(
            "guest_ips",
            sa.Column(
                "guest_id",
                sa.String(36),
                sa.ForeignKey("guest_profiles.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("ip_address", sa.String(64), primary_key=True),
            sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        )
    gip_indexes = {idx["name"] for idx in insp.get_indexes("guest_ips")}
    if "ix_guest_ips_ip_address" not in gip_indexes:
        op.create_index("ix_guest_ips_ip_address", "guest_ips", ["ip_address"], unique=False)

    if not insp.has_table("guest_nick_history"):
        op.create_table(
            "guest_nick_history",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column(
                "guest_id",
                sa.String(36),
                sa.ForeignKey("guest_profiles.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("nick", sa.String(30), nullable=False),
            sa.Column("nick_normalized", sa.String(30), nullable=False),
            sa.Column("ip_address", sa.String(64), nullable=True),
            sa.Column("client_id", sa.String(64), nullable=True),
            sa.Column("changed_at", sa.DateTime(timezone=True), nullable=False),
        )
    gnh_indexes = {idx["name"] for idx in insp.get_indexes("guest_nick_history")}
    for idx_name, cols in (
        ("ix_guest_nick_history_guest_id", ["guest_id"]),
        ("ix_guest_nick_history_nick_normalized", ["nick_normalized"]),
        ("ix_guest_nick_history_ip_address", ["ip_address"]),
        ("ix_guest_nick_history_changed_at", ["changed_at"]),
    ):
        if idx_name not in gnh_indexes:
            op.create_index(idx_name, "guest_nick_history", cols, unique=False)

    if insp.has_table("chat_messages"):
        cm_cols = {col["name"] for col in insp.get_columns("chat_messages")}
        if "guest_id" not in cm_cols:
            op.add_column("chat_messages", sa.Column("guest_id", sa.String(36), nullable=True))
        cm_indexes = {idx["name"] for idx in insp.get_indexes("chat_messages")}
        if "ix_chat_messages_guest_id" not in cm_indexes:
            op.create_index("ix_chat_messages_guest_id", "chat_messages", ["guest_id"], unique=False)
        if "ix_chat_messages_client_id" not in cm_indexes:
            op.create_index("ix_chat_messages_client_id", "chat_messages", ["client_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("chat_messages"):
        cm_indexes = {idx["name"] for idx in insp.get_indexes("chat_messages")}
        for idx_name in ("ix_chat_messages_client_id", "ix_chat_messages_guest_id"):
            if idx_name in cm_indexes:
                op.drop_index(idx_name, table_name="chat_messages")
        cm_cols = {col["name"] for col in insp.get_columns("chat_messages")}
        if "guest_id" in cm_cols:
            with op.batch_alter_table("chat_messages") as batch_op:
                batch_op.drop_column("guest_id")

    for table_name in ("guest_nick_history", "guest_ips", "guest_client_ids", "guest_profiles"):
        if insp.has_table(table_name):
            op.drop_table(table_name)
