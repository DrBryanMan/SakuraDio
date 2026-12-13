"""Add Japanese (Romaji) title column to animes.

Revision ID: 0014_anime_title_ja
Revises: 0013_rewards_premium
Create Date: 2026-12-13
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0014_anime_title_ja"
down_revision = "0013_rewards_premium"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("animes"):
        return
    existing = {col["name"] for col in insp.get_columns("animes")}
    if "title_ja" not in existing:
        op.add_column("animes", sa.Column("title_ja", sa.String(255), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("animes"):
        return
    existing = {col["name"] for col in insp.get_columns("animes")}
    if "title_ja" in existing:
        with op.batch_alter_table("animes") as batch_op:
            batch_op.drop_column("title_ja")
