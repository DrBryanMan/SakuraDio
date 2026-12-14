"""Add mood, energy, bpm, mood_locked, mood_analyzed_at columns to tracks.

Revision ID: 0018_track_mood
Revises: 0017_song_proposal_note
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0018_track_mood"
down_revision = "0017_song_proposal_note"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "tracks" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("tracks")}
    if "mood" not in existing_cols:
        op.add_column("tracks", sa.Column("mood", sa.String(20), nullable=True))
    if "energy" not in existing_cols:
        op.add_column("tracks", sa.Column("energy", sa.Float(), nullable=True))
    if "bpm" not in existing_cols:
        op.add_column("tracks", sa.Column("bpm", sa.Float(), nullable=True))
    if "mood_locked" not in existing_cols:
        op.add_column(
            "tracks",
            sa.Column("mood_locked", sa.Boolean(), nullable=False, server_default=sa.false()),
        )
    if "mood_analyzed_at" not in existing_cols:
        op.add_column("tracks", sa.Column("mood_analyzed_at", sa.DateTime(timezone=True), nullable=True))

    existing_indexes = {idx["name"] for idx in insp.get_indexes("tracks")}
    if "ix_tracks_mood" not in existing_indexes:
        op.create_index("ix_tracks_mood", "tracks", ["mood"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "tracks" not in insp.get_table_names():
        return
    existing_indexes = {idx["name"] for idx in insp.get_indexes("tracks")}
    if "ix_tracks_mood" in existing_indexes:
        op.drop_index("ix_tracks_mood", table_name="tracks")
    existing_cols = {c["name"] for c in insp.get_columns("tracks")}
    to_drop = [c for c in ("mood_analyzed_at", "mood_locked", "bpm", "energy", "mood") if c in existing_cols]
    if to_drop:
        with op.batch_alter_table("tracks") as batch_op:
            for col in to_drop:
                batch_op.drop_column(col)
