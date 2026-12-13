/** Pure playlist domain helpers (shared by UI views and unit tests). */

import { getTrackAvailability, normalizeQuery } from "./catalog-logic.js";

/**
 * Pick a random currently-orderable track from a playlist respecting radio cooldowns and queue.
 */
export function pickRandomAvailablePlaylistTrack(tracks, radioState, nowMs = Date.now(), rng = Math.random) {
  const list = Array.isArray(tracks) ? tracks : [];
  const available = list.filter((tr) => getTrackAvailability(tr, radioState, nowMs).canOrder);
  if (!available.length) {
    return { track: null, availableCount: 0, totalCount: list.length };
  }
  const idx = Math.min(available.length - 1, Math.floor(rng() * available.length));
  return {
    track: available[idx],
    availableCount: available.length,
    totalCount: list.length,
  };
}

/**
 * Format total playlist duration in human-readable Ukrainian (e.g. "1 год 24 хв", "18 хв").
 */
export function formatTotalDuration(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (sec === 0) return "0 хв";
  const totalMin = Math.round(sec / 60);
  if (totalMin < 1) return "< 1 хв";
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours <= 0) return `${mins} хв`;
  if (mins === 0) return `${hours} год`;
  return `${hours} год ${mins} хв`;
}

/**
 * Return array of editable playlist IDs that contain `trackId`.
 */
export function getPlaylistIdsForTrack(myPlaylists, trackId) {
  if (!trackId || !Array.isArray(myPlaylists)) return [];
  const out = [];
  for (const pl of myPlaylists) {
    if (Array.isArray(pl?.trackIds) && pl.trackIds.includes(trackId)) {
      out.push(pl.id);
    }
  }
  return out;
}

/**
 * Pure array item move helper for track reordering.
 */
export function moveArrayItem(list, fromIndex, toIndex) {
  const arr = Array.isArray(list) ? [...list] : [];
  if (fromIndex < 0 || fromIndex >= arr.length) return arr;
  if (toIndex < 0 || toIndex >= arr.length || fromIndex === toIndex) return arr;
  const [item] = arr.splice(fromIndex, 1);
  arr.splice(toIndex, 0, item);
  return arr;
}

/**
 * Decide how to render a playlist cover: custom image, 2x2 collage, single poster, or placeholder.
 */
export function buildPlaylistCoverSpec(playlist) {
  if (playlist?.cover) {
    return { kind: "image", src: playlist.cover };
  }
  const posters = Array.isArray(playlist?.previewPosters)
    ? playlist.previewPosters.filter(Boolean).slice(0, 4)
    : [];
  if (posters.length >= 2) {
    return { kind: "collage", posters };
  }
  if (posters.length === 1) {
    return { kind: "image", src: posters[0] };
  }
  return { kind: "placeholder" };
}

/**
 * Filter tracks inside a playlist detail view by title, artist, or anime title.
 */
export function filterPlaylistTracks(tracks, query) {
  const list = Array.isArray(tracks) ? tracks : [];
  const needle = normalizeQuery(query);
  if (!needle) return list;
  return list.filter(
    (tr) =>
      normalizeQuery(tr.title).includes(needle) ||
      normalizeQuery(tr.artistDisplay).includes(needle) ||
      normalizeQuery(tr.animeTitle).includes(needle) ||
      normalizeQuery(tr.animeOriginalTitle).includes(needle) ||
      normalizeQuery(tr.animeTitleJa).includes(needle),
  );
}
