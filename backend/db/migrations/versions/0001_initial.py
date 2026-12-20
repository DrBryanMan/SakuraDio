"""Initial sakuradio. schema.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-05
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "animes",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("mal_id", sa.Integer(), nullable=True, unique=True),
        sa.Column("animethemes_id", sa.Integer(), nullable=True, unique=True),
        sa.Column("hikka_slug", sa.String(255), nullable=True),
        sa.Column("title", sa.String(255), nullable=False),
        sa.Column("title_ua", sa.String(255), nullable=True),
        sa.Column("poster", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_animes_mal_id", "animes", ["mal_id"], unique=True)
    op.create_index("ix_animes_animethemes_id", "animes", ["animethemes_id"], unique=True)

    op.create_table(
        "artists",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("name_normalized", sa.String(200), nullable=False, unique=True),
        sa.Column("alias", sa.String(200), nullable=True),
        sa.Column("photo", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_artists_name_normalized", "artists", ["name_normalized"], unique=True)

    op.create_table(
        "audio_files",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("filename", sa.String(255), nullable=False, unique=True),
        sa.Column("original_name", sa.String(255), nullable=False),
        sa.Column("mime", sa.String(100), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("duration", sa.Float(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "tracks",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("anime_id", sa.String(36), sa.ForeignKey("animes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(255), nullable=False),
        sa.Column("type", sa.String(10), nullable=True),
        sa.Column("type_number", sa.Integer(), nullable=True),
        sa.Column("episode", sa.Integer(), nullable=True),
        sa.Column("part", sa.Integer(), nullable=True),
        sa.Column("part_label", sa.String(200), nullable=True),
        sa.Column("album", sa.String(200), nullable=True),
        sa.Column("link_youtube_music", sa.String(500), nullable=True),
        sa.Column("link_spotify", sa.String(500), nullable=True),
        sa.Column("ytm_video_id", sa.String(32), nullable=True),
        sa.Column("ytm_status", sa.String(20), nullable=False, server_default="unsearched"),
        sa.Column("animethemes_slug", sa.String(100), nullable=True),
        sa.Column("audio_file_id", sa.String(36), sa.ForeignKey("audio_files.id", ondelete="SET NULL"), nullable=True, unique=True),
        sa.Column("duration", sa.Float(), nullable=False, server_default="180.0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_tracks_anime_id", "tracks", ["anime_id"])

    op.create_table(
        "track_artists",
        sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("artist_id", sa.String(36), sa.ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
    )

    op.create_table(
        "queue_items",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="CASCADE"), nullable=False, unique=True),
        sa.Column("target", sa.String(30), nullable=True),
        sa.Column("message", sa.String(80), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "queue_votes",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("queue_item_id", sa.String(36), sa.ForeignKey("queue_items.id", ondelete="CASCADE"), nullable=False),
        sa.Column("client_id", sa.String(64), nullable=False, unique=True),
        sa.Column("client_ip", sa.String(64), nullable=True),
        sa.Column("nick", sa.String(30), nullable=False),
        sa.Column("voted_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_queue_votes_queue_item_id", "queue_votes", ["queue_item_id"])

    op.create_table(
        "song_proposals",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("client_id", sa.String(64), nullable=True),
        sa.Column("nick", sa.String(30), nullable=False),
        sa.Column("title", sa.String(60), nullable=False),
        sa.Column("artist", sa.String(60), nullable=False),
        sa.Column("anime", sa.String(100), nullable=True),
        sa.Column("link_youtube_music", sa.String(150), nullable=True),
        sa.Column("link_spotify", sa.String(150), nullable=True),
        sa.Column("audio_file_id", sa.String(36), sa.ForeignKey("audio_files.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("reject_reason", sa.String(200), nullable=True),
        sa.Column("frozen_votes_count", sa.Integer(), nullable=True),
        sa.Column("bound_track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("moderated_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "proposal_votes",
        sa.Column("proposal_id", sa.String(36), sa.ForeignKey("song_proposals.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("client_id", sa.String(64), primary_key=True),
        sa.Column("voted_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "play_logs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("track_title", sa.String(255), nullable=False),
        sa.Column("artist_display", sa.String(500), nullable=False),
        sa.Column("anime_id", sa.String(36), nullable=True),
        sa.Column("anime_title", sa.String(255), nullable=False),
        sa.Column("anime_poster", sa.Text(), nullable=True),
        sa.Column("requested_by", sa.String(30), nullable=True),
        sa.Column("played_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_play_logs_track_id", "play_logs", ["track_id"])
    op.create_index("ix_play_logs_played_at", "play_logs", ["played_at"])

    op.create_table(
        "request_logs",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("track_id", sa.String(36), sa.ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True),
        sa.Column("anime_id", sa.String(36), nullable=True),
        sa.Column("track_title", sa.String(255), nullable=False),
        sa.Column("artist_display", sa.String(500), nullable=False),
        sa.Column("anime_title", sa.String(255), nullable=False),
        sa.Column("nick", sa.String(30), nullable=False),
        sa.Column("target", sa.String(30), nullable=True),
        sa.Column("message", sa.String(80), nullable=True),
        sa.Column("event_type", sa.String(20), nullable=False, server_default="vote"),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_request_logs_track_id", "request_logs", ["track_id"])
    op.create_index("ix_request_logs_anime_id", "request_logs", ["anime_id"])
    op.create_index("ix_request_logs_requested_at", "request_logs", ["requested_at"])

    op.create_table(
        "media_images",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("filename", sa.String(255), nullable=False, unique=True),
        sa.Column("mime", sa.String(100), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("media_images")
    op.drop_table("request_logs")
    op.drop_table("play_logs")
    op.drop_table("proposal_votes")
    op.drop_table("song_proposals")
    op.drop_table("queue_votes")
    op.drop_table("queue_items")
    op.drop_table("track_artists")
    op.drop_table("tracks")
    op.drop_table("audio_files")
    op.drop_table("artists")
    op.drop_table("animes")
