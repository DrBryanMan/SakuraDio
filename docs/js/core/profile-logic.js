/**
 * Pure DOM-free logic helpers for Participant Profile, Annual Heatmap,
 * Blossom Banner Presets, Social Links, Favorites Filtering, and Levels.
 * Unit-tested directly in Node.js (`node --test`).
 */

import { getTrackAvailability, normalizeQuery } from "./catalog-logic.js";

export const PROFILE_BANNER_COLLECTIONS = Object.freeze([
  {
    id: "atmosphere",
    label: "Атмосфера",
    description: "Векторні сцени та затишні локації",
  },
  {
    id: "fine-art",
    label: "Арт-інтерпретації",
    description: "Фреска та вітраж",
  },
  {
    id: "araki-louvre",
    label: "Аракі · Лувр",
    description: "Світ аніме у високій моді Хірохіко Аракі",
    featured: true,
  },
]);

export const PROFILE_BANNER_PRESETS = Object.freeze([
  {
    id: "sakura-tree",
    label: "Сакура (вектор)",
    kind: "vector",
    collection: "atmosphere",
    minTierRank: 1,
    tierName: "Sakura",
    tierId: "sakura",
  },
  {
    id: "sumie-ink",
    label: "Японія · Туш Сумі-е",
    kind: "vector",
    collection: "atmosphere",
    minTierRank: 1,
    tierName: "Sakura",
    tierId: "sakura",
  },
  {
    id: "sakura-detailed",
    label: "Сакура (детальний арт)",
    kind: "image",
    collection: "atmosphere",
    asset: "assets/banners/sakura-detailed.webp",
    objectPosition: "center 42%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "christmas-cozy",
    label: "Різдвяна ніч",
    kind: "image",
    collection: "atmosphere",
    asset: "assets/banners/christmas-cozy.webp",
    objectPosition: "center 48%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "tokyo-lofi",
    label: "Нічний Токіо (Lo-fi)",
    kind: "image",
    collection: "atmosphere",
    asset: "assets/banners/tokyo-lofi.webp",
    objectPosition: "center 46%",
    minTierRank: 2,
    tierName: "Peony",
    tierId: "peony",
  },
  {
    id: "fresco-frieren",
    label: "Фреска: Frieren",
    kind: "image",
    collection: "fine-art",
    asset: "assets/banners/fresco-frieren.webp",
    objectPosition: "center 35%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "stained-glass-frieren",
    label: "Вітраж: Frieren",
    kind: "image",
    collection: "fine-art",
    asset: "assets/banners/stained-glass-frieren.webp",
    objectPosition: "center 42%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-frieren",
    label: "Frieren · Фрірен",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-frieren.webp",
    objectPosition: "center 26%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-naruto",
    label: "Naruto · Наруто",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-naruto.webp",
    objectPosition: "center 20%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-luffy",
    label: "One Piece · Луффі",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-luffy.webp",
    objectPosition: "center 22%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-ichigo",
    label: "Bleach · Ічіґо",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-ichigo.webp",
    objectPosition: "center 22%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-levi",
    label: "AoT · Леві",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-levi.webp",
    objectPosition: "center 14%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-gojo",
    label: "JJK · Ґоджьо",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-gojo.webp",
    objectPosition: "center 16%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-tanjiro",
    label: "KnY · Танджіро",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-tanjiro.webp",
    objectPosition: "center 18%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-asuka",
    label: "Eva · Аска",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-asuka.webp",
    objectPosition: "center 12%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-lucy",
    label: "Edgerunners · Люсі",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-lucy.webp",
    objectPosition: "center 12%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-morioh",
    label: "JoJo · Моріо",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-morioh.webp",
    objectPosition: "center 45%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
  {
    id: "araki-venice",
    label: "JoJo · Венеція",
    kind: "image",
    collection: "araki-louvre",
    asset: "assets/banners/araki-venice.webp",
    objectPosition: "center 45%",
    minTierRank: 3,
    tierName: "Lotus",
    tierId: "lotus",
  },
]);

const BANNER_PRESET_MAP = new Map(PROFILE_BANNER_PRESETS.map((p) => [p.id, p]));

export function groupBannerPresetsByCollection() {
  const byId = new Map();
  for (const preset of PROFILE_BANNER_PRESETS) {
    const key = preset.collection || "atmosphere";
    let list = byId.get(key);
    if (!list) {
      list = [];
      byId.set(key, list);
    }
    list.push(preset);
  }
  return PROFILE_BANNER_COLLECTIONS
    .map((col) => ({ ...col, presets: byId.get(col.id) || [] }))
    .filter((col) => col.presets.length > 0);
}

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

export const COVER_LAYOUT_OPTIONS = Object.freeze([
  { id: "classic", label: "Класичний" },
  { id: "tall", label: "Високий" },
  { id: "full", label: "Пів екрана" },
]);

export function normalizeCoverLayout(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return s === "classic" || s === "full" ? s : "tall";
}

export function resolveBannerPresetAssetUrl(preset, basePath = "") {
  if (!preset || preset.kind !== "image" || !preset.asset) return "";
  const cleanBase = String(basePath || "").replace(/\/+$/, "");
  const cleanAsset = String(preset.asset).replace(/^\/+/, "");
  return cleanBase ? `${cleanBase}/${cleanAsset}` : `/${cleanAsset}`;
}

const POSITION_KEYWORD_MAP = {
  left: 0,
  top: 0,
  center: 50,
  right: 100,
  bottom: 100,
};

function clampBannerCoord(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function formatBannerPosition(x, y) {
  return `${clampBannerCoord(x)}% ${clampBannerCoord(y)}%`;
}

export function parseBannerPosition(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  if (!s || s === "auto" || s === "default") return null;
  const parts = s.split(/\s+/);
  if (parts.length === 0 || parts.length > 2) return null;
  const parseToken = (tok) => {
    if (tok in POSITION_KEYWORD_MAP) return POSITION_KEYWORD_MAP[tok];
    const m = /^(\d{1,3}(?:\.\d+)?)%?$/.exec(tok);
    if (!m) return null;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 0 || val > 100) return null;
    return Math.round(val);
  };
  const x = parseToken(parts[0]);
  const y = parts.length === 2 ? parseToken(parts[1]) : 50;
  if (x === null || y === null) return null;
  return { x, y };
}

export function resolveBannerObjectPosition({ cover = null, coverPreset = null, coverPosition = null } = {}) {
  const custom = parseBannerPosition(coverPosition);
  if (custom) return formatBannerPosition(custom.x, custom.y);
  if (!String(cover || "").trim() && coverPreset) {
    const preset = getBannerPresetById(coverPreset);
    const presetPos = parseBannerPosition(preset?.objectPosition);
    if (presetPos) return formatBannerPosition(presetPos.x, presetPos.y);
  }
  return "50% 50%";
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

export const MAX_SHOWCASE_SLOTS = 3;
const UK_COLLATOR = new Intl.Collator("uk");

export function formatShowcaseTracksCount(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} трек`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} треки`;
  return `${n} треків`;
}

export function buildShowcaseAnimeChoices(favorites = []) {
  const byAnime = new Map();
  for (const tr of favorites || []) {
    if (!tr?.animeId || tr.isBanned) continue;
    const animeId = String(tr.animeId).trim();
    if (!animeId) continue;
    let entry = byAnime.get(animeId);
    if (!entry) {
      entry = {
        animeId,
        animeTitle: tr.animeTitle || tr.animeOriginalTitle || "Без назви",
        animeOriginalTitle: tr.animeOriginalTitle || "",
        animeTitleJa: tr.animeTitleJa || "",
        animePoster: tr.animePoster || null,
        tracksCount: 0,
        trackTitles: [],
        _trackTitleSet: new Set(),
      };
      byAnime.set(animeId, entry);
    } else if (!entry.animePoster && tr.animePoster) {
      entry.animePoster = tr.animePoster;
    }
    entry.tracksCount += 1;
    const trackTitle = String(tr.title || "").trim();
    if (trackTitle && !entry._trackTitleSet.has(trackTitle)) {
      entry._trackTitleSet.add(trackTitle);
      entry.trackTitles.push(trackTitle);
    }
  }
  const out = [];
  for (const entry of byAnime.values()) {
    const searchText = normalizeQuery(
      [entry.animeTitle, entry.animeOriginalTitle, entry.animeTitleJa, ...entry.trackTitles]
        .filter(Boolean)
        .join(" "),
    );
    out.push({
      animeId: entry.animeId,
      animeTitle: entry.animeTitle,
      animeOriginalTitle: entry.animeOriginalTitle,
      animeTitleJa: entry.animeTitleJa,
      animePoster: entry.animePoster,
      tracksCount: entry.tracksCount,
      trackTitles: entry.trackTitles,
      searchText,
    });
  }
  return out;
}

export function normalizeShowcaseSelection(rawIds, choices = null, maxSlots = MAX_SHOWCASE_SLOTS) {
  if (!Array.isArray(rawIds)) return [];
  const validIds = Array.isArray(choices) ? new Set(choices.map((c) => String(c.animeId))) : null;
  const seen = new Set();
  const out = [];
  for (const raw of rawIds) {
    const id = String(raw || "").trim();
    if (!id || seen.has(id)) continue;
    if (validIds && !validIds.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= maxSlots) break;
  }
  return out;
}

export function toggleShowcaseAnime(selectedIds = [], animeId, maxSlots = MAX_SHOWCASE_SLOTS) {
  const id = String(animeId || "").trim();
  const list = Array.isArray(selectedIds) ? [...selectedIds] : [];
  if (!id) return { nextIds: list, changed: false, action: "noop" };
  const idx = list.indexOf(id);
  if (idx !== -1) {
    list.splice(idx, 1);
    return { nextIds: list, changed: true, action: "removed" };
  }
  if (list.length >= maxSlots) {
    return { nextIds: list, changed: false, action: "limit" };
  }
  list.push(id);
  return { nextIds: list, changed: true, action: "added" };
}

export function moveShowcaseSlot(selectedIds = [], fromIndex, toIndex) {
  const list = Array.isArray(selectedIds) ? [...selectedIds] : [];
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  const [item] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, item);
  return list;
}

export function filterAndSortShowcaseChoices(
  choices = [],
  { query = "", sort = "tracks", selectedIds = [] } = {},
) {
  const needle = normalizeQuery(query);
  const filtered = [];
  for (const item of choices || []) {
    if (!item) continue;
    if (needle) {
      const hay =
        typeof item.searchText === "string"
          ? item.searchText
          : normalizeQuery(
              [item.animeTitle, item.animeOriginalTitle, item.animeTitleJa, ...(item.trackTitles || [])]
                .filter(Boolean)
                .join(" "),
            );
      if (!hay.includes(needle)) continue;
    }
    filtered.push(item);
  }
  const selectedRank = new Map();
  if (sort === "selected") {
    (selectedIds || []).forEach((id, idx) => selectedRank.set(String(id), idx));
  }
  filtered.sort((a, b) => {
    if (sort === "title") {
      return UK_COLLATOR.compare(a.animeTitle, b.animeTitle);
    }
    if (sort === "selected") {
      const ra = selectedRank.has(a.animeId) ? selectedRank.get(a.animeId) : 9999;
      const rb = selectedRank.has(b.animeId) ? selectedRank.get(b.animeId) : 9999;
      if (ra !== rb) return ra - rb;
    }
    return b.tracksCount - a.tracksCount || UK_COLLATOR.compare(a.animeTitle, b.animeTitle);
  });
  return filtered;
}

const PETAL_TIER_LABELS = Object.freeze({
  sakura: "Blossom Sakura",
  peony: "Blossom Peony",
  lotus: "Blossom Lotus",
});

export function formatPetalTransaction(tx = {}) {
  const kind = String(tx?.kind || "").trim().toLowerCase();
  const delta = Math.trunc(Number(tx?.delta) || 0);
  const note = String(tx?.note || "").trim();
  const tierKey = String(tx?.premiumTier || "").trim().toLowerCase();
  const tierName = PETAL_TIER_LABELS[tierKey] || (tierKey ? `Blossom ${tierKey}` : "Blossom");
  const days = Math.trunc(Number(tx?.premiumDays) || 0);
  const deltaLabel = delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : "0";

  switch (kind) {
    case "hikka_bonus":
      return {
        title: "Вхід через Hikka",
        detail:
          !note || note === "Hikka bonus" || note === "Бонус за вхід через Hikka"
            ? "Стартове нарахування за підключення Hikka"
            : note,
        iconKey: "hikka",
        tone: "earn",
        deltaLabel,
      };
    case "referral_newcomer": {
      const m = /^Referral by\s+(.+)$/i.exec(note);
      return {
        title: "Реферальний бонус",
        detail: m ? `За запрошенням від @${m[1].trim()}` : note || "За реєстрацію за запрошенням",
        iconKey: "referral",
        tone: "earn",
        deltaLabel,
      };
    }
    case "referral_referrer": {
      const m = /^Referral:\s*(.+)$/i.exec(note);
      return {
        title: "Запрошений друг",
        detail: m
          ? `Друг @${m[1].trim()} замовив перший трек в етері`
          : note || "Бонус за запрошеного друга",
        iconKey: "referral",
        tone: "earn",
        deltaLabel,
      };
    }
    case "blossom_spend":
      return {
        title: "Підсилення голосу (+99)",
        detail: note ? `Трек «${note}»` : "Голос із пелюсткою в черзі",
        iconKey: "sakura",
        tone: "spend",
        deltaLabel,
      };
    case "blossom_refund":
      return {
        title: "Повернення пелюстки",
        detail: note || "Повернення за скасовану або недоступну заявку",
        iconKey: "refund",
        tone: "refund",
        deltaLabel,
      };
    case "premium_exchange":
      return {
        title: "Обмін на Blossom",
        detail: days > 0 ? `${tierName} · ${days} дн.` : note || tierName,
        iconKey: "star",
        tone: "spend",
        deltaLabel,
      };
    case "promo":
      return {
        title: "Промокод",
        detail: note ? `Код ${note}` : "Активація промокоду",
        iconKey: "gift",
        tone: delta >= 0 ? "earn" : "spend",
        deltaLabel,
      };
    case "track_correction":
      return {
        title: "Схвалене виправлення треку",
        detail: note || "Внесок у покращення каталогу",
        iconKey: "check",
        tone: "earn",
        deltaLabel,
      };
    case "achievement_reward":
      return {
        title: "Нагорода за досягнення",
        detail: note || "Розблоковано досягнення",
        iconKey: "trophy",
        tone: "earn",
        deltaLabel,
      };
    case "admin_blossom":
      return {
        title: delta >= 0 ? "Нарахування від адміністратора" : "Списання адміністратором",
        detail: note || (delta >= 0 ? "Ручне поповнення балансу" : "Ручне коригування балансу"),
        iconKey: "shield",
        tone: delta >= 0 ? "earn" : "spend",
        deltaLabel,
      };
    default:
      return {
        title: delta >= 0 ? "Нарахування пелюсток" : "Списання пелюсток",
        detail: note,
        iconKey: "sakura",
        tone: delta >= 0 ? "earn" : "spend",
        deltaLabel,
      };
  }
}

export function formatPetalTransactionDate(timestampMs) {
  const ms = Number(timestampMs);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Date(ms).toLocaleString("uk-UA", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}
