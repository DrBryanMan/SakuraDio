"""Add login, custom_username, and nick_source columns to users.

Revision ID: 0003_user_login_nick_source
Revises: 0002_users_favorites_hikka
Create Date: 2026-12-06
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0003_user_login_nick_source"
down_revision = "0002_users_favorites_hikka"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.add_column(sa.Column("login", sa.String(40), nullable=True))
        batch.add_column(sa.Column("login_normalized", sa.String(40), nullable=True))
        batch.add_column(sa.Column("custom_username", sa.String(30), nullable=True))
        batch.add_column(sa.Column("nick_source", sa.String(16), nullable=False, server_default="custom"))
        batch.create_index("ix_users_login_normalized", ["login_normalized"], unique=True)

    # Backfill existing rows cleanly
    op.execute(
        """
        UPDATE users
        SET
            login = CASE WHEN password_hash IS NOT NULL THEN username ELSE NULL END,
            login_normalized = CASE WHEN password_hash IS NOT NULL THEN username_normalized ELSE NULL END,
            custom_username = CASE WHEN hikka_reference IS NULL THEN username ELSE NULL END,
            nick_source = CASE WHEN hikka_reference IS NOT NULL AND password_hash IS NULL THEN 'hikka' ELSE 'custom' END
        """
    )


def downgrade() -> None:
    with op.batch_alter_table("users") as batch:
        batch.drop_index("ix_users_login_normalized")
        batch.drop_column("nick_source")
        batch.drop_column("custom_username")
        batch.drop_column("login_normalized")
        batch.drop_column("login")
