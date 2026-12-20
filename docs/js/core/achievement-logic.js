/** Pure, DOM-free logic for sakuradio. achievements (status, tiers, progress, sorting, summary). */

export const ACHIEVEMENT_RARITIES = Object.freeze(["common", "rare", "epic", "legendary"]);

export const RARITY_RANK = Object.freeze({
  common: 0,
  rare: 1,
  epic: 2,
  legendary: 3,
});

export const ACHIEVEMENT_STATUSES = Object.freeze(["unlocked", "in_progress", "locked", "secret"]);

export const ACHIEVEMENT_TIER_MATERIALS = Object.freeze([
  "none",
  "bronze",
  "silver",
  "gold",
  "ruby",
  "diamond",
]);

export function getTierMaterial(tier) {
  const n = Math.floor(Number(tier));
  if (!Number.isFinite(n) || n <= 0) return "none";
  if (n >= ACHIEVEMENT_TIER_MATERIALS.length) return "diamond";
  return ACHIEVEMENT_TIER_MATERIALS[n];
}

export function isImageIconUrl(iconValue) {
  const s = String(iconValue || "").trim();
  if (!s) return false;
  return (
    s.startsWith("/media/") ||
    s.startsWith("/assets/") ||
    s.startsWith("https://") ||
    s.startsWith("http://") ||
    s.startsWith("data:image/svg+xml")
  );
}

const STATUS_SORT_ORDER = Object.freeze({
  unlocked: 0,
  in_progress: 1,
  locked: 2,
  secret: 3,
});

const ROMAN_NUMERALS = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const DATE_FORMATTER_CACHE = new Map();

function getDateFormatter(locale) {
  let fmt = DATE_FORMATTER_CACHE.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    DATE_FORMATTER_CACHE.set(locale, fmt);
  }
  return fmt;
}

export function toRomanTier(tier) {
  const n = Math.floor(Number(tier));
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < ROMAN_NUMERALS.length) return ROMAN_NUMERALS[n];
  return String(n);
}

export function normalizeRarity(rarity) {
  const key = String(rarity || "").toLowerCase();
  return Object.prototype.hasOwnProperty.call(RARITY_RANK, key) ? key : "common";
}

function parseUnlockedTs(val) {
  if (val === null || val === undefined || val === "") return 0;
  if (typeof val === "number") return Number.isFinite(val) && val > 0 ? val : 0;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

export function resolveAchievementStatus(item) {
  if (!item || typeof item !== "object") return "locked";
  const unlockedTs = parseUnlockedTs(item.unlockedAt);
  if (unlockedTs > 0) return "unlocked";

  const explicit = typeof item.status === "string" ? item.status.toLowerCase() : "";
  if (ACHIEVEMENT_STATUSES.includes(explicit)) {
    return explicit;
  }

  const maxTier = Math.max(1, Math.floor(Number(item.maxTier) || 1));
  const rawTier = Math.max(0, Math.floor(Number(item.tier) || 0));
  const target = Number(item.target);
  const progress = Number(item.progress);

  if (maxTier > 1) {
    if (rawTier >= maxTier) return "unlocked";
    if (item.isSecret && rawTier === 0 && (!Number.isFinite(progress) || progress <= 0)) return "secret";
    if (rawTier > 0 || (Number.isFinite(progress) && progress > 0)) return "in_progress";
    return "locked";
  }

  if (Number.isFinite(target) && target > 0 && Number.isFinite(progress) && progress >= target) {
    return "unlocked";
  }
  if (item.isSecret) return "secret";
  if (Number.isFinite(progress) && progress > 0) return "in_progress";
  return "locked";
}

export function computeAchievementProgress(item, statusOverride = null) {
  const status = statusOverride || resolveAchievementStatus(item);
  const rawTarget = Number(item?.target);
  const target = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.floor(rawTarget) : 1;
  const rawProgress = Number(item?.progress);
  const safeProgress = Number.isFinite(rawProgress) && rawProgress > 0 ? Math.floor(rawProgress) : 0;

  if (status === "unlocked") {
    return {
      current: Math.max(safeProgress, target),
      target,
      pct: 100,
    };
  }
  if (status === "secret") {
    return { current: 0, target, pct: 0 };
  }

  const clamped = Math.min(safeProgress, target);
  const pct = target > 0 ? Math.min(100, Math.max(0, Math.round((clamped / target) * 100))) : 0;
  return {
    current: clamped,
    target,
    pct,
  };
}

export function resolveAchievementTierInfo(item, statusOverride = null) {
  const status = statusOverride || resolveAchievementStatus(item);
  const rawMax = Math.floor(Number(item?.maxTier) || 1);
  const maxTier = Number.isFinite(rawMax) && rawMax > 1 ? rawMax : 1;
  const isTiered = maxTier > 1;

  let rawTier = Math.floor(Number(item?.tier));
  if (!Number.isFinite(rawTier) || rawTier < 0) {
    rawTier = status === "unlocked" ? maxTier : 0;
  } else if (status === "unlocked" && !isTiered) {
    rawTier = 1;
  }
  const tier = Math.min(maxTier, Math.max(0, rawTier));
  const tierMaterial = isTiered ? getTierMaterial(tier) : status === "unlocked" ? "onetime" : "none";

  let cornerBadge;
  if (status === "secret") {
    cornerBadge = "?";
  } else if (isTiered) {
    cornerBadge = tier > 0 ? toRomanTier(tier) : "0";
  } else {
    cornerBadge = "★";
  }

  return {
    isTiered,
    tier,
    maxTier,
    tierMaterial,
    cornerBadge,
    isMaxTier: tier >= maxTier,
  };
}

export function formatOwnersPct(value) {
  if (value === null || value === undefined || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "";
  const clamped = Math.min(100, n);
  if (clamped > 0 && clamped < 0.1) return "<0.1%";
  const rounded = Math.round(clamped * 10) / 10;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${formatted}%`;
}

export function formatUnlockedDate(tsMs, locale = "uk-UA") {
  const ts = parseUnlockedTs(tsMs);
  if (!ts) return "";
  try {
    return getDateFormatter(locale).format(new Date(ts));
  } catch {
    const dt = new Date(ts);
    return `${String(dt.getDate()).padStart(2, "0")}.${String(dt.getMonth() + 1).padStart(2, "0")}.${dt.getFullYear()}`;
  }
}

export function normalizeAchievementItem(item) {
  const status = resolveAchievementStatus(item);
  const rarity = normalizeRarity(item?.rarity);
  const progressInfo = computeAchievementProgress(item, status);
  const tierInfo = resolveAchievementTierInfo(item, status);
  const unlockedTs = parseUnlockedTs(item?.unlockedAt);
  const rawPetals = Number(item?.rewardPetals);
  const rewardPetals = Number.isFinite(rawPetals) && rawPetals > 0 ? Math.floor(rawPetals) : 0;

  return {
    id: String(item?.id ?? ""),
    title: String(item?.title ?? ""),
    description: String(item?.description ?? ""),
    category: String(item?.category ?? ""),
    icon: String(item?.icon ?? ""),
    rarity,
    status,
    unlockedAt: unlockedTs || null,
    progress: progressInfo.current,
    target: progressInfo.target,
    pct: progressInfo.pct,
    tier: tierInfo.tier,
    maxTier: tierInfo.maxTier,
    tierMaterial: tierInfo.tierMaterial,
    isTiered: tierInfo.isTiered,
    cornerBadge: tierInfo.cornerBadge,
    isMaxTier: tierInfo.isMaxTier,
    isSecret: Boolean(item?.isSecret || status === "secret"),
    rewardPetals,
    ownersPct: item?.ownersPct ?? null,
    tiers: Array.isArray(item?.tiers) ? item.tiers : null,
  };
}

export function summarizeAchievements(items = []) {
  const list = Array.isArray(items) ? items : [];
  let unlocked = 0;
  let inProgress = 0;
  let locked = 0;
  let secret = 0;
  let earnedPetals = 0;
  let totalPetals = 0;

  for (const raw of list) {
    const item = normalizeAchievementItem(raw);
    totalPetals += item.rewardPetals;
    if (item.status === "unlocked") {
      unlocked += 1;
      earnedPetals += item.rewardPetals;
    } else if (item.status === "in_progress") {
      inProgress += 1;
    } else if (item.status === "secret") {
      secret += 1;
    } else {
      locked += 1;
    }
  }

  const total = list.length;
  const pct = total > 0 ? Math.round((unlocked / total) * 100) : 0;
  return {
    total,
    unlocked,
    inProgress,
    locked,
    secret,
    pct,
    earnedPetals,
    totalPetals,
  };
}

export function filterAndSortAchievements(items = [], { status = "all", category = "all" } = {}) {
  const list = Array.isArray(items) ? items : [];
  const normalized = list.map((raw, index) => ({
    item: normalizeAchievementItem(raw),
    index,
  }));

  const filtered = normalized.filter(({ item }) => {
    if (status && status !== "all") {
      if (status === "locked") {
        if (item.status !== "locked" && item.status !== "secret") return false;
      } else if (item.status !== status) {
        return false;
      }
    }
    if (category && category !== "all" && item.category !== category) {
      return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const ia = a.item;
    const ib = b.item;
    const orderDiff = (STATUS_SORT_ORDER[ia.status] ?? 9) - (STATUS_SORT_ORDER[ib.status] ?? 9);
    if (orderDiff !== 0) return orderDiff;

    if (ia.status === "unlocked") {
      const tsDiff = (ib.unlockedAt || 0) - (ia.unlockedAt || 0);
      if (tsDiff !== 0) return tsDiff;
    } else if (ia.status === "in_progress") {
      const pctDiff = ib.pct - ia.pct;
      if (pctDiff !== 0) return pctDiff;
      const tierDiff = ib.tier - ia.tier;
      if (tierDiff !== 0) return tierDiff;
    }

    const rarDiff = (RARITY_RANK[ib.rarity] ?? 0) - (RARITY_RANK[ia.rarity] ?? 0);
    if (rarDiff !== 0) return rarDiff;
    return a.index - b.index;
  });

  return filtered.map((entry) => entry.item);
}
