/** Compact pager: ‹ 1–24 / 25 491 · стор. [ 1 ] з 1 063 › */

import { h, icon } from "../core/dom.js";

const fmt = (n) => Number(n || 0).toLocaleString("uk-UA");

/**
 * @param {object} opts
 * @param {number} opts.page current page (1-based)
 * @param {number} opts.totalPages
 * @param {number} opts.total total items
 * @param {number} opts.from first item index on page (1-based, 0 if empty)
 * @param {number} opts.to last item index on page
 * @param {boolean} [opts.approx] total is an estimate
 * @param {boolean} [opts.disabled]
 * @param {(page:number)=>void} opts.onChange
 * @param {string} [opts.ariaLabel]
 */
export function createPager({
  page,
  totalPages,
  total,
  from,
  to,
  approx = false,
  disabled = false,
  onChange,
  ariaLabel = "Навігація по сторінках",
}) {
  const pages = Math.max(1, totalPages);
  const mark = approx ? "≈" : "";
  const go = (n) => {
    const next = Math.min(pages, Math.max(1, Math.trunc(Number(n) || 1)));
    if (next !== page) onChange(next);
    return next;
  };

  const input = h("input", {
    type: "text",
    inputmode: "numeric",
    class: "pager-input num",
    value: String(page),
    "aria-label": "Номер сторінки",
    disabled: disabled || pages <= 1,
  });
  const commit = () => {
    input.value = String(go(input.value));
  };
  input.addEventListener("change", commit);
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    }
  });

  const navBtn = (dir) =>
    h(
      "button",
      {
        type: "button",
        class: `pager-nav${dir < 0 ? " is-prev" : ""}`,
        disabled: disabled || (dir < 0 ? page <= 1 : page >= pages),
        "aria-label": dir < 0 ? "Попередня сторінка" : "Наступна сторінка",
        onclick: () => go(page + dir),
      },
      icon("chevronRight", "sm"),
    );

  return h(
    "nav",
    { class: "pager", "aria-label": ariaLabel },
    navBtn(-1),
    h("span", { class: "pager-info num" }, h("strong", null, `${fmt(from)}–${fmt(to)}`), ` / ${mark}${fmt(total)} · стор.`),
    input,
    h("span", { class: "pager-info num" }, "з ", h("strong", null, `${mark}${fmt(pages)}`)),
    navBtn(1),
  );
}
