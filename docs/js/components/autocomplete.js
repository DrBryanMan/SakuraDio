/** Accessible combobox / autocomplete input for artists and animes. */

import { h } from "../core/dom.js";

export function getCommaSeparatedEntry(raw, selectionStart, selectionEnd = selectionStart) {
  const start = raw.slice(0, selectionStart).lastIndexOf(",") + 1;
  const next = raw.indexOf(",", selectionEnd);
  const end = next < 0 ? raw.length : next;
  const others = (raw.slice(0, start) + raw.slice(end)).split(",").map((s) => s.trim()).filter(Boolean);
  return { query: raw.slice(start, end).trim(), others, start, end };
}

/**
 * Create an input wrapped with a keyboard-navigable suggestion dropdown.
 * getOptions(query, otherValues) -> [{ label, sublabel?, value }]
 * In comma-separated lists, suggest and replace only the entry at the caret.
 */
export function createAutocomplete({
  id = "",
  name = "",
  value = "",
  placeholder = "",
  maxLength = 120,
  commaSeparated = false,
  required = false,
  getOptions,
  onSelect = null,
}) {
  let activeIndex = -1;
  let currentOptions = [];
  let isOpen = false;

  const input = h("input", {
    type: "text",
    id: id || undefined,
    name: name || undefined,
    class: "textbox",
    value,
    placeholder,
    maxlength: maxLength,
    required,
    autocomplete: "off",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
  });

  const listEl = h("div", { class: "ac-list", role: "listbox", hidden: true });

  const close = () => {
    isOpen = false;
    activeIndex = -1;
    listEl.hidden = true;
    input.setAttribute("aria-expanded", "false");
  };

  const currentEntry = () => getCommaSeparatedEntry(input.value, input.selectionStart, input.selectionEnd);

  const renderOptions = () => {
    const { query, others } = commaSeparated ? currentEntry() : { query: input.value, others: [] };
    currentOptions = (getOptions(query, others) || []).slice(0, 12);
    if (!currentOptions.length) {
      close();
      return;
    }
    listEl.replaceChildren(
      ...currentOptions.map((opt, idx) =>
        h(
          "button",
          {
            type: "button",
            role: "option",
            class: `ac-option${idx === activeIndex ? " active" : ""}`,
            onmousedown: (e) => {
              e.preventDefault();
              choose(opt);
            },
          },
          h("span", null, opt.label),
          opt.sublabel ? h("small", null, opt.sublabel) : null,
        ),
      ),
    );
    isOpen = true;
    listEl.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };

  const choose = (opt) => {
    const selected = opt.value ?? opt.label;
    if (commaSeparated) {
      const { start, end } = currentEntry();
      input.setRangeText((start ? " " : "") + selected, start, end, "end");
    } else {
      input.value = selected;
    }
    if (typeof onSelect === "function") onSelect(opt);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    close();
  };

  const refresh = () => {
    activeIndex = -1;
    renderOptions();
  };

  input.addEventListener("input", refresh);
  input.addEventListener("focus", refresh);
  if (commaSeparated) {
    input.addEventListener("click", refresh);
    input.addEventListener("keyup", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) refresh();
    });
  }

  input.addEventListener("blur", () => {
    setTimeout(close, 120);
  });

  input.addEventListener("keydown", (e) => {
    if (!isOpen || !currentOptions.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % currentOptions.length;
      renderOptions();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + currentOptions.length) % currentOptions.length;
      renderOptions();
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      choose(currentOptions[activeIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // Keep parent <dialog> open when dismissing combobox list
      close();
    }
  });

  const wrap = h("div", { class: "ac-wrap" }, input, listEl);
  return { wrap, input, close };
}
