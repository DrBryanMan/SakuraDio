"""Track report kind (track data vs. mood) so listeners can dispute a mood label."""
import sqlalchemy as sa
from alembic import op

revision = "0033_track_report_kind"
down_revision = "0032_backfill_hikka_bonus"
branch_labels = depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "kind" not in {col["name"] for col in inspector.get_columns("track_reports")}:
        op.add_column("track_reports", sa.Column("kind", sa.String(8), nullable=False, server_default="track"))
    op.execute("DROP INDEX IF EXISTS uq_pending_track_report")
    op.create_index("uq_pending_track_report", "track_reports", ["track_id", "reporter", "version", "kind"],
                    unique=True, sqlite_where=sa.text("status = 'pending'"))


def downgrade():
    op.execute("DROP INDEX IF EXISTS uq_pending_track_report")
    op.create_index("uq_pending_track_report", "track_reports", ["track_id", "reporter", "version"],
                    unique=True, sqlite_where=sa.text("status = 'pending'"))
    op.drop_column("track_reports", "kind")
