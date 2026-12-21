"""Playback checkpoints, jobs, hearing time, alternative audio and discovery attribution."""
import sqlalchemy as sa
from alembic import op

revision = "0029_radio_reliability"
down_revision = "0028_chat_reactions_and_pins"
branch_labels = depends_on = None


def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "metered" not in {c["name"] for c in inspector.get_columns("play_logs")}:
        op.add_column("play_logs", sa.Column("metered", sa.Boolean(), nullable=False, server_default="0"))
    if "receipt" not in {c["name"] for c in inspector.get_columns("queue_votes")}:
        op.add_column("queue_votes", sa.Column("receipt", sa.String(36)))
        op.execute("UPDATE queue_votes SET receipt=lower(hex(randomblob(16)))")
    if "operation" not in {c["name"] for c in inspector.get_columns("reward_ledger")}:
        op.add_column("reward_ledger", sa.Column("operation", sa.String(96)))
        op.create_index("uq_reward_operation", "reward_ledger", ["operation"], unique=True)
    if not inspector.has_table("audio_candidates"):
        op.create_table("audio_candidates",
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("video_id", sa.String(11), primary_key=True),
            sa.Column("priority", sa.Integer(), nullable=False),
            sa.Column("failures", sa.Integer(), nullable=False),
            sa.Column("checked_at", sa.DateTime(timezone=True)),
            sa.Column("available", sa.Boolean()))
    if not inspector.has_table("discoveries"):
        op.create_table("discoveries",
            sa.Column("listener_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("author_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
        op.create_index("ix_discoveries_author_id", "discoveries", ["author_id"])
    if not inspector.has_table("import_jobs"):
        op.create_table("import_jobs",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("kind", sa.String(16), nullable=False),
            sa.Column("state", sa.String(16), nullable=False),
            sa.Column("payload", sa.Text(), nullable=False),
            sa.Column("progress", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
        op.create_index("ix_import_jobs_state", "import_jobs", ["state"])
    if not inspector.has_table("listening_time"):
        op.create_table("listening_time",
            sa.Column("play_id", sa.Integer(), sa.ForeignKey("play_logs.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("milliseconds", sa.Integer(), nullable=False),
            sa.Column("qualified", sa.Boolean(), nullable=False))
        op.create_index("ix_listening_time_user_id", "listening_time", ["user_id"])
    if not inspector.has_table("radio_checkpoint"):
        op.create_table("radio_checkpoint", sa.Column("id", sa.Integer(), primary_key=True),
                        sa.Column("payload", sa.Text(), nullable=False))


def downgrade():
    for table in ("audio_candidates", "discoveries", "import_jobs", "listening_time", "radio_checkpoint"):
        op.drop_table(table)
    op.drop_index("uq_reward_operation", table_name="reward_ledger")
    op.drop_column("reward_ledger", "operation")
    op.drop_column("queue_votes", "receipt")
    op.drop_column("play_logs", "metered")
