const storageKey = (id) => `sakuradio.voteMode.${id}`;

export function getVoteMode(id) {
  if (id == null) return "ask";
  try {
    const mode = localStorage.getItem(storageKey(id));
    return mode === "regular" || mode === "blossom" ? mode : "ask";
  } catch {
    return "ask";
  }
}

export function saveVoteMode(id, mode) {
  localStorage.setItem(storageKey(id), mode);
}

// A null decision leaves the choice to the listener.
export function resolveBlossomVote(user) {
  if (!(Number(user?.blossomBalance) >= 1)) return false;
  const mode = getVoteMode(user.id);
  return mode === "ask" ? null : mode === "blossom";
}
