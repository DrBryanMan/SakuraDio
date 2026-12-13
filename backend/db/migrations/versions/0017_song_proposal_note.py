"""Add optional note (comment) column to song_proposals.

Revision ID: 0017_song_proposal_note
Revises: 0016_anime_proposals
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017_song_proposal_note"
down_revision = "0016_anime_proposals"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "song_proposals" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("song_proposals")}
    if "note" not in existing_cols:
        op.add_column("song_proposals", sa.Column("note", sa.String(200), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "song_proposals" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("song_proposals")}
    if "note" in existing_cols:
        with op.batch_alter_table("song_proposals") as batch_op:
            batch_op.drop_column("note")
