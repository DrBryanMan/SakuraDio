import { h } from "../core/dom.js";

// Keep variable-height rows in normal document flow. Offscreen groups retain
// their measured height, so removing their children doesn't collapse the list.
export function mountLeaderboard(host, items, renderRow) {
  const list = h("div", { class: "leaderboard-list" });
  host.replaceChildren(list);
  if (items.length <= 100 || typeof IntersectionObserver === "undefined") {
    list.replaceChildren(...items.map(renderRow));
    return () => {};
  }

  const size = 20;
  const root = host.closest("#frame");
  const groups = [];
  let disposed = false;
  const fill = (el) => {
    if (el.childElementCount || disposed) return;
    const start = Number(el.dataset.start);
    el.style.removeProperty("height");
    el.replaceChildren(...items.slice(start, start + size).map((item, i) => renderRow(item, start + i)));
  };
  const observer = new IntersectionObserver((entries) => {
    if (disposed) return;
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      if (isIntersecting) fill(target);
      else if (target.childElementCount && !target.contains(document.activeElement) && boundingClientRect.height) {
        target.style.height = `${boundingClientRect.height}px`;
        target.replaceChildren();
      }
    }
  }, { root, rootMargin: "900px 0px" });
  for (let i = 0; i < items.length; i += size) {
    const el = h("div", {
      class: "leaderboard-group", dataset: { start: i },
      style: { "--rows": Math.min(size, items.length - i) },
    });
    groups.push(el);
    list.append(el);
    observer.observe(el);
  }
  fill(groups[0]);
  // Offer a full DOM for screen readers and native browser search.
  const all = h("button", {
    type: "button", class: "btn sm subtle",
    onclick: () => {
      observer.disconnect();
      groups.forEach(fill);
      all.remove();
      list.querySelector("a,button,[tabindex]")?.focus({ preventScroll: true });
    },
  }, "Показати весь список");
  host.prepend(all);
  return () => {
    disposed = true;
    observer.disconnect();
  };
}
