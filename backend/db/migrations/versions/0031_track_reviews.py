"""Track verification, listener votes and corrections."""
import sqlalchemy as sa
from alembic import op

revision = "0031_track_reviews"
down_revision = "0030_composite_indexes"
branch_labels = depends_on = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "verified_version" not in {col["name"] for col in inspector.get_columns("tracks")}:
        op.add_column("tracks", sa.Column("verified_version", sa.String(32)))
    if not inspector.has_table("track_review_votes"):
        op.create_table(
            "track_review_votes",
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("voter", sa.String(72), primary_key=True),
            sa.Column("version", sa.String(32), nullable=False),
            sa.Column("correct", sa.Boolean(), nullable=False),
        )
    if not inspector.has_table("track_reports"):
        op.create_table(
            "track_reports",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), nullable=False),
            sa.Column("reporter", sa.String(72), nullable=False),
            sa.Column("version", sa.String(32), nullable=False),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("changes", sa.Text(), nullable=False),
            sa.Column("note", sa.String(500), nullable=False),
            sa.Column("played_video_id", sa.String(11)),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        )
        for col in ("track_id", "reporter", "status"):
            op.create_index(f"ix_track_reports_{col}", "track_reports", [col])
        op.create_index("uq_pending_track_report", "track_reports", ["track_id", "reporter", "version"],
                        unique=True, sqlite_where=sa.text("status = 'pending'"))


def downgrade():
    op.drop_table("track_reports")
    op.drop_table("track_review_votes")
    op.drop_column("tracks", "verified_version")
