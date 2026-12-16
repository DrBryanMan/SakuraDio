"""Add achievement_definitions and user_achievements tables.

Revision ID: 0020_achievements
Revises: 0019_hikka_watchlist
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0020_achievements"
down_revision = "0019_hikka_watchlist"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "achievement_definitions" not in tables:
        op.create_table(
            "achievement_definitions",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("title", sa.String(100), nullable=False),
            sa.Column("description", sa.String(300), nullable=False, server_default=""),
            sa.Column("category", sa.String(32), nullable=False, server_default="radio"),
            sa.Column("icon", sa.String(255), nullable=False, server_default=""),
            sa.Column("rarity", sa.String(20), nullable=False, server_default="common"),
            sa.Column("is_secret", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("status", sa.String(20), nullable=False, server_default="draft"),
            sa.Column("sort_order", sa.Integer(), nullable=False, server_default="100"),
            sa.Column("trigger_mode", sa.String(20), nullable=False, server_default="metric"),
            sa.Column("metric_key", sa.String(64), nullable=True),
            sa.Column("condition_params_json", sa.Text(), nullable=True),
            sa.Column("tiers_json", sa.Text(), nullable=False, server_default="[]"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_achievement_definitions_category", "achievement_definitions", ["category"])
        op.create_index("ix_achievement_definitions_status", "achievement_definitions", ["status"])

    if "user_achievements" not in tables:
        op.create_table(
            "user_achievements",
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column(
                "achievement_id",
                sa.String(64),
                sa.ForeignKey("achievement_definitions.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("progress", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("unlocked_tier", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("unlocked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_tier_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("granted_by_admin", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_user_achievements_achievement_id", "user_achievements", ["achievement_id"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "user_achievements" in tables:
        op.drop_table("user_achievements")
    if "achievement_definitions" in tables:
        op.drop_table("achievement_definitions")
