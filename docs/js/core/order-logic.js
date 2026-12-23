// New orders store the recipient alone. Older entries may already include "для".
export function dedicationRecipient(target) {
  return String(target || "").trim().replace(/^(?:для(?:\s+|$))+/iu, "").trim();
}

export function formatDedication({ target, message }) {
  const recipient = dedicationRecipient(target);
  return [recipient && `Для ${recipient}`, message?.trim()].filter(Boolean).join(" — ");
}
