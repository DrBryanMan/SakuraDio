/**
 * Pure DOM-free logic helpers for Participant Profile, Annual Heatmap,
 * Blossom Banner Presets, Social Links, Favorites Filtering, and Levels.
 * Unit-tested directly in Node.js (`node --test`).
 */

import { getTrackAvailability, normalizeQuery } from "./catalog-logic.js";

export const PROFILE_BANNER_PRESETS = Object.freeze([
  {
    id: "sakura-tree",
    label: "Сакура (вектор)",
    kind: "vector",
    minTierRank: 1,
    tierName: "Sakura",
    tierId: "sakura",
  },
  {
    id: "sumie-ink",
    label: "Японія · Туш Сумі-е",
    kind: "vector",
    minTierRank: 1,
    tierName: "Sakura",
    tierId: "sakura",
  },
  {
    id: "sakura-detailed",
    label: "Сакура (детальний арт)",
    kind: "image",
    asset: "assets/banners/sakura-detailed.jpg",
    objectPosition: "center 42%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "christmas-cozy",
    label: "Різдвяна ніч",
    kind: "image",
    asset: "assets/banners/christmas-cozy.jpg",
    objectPosition: "center 48%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "tokyo-lofi",
    label: "Нічний Токіо (Lo-fi)",
    kind: "image",
    asset: "assets/banners/tokyo-lofi.jpg",
    objectPosition: "center 46%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "fresco-frieren",
    label: "Фреска: Frieren",
    kind: "image",
    asset: "assets/banners/fresco-frieren.jpg",
    objectPosition: "center 35%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "stained-glass-frieren",
    label: "Вітраж: Frieren",
    kind: "image",
    asset: "assets/banners/stained-glass-frieren.jpg",
    objectPosition: "center 42%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-frieren",
    label: "Аракі × Frieren",
    kind: "image",
    asset: "assets/banners/araki-frieren.jpg",
    objectPosition: "center 26%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-morioh",
    label: "Аракі: Моріо",
    kind: "image",
    asset: "assets/banners/araki-morioh.jpg",
    objectPosition: "center 45%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-venice",
    label: "Аракі: Венеція",
    kind: "image",
    asset: "assets/banners/araki-venice.jpg",
    objectPosition: "center 45%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
]);

const BANNER_PRESET_MAP = new Map(PROFILE_BANNER_PRESETS.map((p) => [p.id, p]));

const UK_MONTHS_GEN = [
  "січня", "лютого", "березня", "квітня", "травня", "червня",
  "липня", "серпня", "вересня", "жовтня", "листопада", "грудня",
];
const UK_MONTHS_NOM = [
  "січень", "лютий", "березень", "квітень", "травень", "червень",
  "липень", "серпень", "вересень", "жовтень", "листопад", "грудень",
];
const UK_MONTHS_SHORT = [
  "Січ", "Лют", "Бер", "Кві", "Тра", "Чер",
  "Лип", "Сер", "Вер", "Жов", "Лис", "Гру",
];

export function getBannerPresetById(id) {
  if (!id) return null;
  return BANNER_PRESET_MAP.get(String(id).trim().toLowerCase()) || null;
}

export function resolveBannerPresetAssetUrl(preset, basePath = "") {
  if (!preset || preset.kind !== "image" || !preset.asset) return "";
  const cleanBase = String(basePath || "").replace(/\/+$/, "");
  const cleanAsset = String(preset.asset).replace(/^\/+/, "");
  return cleanBase ? `${cleanBase}/${cleanAsset}` : `/${cleanAsset}`;
}

export function getBlossomRankFromUser(user) {
  if (!user) return 0;
  if (user.isAdmin || user.role === "admin") return 3;
  if (Number.isInteger(user.blossomRank) && user.blossomRank > 0) return user.blossomRank;
  const tier = String(user.premiumTier || "").toLowerCase();
  if (tier === "lotus") return 3;
  if (tier === "peony") return 2;
  if (tier === "sakura") return 1;
  return 0;
}

export function resolveEffectiveProfileHue(user) {
  if (!user) return null;
  if (getBlossomRankFromUser(user) < 1) return null;
  const raw = user.profileAccentHue;
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > 359) return null;
  return rounded;
}

export function formatLastSeenVerb(gender) {
  const g = String(gender || "").toLowerCase();
  if (g === "male") return "був";
  if (g === "female") return "була";
  return "був(ла)";
}

export function formatMemberSince(createdAtMs) {
  const ms = Number(createdAtMs);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const m = UK_MONTHS_NOM[d.getMonth()] || "";
  return `${m} ${d.getFullYear()}`;
}

export function formatListenDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (sec < 60) return "";
  const totalMin = Math.floor(sec / 60);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours} год ${mins} хв` : `${hours} год`;
  }
  return `${mins} хв`;
}

export function formatFavoritesDuration(tracks) {
  const totalSec = (tracks || []).reduce((acc, tr) => acc + Math.max(0, Number(tr?.duration) || 0), 0);
  return formatListenDuration(totalSec);
}

export function formatHistoryDayLabel(timestampMs, nowMs = Date.now()) {
  const ms = Number(timestampMs);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const now = new Date(nowMs);
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const dayStr = `${d.getDate()} ${UK_MONTHS_GEN[d.getMonth()] || ""}`;
  if (sameDay(d, now)) return `Сьогодні · ${dayStr}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return `Вчора · ${dayStr}`;
  return d.getFullYear() === now.getFullYear() ? dayStr : `${dayStr} ${d.getFullYear()}`;
}

export function buildProfileSocialButtons(user) {
  if (!user) return [];
  const out = [];
  if (user.hasHikka && user.hikkaUsername) {
    out.push({
      id: "hikka",
      label: "Hikka",
      title: `Профіль на Hikka (@${user.hikkaUsername})`,
      action: "link",
      href: `https://hikka.io/u/${encodeURIComponent(user.hikkaUsername)}`,
    });
  }

  const links = user.socialLinks && typeof user.socialLinks === "object" ? user.socialLinks : {};

  if (links.telegram) {
    const raw = String(links.telegram).trim();
    const href = /^https?:\/\//i.test(raw)
      ? raw
      : `https://t.me/${encodeURIComponent(raw.replace(/^@+/, ""))}`;
    out.push({
      id: "telegram",
      label: "Telegram",
      title: raw,
      action: "link",
      href,
    });
  }

  if (links.discord) {
    const raw = String(links.discord).trim();
    const isUrl = /^https?:\/\//i.test(raw);
    out.push({
      id: "discord",
      label: "Discord",
      title: isUrl ? "Відкрити Discord" : `Скопіювати Discord: ${raw}`,
      action: isUrl ? "link" : "copy",
      href: isUrl ? raw : null,
      copyValue: isUrl ? null : raw,
    });
  }

  if (links.anilist) {
    const raw = String(links.anilist).trim();
    const href = /^https?:\/\//i.test(raw)
      ? raw
      : `https://anilist.co/user/${encodeURIComponent(raw.replace(/^@+/, ""))}`;
    out.push({
      id: "anilist",
      label: "AniList",
      title: raw,
      action: "link",
      href,
    });
  }

  if (links.mal) {
    const raw = String(links.mal).trim();
    const href = /^https?:\/\//i.test(raw)
      ? raw
      : `https://myanimelist.net/profile/${encodeURIComponent(raw.replace(/^@+/, ""))}`;
    out.push({
      id: "mal",
      label: "MAL",
      title: raw,
      action: "link",
      href,
    });
  }

  return out;
}

/**
 * Group a 365-day array (`[{ date: "YYYY-MM-DD", orders, listens, total, level }]`)
 * into clean monthly blocks (`[{ key, label, days }]`) for the annual activity heatmap.
 */
export function groupHeatmapByMonths(days = []) {
  const months = [];
  const byKey = new Map();
  for (const item of days || []) {
    if (!item?.date || typeof item.date !== "string") continue;
    const parts = item.date.split("-");
    if (parts.length < 2) continue;
    const year = parts[0];
    const mIdx = Number(parts[1]) - 1;
    if (!Number.isInteger(mIdx) || mIdx < 0 || mIdx > 11) continue;
    const key = `${year}-${parts[1]}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        key,
        label: UK_MONTHS_SHORT[mIdx] || parts[1],
        days: [],
      };
      byKey.set(key, bucket);
      months.push(bucket);
    }
    bucket.days.push(item);
  }
  return months;
}

export function searchPinnedTrackCandidates(tracks, query = "", limit = 8) {
  const needle = normalizeQuery(query);
  const out = [];
  for (const tr of tracks || []) {
    if (!tr || tr.isBanned) continue;
    if (needle) {
      const match =
        normalizeQuery(tr.title).includes(needle) ||
        normalizeQuery(tr.artistDisplay).includes(needle) ||
        normalizeQuery(tr.animeTitle).includes(needle) ||
        normalizeQuery(tr.animeOriginalTitle).includes(needle);
      if (!match) continue;
    }
    out.push(tr);
    if (out.length >= limit) break;
  }
  return out;
}

export function filterFavoritesEnhanced(
  tracks,
  { query = "", type = "ALL", mood = "ALL", onlyShared = false, myFavoriteIds = null } = {},
) {
  const needle = normalizeQuery(query);
  const mySet = myFavoriteIds instanceof Set ? myFavoriteIds : new Set(myFavoriteIds || []);
  return (tracks || []).filter((tr) => {
    if (!tr) return false;
    if (type && type !== "ALL") {
      const category = tr.releaseId && !tr.animeId ? "RELEASE" : String(tr.type || "").toUpperCase();
      if (category !== type) return false;
    }
    if (mood && mood !== "ALL" && String(tr.mood || "").toLowerCase() !== mood) return false;
    if (onlyShared && !mySet.has(tr.id)) return false;
    if (!needle) return true;
    return (
      normalizeQuery(tr.title).includes(needle) ||
      normalizeQuery(tr.artistDisplay).includes(needle) ||
      normalizeQuery(tr.animeTitle).includes(needle) ||
      normalizeQuery(tr.animeOriginalTitle).includes(needle) ||
      normalizeQuery(tr.animeTitleJa).includes(needle)
    );
  });
}

export function pickRandomAvailableTrack(tracks, radioState, nowMs = Date.now(), rng = Math.random) {
  const candidates = (tracks || []).filter((tr) => {
    if (!tr || tr.isBanned) return false;
    const avail = getTrackAvailability(tr, radioState, nowMs);
    return Boolean(avail?.canOrder);
  });
  if (!candidates.length) return null;
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * candidates.length);
  return candidates[idx] || candidates[0];
}
