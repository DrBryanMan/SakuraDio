/**
 * Pure stream registry & personal stream queue/navigation logic.
 * Extensible channel registry: "live" (main OST broadcast), future "covers" broadcast, and "personal" (Tier 3 Lotus).
 */

export const STREAM_CHANNELS = Object.freeze([
  {
    id: "live",
    kind: "broadcast",
    label: "Етер",
    shortLabel: "Етер",
    description: "Загальний живий етер sakuradio. (OST)",
    icon: "radio",
    minTierRank: 0,
    comingSoon: false,
  },
  {
    id: "covers",
    kind: "broadcast",
    label: "Кавери",
    shortLabel: "Кавери",
    description: "Окремий потік з кавер-версіями (незабаром)",
    icon: "mic",
    minTierRank: 0,
    comingSoon: true,
  },
  {
    id: "personal",
    kind: "personal",
    label: "Особистий",
    shortLabel: "Особистий",
    description: "Вільний потік без черг — слухайте будь-які OST і плейлисти (Blossom Lotus)",
    icon: "headphones",
    tierId: "lotus",
    minTierRank: 3,
    comingSoon: false,
  },
]);

export const REPEAT_MODES = Object.freeze(["all", "one", "off"]);

export function getStreamChannel(streamId) {
  return STREAM_CHANNELS.find((ch) => ch.id === streamId) || STREAM_CHANNELS[0];
}

export function isTrackPlayableForPersonal(track) {
  if (!track || typeof track !== "object") return false;
  if (track.isBanned) return false;
  if (track.playable === false) return false;
  return Boolean(track.id && (track.audioUrl || track.playable === true));
}

export function normalizePersonalTrack(track) {
  if (!isTrackPlayableForPersonal(track)) return null;
  const audioUrl = track.audioUrl || `/audio/track/${encodeURIComponent(track.id)}`;
  return {
    ...track,
    audioUrl,
    playable: true,
  };
}

export function filterPlayablePersonalTracks(tracks) {
  if (!Array.isArray(tracks)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tracks) {
    const norm = normalizePersonalTrack(raw);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

export function shuffleList(items, rng = Math.random) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Build a personal playback queue from a playlist.
 * If startTrackId is provided, that track is placed at index 0 (when shuffled) or selected as start index.
 */
export function buildPersonalQueueFromPlaylist(
  playlist,
  { startTrackId = null, shuffle = false, rng = Math.random } = {},
) {
  const playable = filterPlayablePersonalTracks(playlist?.tracks || []);
  if (!playable.length) {
    return { tracks: [], currentIndex: -1 };
  }
  if (shuffle) {
    if (startTrackId) {
      const target = playable.find((tr) => tr.id === startTrackId);
      if (target) {
        const rest = shuffleList(playable.filter((tr) => tr.id !== startTrackId), rng);
        return { tracks: [target, ...rest], currentIndex: 0 };
      }
    }
    return { tracks: shuffleList(playable, rng), currentIndex: 0 };
  }
  const idx = startTrackId ? playable.findIndex((tr) => tr.id === startTrackId) : 0;
  return { tracks: playable, currentIndex: idx >= 0 ? idx : 0 };
}

/**
 * Build a personal playback queue starting at a single track, optionally keeping surrounding context tracks.
 */
export function buildPersonalQueueFromTrack(track, contextTracks = null) {
  const primary = normalizePersonalTrack(track);
  if (!primary) return { tracks: [], currentIndex: -1 };
  if (Array.isArray(contextTracks) && contextTracks.length > 0) {
    const playable = filterPlayablePersonalTracks(contextTracks);
    const idx = playable.findIndex((tr) => tr.id === primary.id);
    if (idx >= 0) {
      return { tracks: playable, currentIndex: idx };
    }
    return { tracks: [primary, ...playable], currentIndex: 0 };
  }
  return { tracks: [primary], currentIndex: 0 };
}

/**
 * Promote a single track to index 0 of the personal queue while preserving the rest of the queue.
 * If the track is already present in the queue, it is moved to index 0 without duplicating it.
 */
export function promoteTrackToFrontOfPersonalQueue(tracks, track) {
  const primary = normalizePersonalTrack(track);
  if (!primary) return { tracks: Array.isArray(tracks) ? tracks : [], currentIndex: -1 };
  const existing = filterPlayablePersonalTracks(tracks);
  const rest = existing.filter((tr) => tr.id !== primary.id);
  return {
    tracks: [primary, ...rest],
    currentIndex: 0,
  };
}

export function resolveNextPersonalIndex(
  tracks,
  currentIndex,
  { shuffle = false, repeat = "all", manual = false, rng = Math.random } = {},
) {
  const len = Array.isArray(tracks) ? tracks.length : 0;
  if (len === 0) return -1;
  if (!manual && repeat === "one" && currentIndex >= 0 && currentIndex < len) {
    return currentIndex;
  }
  if (len === 1) {
    if (manual || repeat === "all" || repeat === "one") return 0;
    return -1;
  }
  if (shuffle) {
    const candidates = [];
    for (let i = 0; i < len; i++) {
      if (i !== currentIndex) candidates.push(i);
    }
    return candidates[Math.floor(rng() * candidates.length)];
  }
  const next = currentIndex + 1;
  if (next < len) return next;
  return repeat === "all" || manual ? 0 : -1;
}

export function resolvePrevPersonalIndex(tracks, currentIndex, { repeat = "all" } = {}) {
  const len = Array.isArray(tracks) ? tracks.length : 0;
  if (len === 0) return -1;
  if (currentIndex > 0) return currentIndex - 1;
  return repeat === "all" ? len - 1 : 0;
}

export function cycleRepeatMode(current) {
  const idx = REPEAT_MODES.indexOf(current);
  return REPEAT_MODES[(idx + 1) % REPEAT_MODES.length];
}

export function removePersonalTrackAt(tracks, currentIndex, removeIdx) {
  if (!Array.isArray(tracks) || removeIdx < 0 || removeIdx >= tracks.length) {
    return { tracks: tracks || [], currentIndex, removedCurrent: false };
  }
  const nextTracks = tracks.filter((_, idx) => idx !== removeIdx);
  if (!nextTracks.length) {
    return { tracks: [], currentIndex: -1, removedCurrent: removeIdx === currentIndex };
  }
  if (removeIdx < currentIndex) {
    return { tracks: nextTracks, currentIndex: currentIndex - 1, removedCurrent: false };
  }
  if (removeIdx === currentIndex) {
    const clamped = Math.min(currentIndex, nextTracks.length - 1);
    return { tracks: nextTracks, currentIndex: clamped, removedCurrent: true };
  }
  return { tracks: nextTracks, currentIndex, removedCurrent: false };
}
