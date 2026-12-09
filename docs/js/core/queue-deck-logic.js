/** Pure diffing helper for the floating player's stacked queue deck cards. */

export const MAX_DECK_CARDS = 3;

function normalizeQueueId(item) {
  if (typeof item === "string" || typeof item === "number") {
    return String(item).trim();
  }
  if (item && typeof item === "object" && item.id != null) {
    return String(item.id).trim();
  }
  return "";
}

function extractUniqueIds(items, limit) {
  if (!Array.isArray(items) || limit <= 0) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const id = normalizeQueueId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Computes promoted hand-offs, background exits, entries, and slot transitions
 * between the previous visible deck order and the incoming radio queue.
 */
export function diffQueueDeck(
  prevIds,
  queue,
  maxCards = MAX_DECK_CARDS,
  { promotedTrackId = "" } = {},
) {
  const prev = extractUniqueIds(prevIds, maxCards);
  const nextIds = extractUniqueIds(queue, maxCards);
  const promotedId = normalizeQueueId(promotedTrackId);

  const prevIndexById = new Map(prev.map((id, idx) => [id, idx]));
  const nextSet = new Set(nextIds);

  const promotedIds = [];
  const exitingIds = [];
  for (const id of prev) {
    if (nextSet.has(id)) continue;
    if (promotedId && id === promotedId) {
      promotedIds.push(id);
    } else {
      exitingIds.push(id);
    }
  }

  const enteringIds = [];
  const moved = [];
  for (let toSlot = 0; toSlot < nextIds.length; toSlot++) {
    const id = nextIds[toSlot];
    const fromSlot = prevIndexById.get(id);
    if (fromSlot === undefined) {
      enteringIds.push(id);
    } else {
      moved.push({ id, fromSlot, toSlot });
    }
  }

  return {
    nextIds,
    promotedIds,
    exitingIds,
    enteringIds,
    moved,
  };
}
