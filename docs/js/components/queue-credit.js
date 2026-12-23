import { h, icon } from "../core/dom.js";
import { formatDedication } from "../core/order-logic.js";
import { createUserMentionEl } from "./auth-dialog.js";

export function createQueueCredit(item) {
  const note = formatDedication(item);
  const voters = (item.votes || []).map(vote => `@${vote.nick}`).join(", ");
  return h(
    "small",
    { class: "queue-credit", title: `Голосували: ${voters}` },
    createUserMentionEl(item.requestedBy, item.requestedByUsername),
    note && h("span", { class: "queue-credit-note", title: note },
      icon("mail", "sm"), h("span", { class: "queue-note" }, note)),
  );
}
