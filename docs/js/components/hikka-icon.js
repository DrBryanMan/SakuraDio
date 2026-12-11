import { h } from "../core/dom.js";

const HIKKA_FAVICON = new URL("../../assets/hikka-favicon.ico", import.meta.url).href;

export function hikkaIcon(sizeClass = "") {
  return h("img", { src: HIKKA_FAVICON, class: `icon ${sizeClass}`.trim(), alt: "", "aria-hidden": "true" });
}
