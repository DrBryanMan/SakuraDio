"""Add Hikka watchlist OAuth token storage and user watchlist preference mode.

Revision ID: 0019_hikka_watchlist
Revises: 0018_track_mood
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0019_hikka_watchlist"
down_revision = "0018_track_mood"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "users" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("users")}
    if "hikka_access_token_enc" not in existing_cols:
        op.add_column("users", sa.Column("hikka_access_token_enc", sa.Text(), nullable=True))
    if "hikka_token_expires_at" not in existing_cols:
        op.add_column("users", sa.Column("hikka_token_expires_at", sa.DateTime(timezone=True), nullable=True))
    if "hikka_token_scopes" not in existing_cols:
        op.add_column("users", sa.Column("hikka_token_scopes", sa.String(255), nullable=True))
    if "hikka_watchlist_mode" not in existing_cols:
        op.add_column(
            "users",
            sa.Column("hikka_watchlist_mode", sa.String(16), nullable=False, server_default="ask"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "users" not in insp.get_table_names():
        return
    existing_cols = {c["name"] for c in insp.get_columns("users")}
    to_drop = [
        col
        for col in (
            "hikka_watchlist_mode",
            "hikka_token_scopes",
            "hikka_token_expires_at",
            "hikka_access_token_enc",
        )
        if col in existing_cols
    ]
    if to_drop:
        with op.batch_alter_table("users") as batch_op:
            for col in to_drop:
                batch_op.drop_column(col)
