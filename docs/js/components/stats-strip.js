import { h } from "../core/dom.js";

export function renderStatsStrip(items) {
  return h(
    "div",
    { class: "artist-stats-strip" },
    ...items.filter(Boolean).map(({ label, value, title, chips = [] }, index) =>
      h(
        "div",
        { class: `artist-stat-cell${index === 0 ? " is-primary" : ""}`, title },
        h("span", { class: "artist-stat-label" }, label),
        h(
          "div",
          { class: "artist-stat-value-row" },
          h("strong", { class: "artist-stat-value num" }, String(value ?? 0)),
          chips.length
            ? h(
                "div",
                { class: "artist-stat-chips" },
                ...chips.map((chip) => h("span", { class: "badge artist-stat-chip num" }, chip)),
              )
            : null,
        ),
      ),
    ),
  );
}
