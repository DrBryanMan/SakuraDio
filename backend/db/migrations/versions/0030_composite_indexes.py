"""Add composite indexes for listen logs, profile wall posts, and user notifications."""

import sqlalchemy as sa
from alembic import op

revision = "0030_composite_indexes"
down_revision = "0029_radio_reliability"
branch_labels = depends_on = None

_INDEXES = (
    ("listen_logs", "ix_listen_logs_user_listened_at", ["user_id", "listened_at"]),
    ("profile_wall_posts", "ix_profile_wall_posts_profile_created_at", ["profile_user_id", "created_at"]),
    (
        "user_notifications",
        "ix_user_notifications_user_read_created_at",
        ["user_id", "is_read", "created_at"],
    ),
)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table_name, index_name, cols in _INDEXES:
        if not inspector.has_table(table_name):
            continue
        existing = {idx["name"] for idx in inspector.get_indexes(table_name)}
        if index_name not in existing:
            op.create_index(index_name, table_name, cols)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table_name, index_name, _cols in _INDEXES:
        if not inspector.has_table(table_name):
            continue
        existing = {idx["name"] for idx in inspector.get_indexes(table_name)}
        if index_name in existing:
            op.drop_index(index_name, table_name=table_name)
