"""SQLAlchemy 2.0 ORM models for sakuradio."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import select, Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import column_property, Mapped, mapped_column, relationship

from backend.db.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_uuid() -> str:
    return str(uuid4())


class Anime(Base):
    __tablename__ = "animes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    mal_id: Mapped[int | None] = mapped_column(Integer, unique=True, index=True, nullable=True)
    animethemes_id: Mapped[int | None] = mapped_column(Integer, unique=True, index=True, nullable=True)
    hikka_slug: Mapped[str | None] = mapped_column(String(255), nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    title_ja: Mapped[str | None] = mapped_column(String(255), nullable=True)
    title_ua: Mapped[str | None] = mapped_column(String(255), nullable=True)
    poster: Mapped[str | None] = mapped_column(Text, nullable=True)
    banner: Mapped[str | None] = mapped_column(Text, nullable=True)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    season: Mapped[str | None] = mapped_column(String(20), nullable=True)
    media_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    status: Mapped[str | None] = mapped_column(String(24), nullable=True)
    episodes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    studio: Mapped[str | None] = mapped_column(String(200), nullable=True)
    genres_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    has_franchise: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    tracks: Mapped[list[Track]] = relationship(
        "Track", back_populates="anime", cascade="all, delete-orphan", passive_deletes=True
    )


class Artist(Base):
    __tablename__ = "artists"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    name_normalized: Mapped[str] = mapped_column(String(200), unique=True, index=True, nullable=False)
    alias: Mapped[str | None] = mapped_column(String(200), nullable=True)
    photo: Mapped[str | None] = mapped_column(Text, nullable=True)
    banner: Mapped[str | None] = mapped_column(Text, nullable=True)
    bio: Mapped[str | None] = mapped_column(Text, nullable=True)
    ytm_channel_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    subscribers: Mapped[str | None] = mapped_column(String(40), nullable=True)
    link_youtube_music: Mapped[str | None] = mapped_column(String(500), nullable=True)
    link_spotify: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    track_links: Mapped[list[TrackArtist]] = relationship(
        "TrackArtist", back_populates="artist", cascade="all, delete-orphan", passive_deletes=True
    )
    releases: Mapped[list[ArtistRelease]] = relationship(
        "ArtistRelease",
        back_populates="artist",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class ArtistRelease(Base):
    __tablename__ = "artist_releases"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    artist_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("artists.id", ondelete="CASCADE"), index=True, nullable=False
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    release_type: Mapped[str] = mapped_column(String(20), nullable=False, default="single")  # single | album | ep
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cover: Mapped[str | None] = mapped_column(Text, nullable=True)
    ytm_browse_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    artist: Mapped[Artist] = relationship("Artist", back_populates="releases")
    tracks: Mapped[list[Track]] = relationship(
        "Track",
        back_populates="release",
        order_by="Track.track_number, Track.created_at",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class AudioFile(Base):
    __tablename__ = "audio_files"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    filename: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    mime: Mapped[str] = mapped_column(String(100), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="library")
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    track: Mapped[Track | None] = relationship("Track", back_populates="audio_file", uselist=False)


class AudioCandidate(Base):
    __tablename__ = "audio_candidates"
    track_id: Mapped[str] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    video_id: Mapped[str] = mapped_column(String(11), primary_key=True)
    priority: Mapped[int] = mapped_column(default=1)
    failures: Mapped[int] = mapped_column(default=0)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    available: Mapped[bool | None] = mapped_column(nullable=True)


class Track(Base):
    __tablename__ = "tracks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    anime_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("animes.id", ondelete="CASCADE"), index=True, nullable=True
    )
    release_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("artist_releases.id", ondelete="CASCADE"), index=True, nullable=True
    )
    track_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    type: Mapped[str | None] = mapped_column(String(10), nullable=True)  # OP | ED | OST | None
    type_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    episode: Mapped[int | None] = mapped_column(Integer, nullable=True)
    part: Mapped[int | None] = mapped_column(Integer, nullable=True)
    part_label: Mapped[str | None] = mapped_column(String(200), nullable=True)
    album: Mapped[str | None] = mapped_column(String(200), nullable=True)
    link_youtube_music: Mapped[str | None] = mapped_column(String(500), nullable=True)
    link_spotify: Mapped[str | None] = mapped_column(String(500), nullable=True)
    alternate_video_id = column_property(
        select(AudioCandidate.video_id).where(AudioCandidate.track_id == id)
        .order_by(AudioCandidate.priority).limit(1).correlate_except(AudioCandidate).scalar_subquery(),
        expire_on_flush=False,
    )
    ytm_video_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ytm_clip_video_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    verified_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    ytm_status: Mapped[str] = mapped_column(String(20), nullable=False, default="unsearched")
    animethemes_slug: Mapped[str | None] = mapped_column(String(100), nullable=True)
    tv_video_hq: Mapped[str | None] = mapped_column(String(255), nullable=True)
    tv_video_mq: Mapped[str | None] = mapped_column(String(255), nullable=True)
    tv_audio: Mapped[str | None] = mapped_column(String(255), nullable=True)
    tv_video_duration: Mapped[float | None] = mapped_column(Float, nullable=True)
    audio_file_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("audio_files.id", ondelete="SET NULL"), unique=True, nullable=True
    )
    duration: Mapped[float] = mapped_column(Float, nullable=False, default=180.0)
    mood: Mapped[str | None] = mapped_column(String(20), nullable=True, index=True)  # calm | balanced | energetic | intense
    energy: Mapped[float | None] = mapped_column(Float, nullable=True)  # 0.0..1.0
    bpm: Mapped[float | None] = mapped_column(Float, nullable=True)
    mood_locked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    mood_analyzed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_banned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    ban_visible: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    banned_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    banned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    anime: Mapped[Anime | None] = relationship("Anime", back_populates="tracks")
    release: Mapped[ArtistRelease | None] = relationship("ArtistRelease", back_populates="tracks")
    audio_file: Mapped[AudioFile | None] = relationship("AudioFile", back_populates="track")
    artist_links: Mapped[list[TrackArtist]] = relationship(
        "TrackArtist",
        back_populates="track",
        order_by="TrackArtist.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class TrackReviewVote(Base):
    __tablename__ = "track_review_votes"

    track_id: Mapped[str] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    voter: Mapped[str] = mapped_column(String(72), primary_key=True)
    version: Mapped[str] = mapped_column(String(32))
    correct: Mapped[bool] = mapped_column(Boolean)


class TrackReport(Base):
    __tablename__ = "track_reports"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    track_id: Mapped[str] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    reporter: Mapped[str] = mapped_column(String(72), index=True)
    version: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    changes: Mapped[str] = mapped_column(Text)
    note: Mapped[str] = mapped_column(String(500))
    played_video_id: Mapped[str | None] = mapped_column(String(11))
    kind: Mapped[str] = mapped_column(String(8), default="track", server_default="track")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    __table_args__ = (
        Index("uq_pending_track_report", track_id, reporter, version, kind, unique=True,
              sqlite_where=status == "pending"),
    )


class TrackArtist(Base):
    __tablename__ = "track_artists"

    track_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True
    )
    artist_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    track: Mapped[Track] = relationship("Track", back_populates="artist_links")
    artist: Mapped[Artist] = relationship("Artist", back_populates="track_links")


class QueueItem(Base):
    __tablename__ = "queue_items"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    track_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    target: Mapped[str | None] = mapped_column(String(30), nullable=True)
    message: Mapped[str | None] = mapped_column(String(80), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    track: Mapped[Track] = relationship("Track")
    votes: Mapped[list[QueueVote]] = relationship(
        "QueueVote",
        back_populates="queue_item",
        order_by="QueueVote.voted_at",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class QueueVote(Base):
    __tablename__ = "queue_votes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    queue_item_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("queue_items.id", ondelete="CASCADE"), index=True, nullable=False
    )
    client_id: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    client_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    weight: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    is_blossom: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    voted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    receipt: Mapped[str | None] = mapped_column(String(36), default=new_uuid, nullable=True)
    queue_item: Mapped[QueueItem] = relationship("QueueItem", back_populates="votes")
    user: Mapped[User | None] = relationship("User")


class SongProposal(Base):
    __tablename__ = "song_proposals"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    client_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    title: Mapped[str] = mapped_column(String(60), nullable=False)
    artist: Mapped[str] = mapped_column(String(60), nullable=False)
    anime: Mapped[str | None] = mapped_column(String(100), nullable=True)
    link_youtube_music: Mapped[str | None] = mapped_column(String(150), nullable=True)
    link_spotify: Mapped[str | None] = mapped_column(String(150), nullable=True)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    audio_file_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("audio_files.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    reject_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    frozen_votes_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bound_track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    audio_file: Mapped[AudioFile | None] = relationship("AudioFile")
    votes: Mapped[list[ProposalVote]] = relationship(
        "ProposalVote", back_populates="proposal", cascade="all, delete-orphan", passive_deletes=True
    )


class ProposalVote(Base):
    __tablename__ = "proposal_votes"

    proposal_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("song_proposals.id", ondelete="CASCADE"), primary_key=True
    )
    client_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    voted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    proposal: Mapped[SongProposal] = relationship("SongProposal", back_populates="votes")


class AnimeProposal(Base):
    __tablename__ = "anime_proposals"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    client_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    mal_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    hikka_slug: Mapped[str | None] = mapped_column(String(255), index=True, nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    title_ua: Mapped[str | None] = mapped_column(String(255), nullable=True)
    title_ja: Mapped[str | None] = mapped_column(String(255), nullable=True)
    poster: Mapped[str | None] = mapped_column(Text, nullable=True)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    season: Mapped[str | None] = mapped_column(String(20), nullable=True)
    themes_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    reject_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    frozen_votes_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bound_anime_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("animes.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    votes: Mapped[list[AnimeProposalVote]] = relationship(
        "AnimeProposalVote", back_populates="proposal", cascade="all, delete-orphan", passive_deletes=True
    )


class AnimeProposalVote(Base):
    __tablename__ = "anime_proposal_votes"

    proposal_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("anime_proposals.id", ondelete="CASCADE"), primary_key=True
    )
    client_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    voted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    proposal: Mapped[AnimeProposal] = relationship("AnimeProposal", back_populates="votes")


class PlayLog(Base):
    __tablename__ = "play_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), index=True, nullable=True
    )
    metered: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    track_title: Mapped[str] = mapped_column(String(255), nullable=False)
    artist_display: Mapped[str] = mapped_column(String(500), nullable=False)
    anime_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    anime_title: Mapped[str] = mapped_column(String(255), nullable=False)
    anime_poster: Mapped[str | None] = mapped_column(Text, nullable=True)
    requested_by: Mapped[str | None] = mapped_column(String(30), nullable=True)
    requested_by_user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    played_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True, nullable=False)


class RequestLog(Base):
    __tablename__ = "request_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), index=True, nullable=True
    )
    anime_id: Mapped[str | None] = mapped_column(String(36), index=True, nullable=True)
    track_title: Mapped[str] = mapped_column(String(255), nullable=False)
    artist_display: Mapped[str] = mapped_column(String(500), nullable=False)
    anime_title: Mapped[str] = mapped_column(String(255), nullable=False)
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    target: Mapped[str | None] = mapped_column(String(30), nullable=True)
    message: Mapped[str | None] = mapped_column(String(80), nullable=True)
    event_type: Mapped[str] = mapped_column(String(20), nullable=False, default="vote")  # order | vote | played
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )


class ListenLog(Base):
    __tablename__ = "listen_logs"
    __table_args__ = (
        UniqueConstraint("play_log_id", "user_id", name="uq_listen_logs_play_user"),
        Index("ix_listen_logs_user_listened_at", "user_id", "listened_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    play_log_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("play_logs.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), index=True, nullable=True
    )
    anime_id: Mapped[str | None] = mapped_column(String(36), index=True, nullable=True)
    listened_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )


class MediaImage(Base):
    __tablename__ = "media_images"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    filename: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    mime: Mapped[str] = mapped_column(String(100), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    username: Mapped[str] = mapped_column(String(30), nullable=False)
    username_normalized: Mapped[str] = mapped_column(String(30), unique=True, index=True, nullable=False)
    login: Mapped[str | None] = mapped_column(String(40), nullable=True)
    login_normalized: Mapped[str | None] = mapped_column(String(40), unique=True, index=True, nullable=True)
    custom_username: Mapped[str | None] = mapped_column(String(30), nullable=True)
    nick_source: Mapped[str] = mapped_column(String(16), nullable=False, default="custom")  # custom | hikka
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="user")  # user | premium | admin
    premium_tier: Mapped[str | None] = mapped_column(String(20), nullable=True)
    premium_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    blossom_balance: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    hikka_bonus_granted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    referral_code: Mapped[str | None] = mapped_column(String(24), nullable=True, unique=True, index=True)
    referred_by_user_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    referral_rewarded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    avatar: Mapped[str | None] = mapped_column(Text, nullable=True)
    cover: Mapped[str | None] = mapped_column(Text, nullable=True)
    bio: Mapped[str | None] = mapped_column(String(160), nullable=True)
    gender: Mapped[str | None] = mapped_column(String(16), nullable=True)  # male | female | None
    social_links_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    cover_preset: Mapped[str | None] = mapped_column(String(32), nullable=True)
    cover_layout: Mapped[str] = mapped_column(String(16), nullable=False, default="tall")  # classic | tall | full
    cover_position: Mapped[str | None] = mapped_column(String(16), nullable=True)  # e.g. "50% 26%"
    pinned_track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), index=True, nullable=True
    )
    showcase_anime_ids_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    profile_accent_hue: Mapped[int | None] = mapped_column(Integer, nullable=True)
    wall_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    privacy_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    hikka_reference: Mapped[str | None] = mapped_column(String(64), unique=True, index=True, nullable=True)
    hikka_username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    hikka_access_token_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    hikka_token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    hikka_token_scopes: Mapped[str | None] = mapped_column(String(255), nullable=True)
    hikka_watchlist_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="ask")  # always | ask | never
    telegram_chat_id: Mapped[str | None] = mapped_column(String(32), unique=True, index=True, nullable=True)
    telegram_username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    telegram_linked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    telegram_link_token: Mapped[str | None] = mapped_column(String(64), unique=True, index=True, nullable=True)
    telegram_link_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    notification_prefs_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    favorites: Mapped[list[UserFavorite]] = relationship(
        "UserFavorite", back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    favorite_artists: Mapped[list[UserFavoriteArtist]] = relationship(
        "UserFavoriteArtist", back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )
    playlists: Mapped[list[Playlist]] = relationship(
        "Playlist", back_populates="owner", cascade="all, delete-orphan", passive_deletes=True
    )
    playlist_likes: Mapped[list[PlaylistLike]] = relationship(
        "PlaylistLike", back_populates="user", cascade="all, delete-orphan", passive_deletes=True
    )


class UserFollow(Base):
    __tablename__ = "user_follows"

    follower_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    following_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ProfileWallPost(Base):
    __tablename__ = "profile_wall_posts"
    __table_args__ = (
        Index("ix_profile_wall_posts_profile_created_at", "profile_user_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    profile_user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    author_user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    text: Mapped[str] = mapped_column(String(300), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )

    author: Mapped[User] = relationship("User", foreign_keys=[author_user_id])


class RewardLedger(Base):
    __tablename__ = "reward_ledger"
    __table_args__ = (
        Index("ix_reward_ledger_user_created", "user_id", "created_at", "id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    operation: Mapped[str | None] = mapped_column(String(96), unique=True, nullable=True)
    blossom_delta: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    premium_tier: Mapped[str | None] = mapped_column(String(20), nullable=True)
    premium_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    note: Mapped[str | None] = mapped_column(String(240), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)


class PromoCampaign(Base):
    __tablename__ = "promo_campaigns"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    code: Mapped[str] = mapped_column(String(48), unique=True, index=True, nullable=False)
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    blossom_amount: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    premium_tier: Mapped[str | None] = mapped_column(String(20), nullable=True)
    premium_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_redemptions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    starts_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class PromoRedemption(Base):
    __tablename__ = "promo_redemptions"

    promo_id: Mapped[str] = mapped_column(String(36), ForeignKey("promo_campaigns.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    redeemed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class UserFavorite(Base):
    __tablename__ = "user_favorites"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    track_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship("User", back_populates="favorites")
    track: Mapped[Track] = relationship("Track")


class UserFavoriteArtist(Base):
    __tablename__ = "user_favorite_artists"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    artist_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    user: Mapped[User] = relationship("User", back_populates="favorite_artists")
    artist: Mapped[Artist] = relationship("Artist")


class IgnoredAnime(Base):
    __tablename__ = "ignored_animes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    mal_id: Mapped[int | None] = mapped_column(Integer, unique=True, index=True, nullable=True)
    hikka_slug: Mapped[str | None] = mapped_column(String(255), unique=True, index=True, nullable=True)
    animethemes_id: Mapped[int | None] = mapped_column(Integer, unique=True, index=True, nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    title_ua: Mapped[str | None] = mapped_column(String(255), nullable=True)
    poster: Mapped[str | None] = mapped_column(Text, nullable=True)
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    season: Mapped[str | None] = mapped_column(String(20), nullable=True)
    themes_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class IgnoredTrack(Base):
    __tablename__ = "ignored_tracks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    anime_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("animes.id", ondelete="SET NULL"), index=True, nullable=True
    )
    mal_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    hikka_slug: Mapped[str | None] = mapped_column(String(255), index=True, nullable=True)
    animethemes_id: Mapped[int | None] = mapped_column(Integer, index=True, nullable=True)
    anime_title: Mapped[str] = mapped_column(String(255), nullable=False)
    anime_title_ua: Mapped[str | None] = mapped_column(String(255), nullable=True)
    anime_poster: Mapped[str | None] = mapped_column(Text, nullable=True)
    track_slug: Mapped[str | None] = mapped_column(String(100), nullable=True)
    track_type: Mapped[str | None] = mapped_column(String(10), nullable=True)
    type_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    canonical_title: Mapped[str] = mapped_column(String(255), index=True, nullable=False)
    artists_display: Mapped[str | None] = mapped_column(String(500), nullable=True)
    reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="text")  # text | order | playlist
    client_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    guest_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("guest_profiles.id", ondelete="SET NULL"), index=True, nullable=True
    )
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    mentions_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    track_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="SET NULL"), index=True, nullable=True
    )
    meta_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_pinned: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )

    user: Mapped[User | None] = relationship("User")
    guest: Mapped[GuestProfile | None] = relationship("GuestProfile")
    track: Mapped[Track | None] = relationship("Track")
    reactions: Mapped[list[ChatMessageReaction]] = relationship(
        "ChatMessageReaction",
        back_populates="message",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class ChatMessageReaction(Base):
    __tablename__ = "chat_message_reactions"
    __table_args__ = (
        UniqueConstraint("message_id", "emoji", "reactor_key", name="uq_chat_msg_reaction"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    message_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("chat_messages.id", ondelete="CASCADE"), index=True, nullable=False
    )
    emoji: Mapped[str] = mapped_column(String(16), nullable=False)
    reactor_key: Mapped[str] = mapped_column(String(72), nullable=False, index=True)
    reactor_nick: Mapped[str] = mapped_column(String(32), nullable=False, default="Анонім")
    user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    message: Mapped[ChatMessage] = relationship("ChatMessage", back_populates="reactions")


class Playlist(Base):
    __tablename__ = "playlists"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    owner_user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=True
    )
    title: Mapped[str] = mapped_column(String(60), nullable=False)
    description: Mapped[str | None] = mapped_column(String(240), nullable=True)
    cover: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    is_official: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    owner: Mapped[User | None] = relationship("User", back_populates="playlists")
    items: Mapped[list[PlaylistTrack]] = relationship(
        "PlaylistTrack",
        back_populates="playlist",
        order_by="PlaylistTrack.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    likes: Mapped[list[PlaylistLike]] = relationship(
        "PlaylistLike",
        back_populates="playlist",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class PlaylistTrack(Base):
    __tablename__ = "playlist_tracks"

    playlist_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True
    )
    track_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    added_by_user_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    playlist: Mapped[Playlist] = relationship("Playlist", back_populates="items")
    track: Mapped[Track] = relationship("Track")


class PlaylistLike(Base):
    __tablename__ = "playlist_likes"

    playlist_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    playlist: Mapped[Playlist] = relationship("Playlist", back_populates="likes")
    user: Mapped[User] = relationship("User", back_populates="playlist_likes")


class GuestProfile(Base):
    __tablename__ = "guest_profiles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    current_nick: Mapped[str | None] = mapped_column(String(30), nullable=True)
    current_nick_normalized: Mapped[str | None] = mapped_column(String(30), index=True, nullable=True)
    avatar_hue: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    last_nick_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    client_ids: Mapped[list[GuestClientId]] = relationship(
        "GuestClientId", back_populates="guest", cascade="all, delete-orphan", passive_deletes=True
    )
    ips: Mapped[list[GuestIp]] = relationship(
        "GuestIp", back_populates="guest", cascade="all, delete-orphan", passive_deletes=True
    )
    nick_history: Mapped[list[GuestNickHistory]] = relationship(
        "GuestNickHistory",
        back_populates="guest",
        order_by="GuestNickHistory.changed_at.desc()",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class GuestClientId(Base):
    __tablename__ = "guest_client_ids"

    client_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    guest_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("guest_profiles.id", ondelete="CASCADE"), index=True, nullable=False
    )
    last_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    guest: Mapped[GuestProfile] = relationship("GuestProfile", back_populates="client_ids")


class GuestIp(Base):
    __tablename__ = "guest_ips"

    guest_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("guest_profiles.id", ondelete="CASCADE"), primary_key=True
    )
    ip_address: Mapped[str] = mapped_column(String(64), primary_key=True, index=True)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

    guest: Mapped[GuestProfile] = relationship("GuestProfile", back_populates="ips")


class GuestNickHistory(Base):
    __tablename__ = "guest_nick_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    guest_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("guest_profiles.id", ondelete="CASCADE"), index=True, nullable=False
    )
    nick: Mapped[str] = mapped_column(String(30), nullable=False)
    nick_normalized: Mapped[str] = mapped_column(String(30), index=True, nullable=False)
    ip_address: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    client_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    changed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )

    guest: Mapped[GuestProfile] = relationship("GuestProfile", back_populates="nick_history")


class AchievementDefinition(Base):
    __tablename__ = "achievement_definitions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    category: Mapped[str] = mapped_column(String(32), nullable=False, default="radio", index=True)
    icon: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    rarity: Mapped[str] = mapped_column(String(20), nullable=False, default="common")
    is_secret: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft", index=True)  # draft | published | archived
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    trigger_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="metric")  # metric | manual | custom
    metric_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    condition_params_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    tiers_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class UserAchievement(Base):
    __tablename__ = "user_achievements"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    achievement_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("achievement_definitions.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unlocked_tier: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unlocked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_tier_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    granted_by_admin: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class UserNotification(Base):
    __tablename__ = "user_notifications"
    __table_args__ = (
        Index("ix_user_notifications_user_read_created_at", "user_id", "is_read", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="system", index=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    link: Mapped[str | None] = mapped_column(String(256), nullable=True)
    actor_username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    actor_avatar: Mapped[str | None] = mapped_column(String(256), nullable=True)
    is_read: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True, nullable=False
    )


class RadioCheckpoint(Base):
    __tablename__ = "radio_checkpoint"
    id: Mapped[int] = mapped_column(primary_key=True)
    payload: Mapped[str] = mapped_column(Text)


class ListeningTime(Base):
    __tablename__ = "listening_time"
    play_id: Mapped[int] = mapped_column(ForeignKey("play_logs.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    milliseconds: Mapped[int] = mapped_column(default=0)
    qualified: Mapped[bool] = mapped_column(default=False)


class ImportJob(Base):
    __tablename__ = "import_jobs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    kind: Mapped[str] = mapped_column(String(16))
    state: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    payload: Mapped[str] = mapped_column(Text)
    progress: Mapped[str] = mapped_column(Text, default="[]")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Discovery(Base):
    __tablename__ = "discoveries"
    listener_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    track_id: Mapped[str] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    author_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
