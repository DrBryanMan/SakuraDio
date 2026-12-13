"""Add anime_proposals and anime_proposal_votes tables for title requests.

Revision ID: 0016_anime_proposals
Revises: 0015_track_ban_visible
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0016_anime_proposals"
down_revision = "0015_track_ban_visible"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "anime_proposals" not in tables:
        op.create_table(
            "anime_proposals",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("client_id", sa.String(64), nullable=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("nick", sa.String(30), nullable=False),
            sa.Column("mal_id", sa.Integer(), nullable=True),
            sa.Column("hikka_slug", sa.String(255), nullable=True),
            sa.Column("title", sa.String(255), nullable=False),
            sa.Column("title_ua", sa.String(255), nullable=True),
            sa.Column("title_ja", sa.String(255), nullable=True),
            sa.Column("poster", sa.Text(), nullable=True),
            sa.Column("year", sa.Integer(), nullable=True),
            sa.Column("season", sa.String(20), nullable=True),
            sa.Column("themes_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("note", sa.String(200), nullable=True),
            sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
            sa.Column("reject_reason", sa.String(200), nullable=True),
            sa.Column("frozen_votes_count", sa.Integer(), nullable=True),
            sa.Column("bound_anime_id", sa.String(36), sa.ForeignKey("animes.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("moderated_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_anime_proposals_user_id", "anime_proposals", ["user_id"])
        op.create_index("ix_anime_proposals_mal_id", "anime_proposals", ["mal_id"])
        op.create_index("ix_anime_proposals_hikka_slug", "anime_proposals", ["hikka_slug"])

    if "anime_proposal_votes" not in tables:
        op.create_table(
            "anime_proposal_votes",
            sa.Column(
                "proposal_id",
                sa.String(36),
                sa.ForeignKey("anime_proposals.id", ondelete="CASCADE"),
                primary_key=True,
            ),
            sa.Column("client_id", sa.String(64), primary_key=True),
            sa.Column("voted_at", sa.DateTime(timezone=True), nullable=False),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "anime_proposal_votes" in tables:
        op.drop_table("anime_proposal_votes")
    if "anime_proposals" in tables:
        op.drop_table("anime_proposals")
