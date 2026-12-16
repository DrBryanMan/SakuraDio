/**
 * Pure filtering and sorting helpers for Users Leaderboard and Top Orders statistics.
 * Kept DOM-free so it can be unit-tested directly with Node.js (`node --test`).
 */

import { compareUk, normalizeQuery } from "./catalog-logic.js";

const PRESENCE_RANK = {
  listening: 0,
  online: 1,
  offline: 2,
};

export function filterAndSortUsers(
  users,
  { query = "", sortBy = "orders", onlyFollowing = false, followingIds = null } = {},
) {
  const needle = normalizeQuery(query);
  const followingSet = followingIds instanceof Set ? followingIds : new Set(followingIds || []);
  const filtered = (users || []).filter((u) => {
    if (!u) return false;
    if (onlyFollowing && !followingSet.has(u.id)) return false;
    if (!needle) return true;
    return (
      normalizeQuery(u.username).includes(needle) ||
      normalizeQuery(u.hikkaUsername).includes(needle)
    );
  });

  return filtered.sort((a, b) => {
    const ao = Number(a.ordersCount || 0);
    const bo = Number(b.ordersCount || 0);
    const al = Number(a.listensCount || 0);
    const bl = Number(b.listensCount || 0);
    const ap = Number(a.playedOrdersCount || 0);
    const bp = Number(b.playedOrdersCount || 0);

    if (sortBy === "listens") {
      return bl - al || bo - ao || bp - ap || compareUk(a.username, b.username);
    }
    if (sortBy === "online") {
      const ra = PRESENCE_RANK[a.presence] ?? 2;
      const rb = PRESENCE_RANK[b.presence] ?? 2;
      return ra - rb || bo - ao || bl - al || compareUk(a.username, b.username);
    }
    if (sortBy === "alpha") {
      return compareUk(a.username, b.username);
    }
    return bo - ao || bl - al || bp - ap || compareUk(a.username, b.username);
  });
}

export function filterTopStatsItems(items, query = "", { kind = "tracks" } = {}) {
  const needle = normalizeQuery(query);
  if (!needle) return [...(items || [])];
  return (items || []).filter((item) => {
    if (!item) return false;
    if (kind === "animes") {
      return normalizeQuery(item.animeTitle).includes(needle);
    }
    return (
      normalizeQuery(item.title).includes(needle) ||
      normalizeQuery(item.artist).includes(needle) ||
      normalizeQuery(item.animeTitle).includes(needle)
    );
  });
}
