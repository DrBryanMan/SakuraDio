"""Pydantic v2 request models for REST API validation."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, StrictBool


class LoginRequest(BaseModel):
    username: str = Field(default="", max_length=100)
    password: str = Field(default="", max_length=200)
    token: str = Field(default="", max_length=300)


class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=30)
    password: str = Field(min_length=6, max_length=128)
    referralCode: str | None = Field(default=None, max_length=24)


class HikkaExchangeRequest(BaseModel):
    requestReference: str = Field(min_length=8, max_length=128)
    referralCode: str | None = Field(default=None, max_length=24)


class PromoRedeemRequest(BaseModel):
    code: str = Field(min_length=1, max_length=48)


class AdminPremiumRequest(BaseModel):
    tier: str = Field(min_length=1, max_length=20)
    days: int = Field(default=30, ge=1, le=3660)


class AdminBlossomRequest(BaseModel):
    amount: int = Field(ge=-100000, le=100000)
    reason: str | None = Field(default=None, max_length=240)


class PromoCampaignRequest(BaseModel):
    code: str = Field(min_length=1, max_length=48)
    title: str = Field(min_length=1, max_length=100)
    blossomAmount: int = Field(default=0, ge=0, le=100000)
    premiumTier: str | None = Field(default=None, max_length=20)
    premiumDays: int = Field(default=0, ge=0, le=3660)
    maxRedemptions: int | None = Field(default=None, ge=1)
    startsAt: int | None = None
    endsAt: int | None = None
    isActive: bool = True


class ProfileUpdateRequest(BaseModel):
    username: str | None = Field(default=None, max_length=30)
    avatar: str | None = Field(default=None, max_length=1000)
    cover: str | None = Field(default=None, max_length=1000)
    currentPassword: str | None = Field(default=None, max_length=128)
    newPassword: str | None = Field(default=None, max_length=128)


class TrackReviewRequest(BaseModel):
    version: str = Field(pattern=r"^[0-9a-f]{32}$")


class TrackVoteRequest(TrackReviewRequest):
    correct: StrictBool


class TrackReportRequest(TrackReviewRequest):
    youtubeMusic: str = Field(default="", max_length=500)
    spotify: str = Field(default="", max_length=500)
    title: str = Field(default="", max_length=255)
    artist: str = Field(default="", max_length=400)
    album: str = Field(default="", max_length=200)
    type: str | None = Field(default=None, pattern="^(OP|ED|OST)$")
    typeNumber: int | None = Field(default=None, ge=1, le=9999)
    episode: int | None = Field(default=None, ge=1, le=9999)
    part: int | None = Field(default=None, ge=1, le=9999)
    partLabel: str = Field(default="", max_length=200)
    note: str = Field(default="", max_length=500)
    playedVideoId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{11}$")
    kind: str = Field(default="track", pattern="^(track|mood)$")
    mood: str | None = Field(default=None, max_length=20)


class ProposalVoteRequest(BaseModel):
    vote: bool


class GuestNickUpdateRequest(BaseModel):
    nick: str = Field(default="", max_length=30)


class ProposalRejectRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=200)


class AnimeProposalCreateRequest(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    nick: str | None = Field(default="Анонім", max_length=30)
    note: str | None = Field(default=None, max_length=200)


class AnimeHikkaCreateRequest(BaseModel):
    malId: int | None = None
    hikkaSlug: str | None = Field(default=None, max_length=255)
    title: str = Field(min_length=1, max_length=255)
    titleJa: str | None = Field(default=None, max_length=255)
    titleUa: str | None = Field(default=None, max_length=255)
    poster: str | None = Field(default=None, max_length=1000)
    importThemes: bool = True


class AnimeUpdateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    titleJa: str | None = Field(default=None, max_length=255)
    titleUa: str | None = Field(default=None, max_length=255)
    poster: str | None = Field(default=None, max_length=1000)


class TrackUpsertRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    artist: str | None = Field(default=None, max_length=200)
    extraArtists: list[str] | str | None = None
    artistIds: list[str] | None = None
    type: str | None = None
    typeNumber: int | None = None
    episode: int | None = None
    part: int | None = None
    partLabel: str | None = Field(default=None, max_length=200)
    album: str | None = Field(default=None, max_length=200)
    linkYoutubeMusic: str | None = Field(default=None, max_length=500)
    linkSpotify: str | None = Field(default=None, max_length=500)
    audioFileId: str | None = None
    animeId: str | None = None
    mood: str | None = Field(default=None, max_length=20)
    moodLocked: bool | None = None


class TrackBindFileRequest(BaseModel):
    fileId: str = Field(min_length=1, max_length=64)


class TrackYtmVersionRequest(BaseModel):
    videoId: str | None = Field(default=None, max_length=64)
    url: str | None = Field(default=None, max_length=500)
    clipVideoId: str | None = Field(default=None, max_length=64)
    clipUrl: str | None = Field(default=None, max_length=500)
    clearClip: bool = False
    title: str | None = Field(default=None, max_length=255)
    artist: str | None = Field(default=None, max_length=400)


class ArtistCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    alias: str | None = Field(default=None, max_length=200)
    photo: str | None = Field(default=None, max_length=1000)


class ArtistUpdateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    alias: str | None = Field(default=None, max_length=200)


class ArtistYtmSourceRequest(BaseModel):
    channelId: str | None = Field(default=None, max_length=64)
    url: str | None = Field(default=None, max_length=500)
    includeHikka: bool = True
    overwriteManualMedia: bool = False
    photo: str | None = Field(default=None, max_length=1000)


class ArtistLinkTrackRequest(BaseModel):
    trackId: str = Field(min_length=1, max_length=64)


class ReleaseTrackInput(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    trackNumber: int | None = Field(default=None, ge=1, le=500)
    duration: float | None = Field(default=None, ge=1.0, le=7200.0)
    linkYoutubeMusic: str | None = Field(default=None, max_length=500)
    linkSpotify: str | None = Field(default=None, max_length=500)
    ytmVideoId: str | None = Field(default=None, max_length=64)
    audioFileId: str | None = Field(default=None, max_length=64)
    extraArtists: list[str] | str | None = None


class ArtistReleaseCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    releaseType: str = Field(default="single", max_length=20)
    year: int | None = Field(default=None, ge=1950, le=2035)
    cover: str | None = Field(default=None, max_length=1000)
    ytmBrowseId: str | None = Field(default=None, max_length=64)
    tracks: list[ReleaseTrackInput] = Field(default_factory=list)


class ArtistReleaseUpdateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    releaseType: str = Field(default="single", max_length=20)
    year: int | None = Field(default=None, ge=1950, le=2035)
    cover: str | None = Field(default=None, max_length=1000)


class FileRenameRequest(BaseModel):
    newName: str = Field(min_length=1, max_length=200)


class ImportMalListRequest(BaseModel):
    malIds: list[int] = Field(min_length=1, max_length=60)
    importThemes: bool = True


class ImportBatchRequest(BaseModel):
    entries: list[dict[str, Any]] = Field(min_length=1, max_length=60)
    enrichHikka: bool = True


class OstAlbumTrackItem(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    artists: list[str] = Field(default_factory=list, max_length=10)
    videoId: str | None = Field(default=None, max_length=32)
    duration: float | None = Field(default=None, ge=1, le=3600)
    album: str | None = Field(default=None, max_length=200)


class ImportOstTracksRequest(BaseModel):
    album: str | None = Field(default=None, max_length=200)
    tracks: list[OstAlbumTrackItem] = Field(min_length=1, max_length=80)


class CooldownSettingsRequest(BaseModel):
    cooldownSeconds: int | None = Field(default=None, ge=0, le=86400)
    animeCooldownSeconds: int | None = Field(default=None, ge=0, le=86400)


class NightModeSettingsRequest(BaseModel):
    enabled: bool | None = None
    startHour: int | None = Field(default=None, ge=0, le=23)
    endHour: int | None = Field(default=None, ge=0, le=23)
    transitionMinutes: int | None = Field(default=None, ge=0, le=180)
    policy: str | None = Field(default=None, max_length=32)
    timezone: str | None = Field(default=None, max_length=64)


class SmartMixSettingsRequest(BaseModel):
    mode: str | None = Field(default=None, max_length=24)
    exploration: float | None = Field(default=None, ge=0.0, le=0.6)
    showReason: bool | None = None


class VoteSkipSettingsRequest(BaseModel):
    enabled: bool | None = None
    ratio: float | None = Field(default=None, ge=0.5, le=1.0)
    minAgeSec: int | None = Field(default=None, ge=0, le=60)
    cooldownSec: int | None = Field(default=None, ge=0, le=600)
    allowSolo: bool | None = None
    soloCooldownSec: int | None = Field(default=None, ge=0, le=1800)
    soloMaxPerHour: int | None = Field(default=None, ge=1, le=20)


class MoodAnalyzeBatchRequest(BaseModel):
    force: bool = False
    limit: int = Field(default=500, ge=1, le=2000)


class TrackCooldownRequest(BaseModel):
    remainingSeconds: int = Field(ge=0, le=86400)


class IgnoreAnimeRequest(BaseModel):
    malId: int | None = None
    hikkaSlug: str | None = Field(default=None, max_length=255)
    animethemesId: int | None = None
    title: str = Field(min_length=1, max_length=255)
    titleUa: str | None = Field(default=None, max_length=255)
    poster: str | None = Field(default=None, max_length=1000)
    year: int | None = None
    season: str | None = Field(default=None, max_length=20)
    themesCount: int = Field(default=0, ge=0)
    reason: str | None = Field(default=None, max_length=200)


class IgnoreAnimeBatchRequest(BaseModel):
    entries: list[IgnoreAnimeRequest] = Field(min_length=1, max_length=60)


class IgnoreTrackRequest(BaseModel):
    trackId: str | None = Field(default=None, max_length=64)
    animeId: str | None = Field(default=None, max_length=64)
    malId: int | None = None
    hikkaSlug: str | None = Field(default=None, max_length=255)
    animethemesId: int | None = None
    animeTitle: str | None = Field(default=None, max_length=255)
    animeTitleUa: str | None = Field(default=None, max_length=255)
    animePoster: str | None = Field(default=None, max_length=1000)
    slug: str | None = Field(default=None, max_length=100)
    type: str | None = Field(default=None, max_length=10)
    typeNumber: int | None = None
    title: str | None = Field(default=None, max_length=255)
    artists: list[str] | str | None = None
    reason: str | None = Field(default=None, max_length=200)


class PlaylistTracksAddRequest(BaseModel):
    trackId: str | None = Field(default=None, max_length=64)
    trackIds: list[str] | None = Field(default=None, max_length=200)


class PlaylistTracksReorderRequest(BaseModel):
    trackIds: list[str] = Field(min_length=0, max_length=200)


class PlaylistShareChatRequest(BaseModel):
    comment: str | None = Field(default=None, max_length=160)
    nick: str | None = Field(default=None, max_length=30)


class ActivePlaylistRequest(BaseModel):
    playlistId: str | None = Field(default=None, max_length=64)
    mode: str = Field(default="shuffle", max_length=20)


class TrackBanRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=200)


class BetaBlossomRequest(BaseModel):
    enabled: bool


class HolidayTimerStyleRequest(BaseModel):
    enabled: bool | None = None
    style: Literal["bridge", "classic", "divergence"] | None = None
    preset: Literal["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween", "custom"] | None = None
    targetAt: int | None = Field(default=None, ge=946_684_800_000, le=4_102_444_800_000)
    targetLabel: str | None = Field(default=None, max_length=32)
    celebrationText: str | None = Field(default=None, max_length=48)
    autoSchedule: bool | None = None
    autoLeadDays: int | None = Field(default=None, ge=1, le=30)
    autoPresets: list[Literal["new_year", "christmas", "st_nicholas", "spring_sakura", "halloween"]] | None = None


class HikkaWatchlistSettingsRequest(BaseModel):
    mode: str = Field(min_length=1, max_length=16)


class HikkaWatchlistUpdateRequest(BaseModel):
    status: str = Field(default="planned", min_length=1, max_length=16)
    watchlistMode: str | None = Field(default=None, max_length=16)


class AchievementTierSchema(BaseModel):
    target: int = Field(ge=1, le=1_000_000)
    rewardPetals: int = Field(default=0, ge=0, le=1000)
    label: str = Field(default="", max_length=80)


class AchievementDefinitionUpsertRequest(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    category: str = Field(default="radio", max_length=32)
    icon: str = Field(default="", max_length=255)
    rarity: str = Field(default="common", max_length=20)
    isSecret: bool = False
    status: str = Field(default="draft", max_length=20)
    sortOrder: int = Field(default=100, ge=-9999, le=9999)
    triggerMode: str = Field(default="metric", max_length=20)
    metricKey: str | None = Field(default=None, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    tiers: list[AchievementTierSchema] = Field(min_length=1, max_length=5)


class AchievementManualGrantRequest(BaseModel):
    userId: str = Field(min_length=1, max_length=64)
    tier: int | None = Field(default=None, ge=1, le=5)


class WallPostCreateRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=300)


class LevelTitleItem(BaseModel):
    minLevel: int = Field(..., ge=1, le=200)
    title: str = Field(..., min_length=2, max_length=48)


class LevelsConfigRequest(BaseModel):
    maxLevel: int = Field(..., ge=1, le=200)
    titles: list[LevelTitleItem] = Field(..., min_length=1, max_length=50)


class NotificationPrefsUpdateRequest(BaseModel):
    localEnabled: bool | None = None
    telegramEnabled: bool | None = None
    channels: dict[str, dict[str, bool]] | None = None
