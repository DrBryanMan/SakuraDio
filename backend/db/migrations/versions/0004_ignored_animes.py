"""Add ignored_animes table for admin OST title overview.

Revision ID: 0004_ignored_animes
Revises: 0004_chat_messages
Create Date: 2026-12-06
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_ignored_animes"
down_revision = "0004_chat_messages"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("ignored_animes"):
        op.create_table(
            "ignored_animes",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("mal_id", sa.Integer(), nullable=True, unique=True),
            sa.Column("hikka_slug", sa.String(255), nullable=True, unique=True),
            sa.Column("animethemes_id", sa.Integer(), nullable=True, unique=True),
            sa.Column("title", sa.String(255), nullable=False),
            sa.Column("title_ua", sa.String(255), nullable=True),
            sa.Column("poster", sa.Text(), nullable=True),
            sa.Column("year", sa.Integer(), nullable=True),
            sa.Column("season", sa.String(20), nullable=True),
            sa.Column("themes_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("reason", sa.String(200), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )

    existing_indexes = {idx["name"] for idx in insp.get_indexes("ignored_animes")}
    if "ix_ignored_animes_mal_id" not in existing_indexes:
        op.create_index("ix_ignored_animes_mal_id", "ignored_animes", ["mal_id"], unique=True)
    if "ix_ignored_animes_hikka_slug" not in existing_indexes:
        op.create_index("ix_ignored_animes_hikka_slug", "ignored_animes", ["hikka_slug"], unique=True)
    if "ix_ignored_animes_animethemes_id" not in existing_indexes:
        op.create_index("ix_ignored_animes_animethemes_id", "ignored_animes", ["animethemes_id"], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("ignored_animes"):
        existing_indexes = {idx["name"] for idx in insp.get_indexes("ignored_animes")}
        if "ix_ignored_animes_animethemes_id" in existing_indexes:
            op.drop_index("ix_ignored_animes_animethemes_id", table_name="ignored_animes")
        if "ix_ignored_animes_hikka_slug" in existing_indexes:
            op.drop_index("ix_ignored_animes_hikka_slug", table_name="ignored_animes")
        if "ix_ignored_animes_mal_id" in existing_indexes:
            op.drop_index("ix_ignored_animes_mal_id", table_name="ignored_animes")
        op.drop_table("ignored_animes")
