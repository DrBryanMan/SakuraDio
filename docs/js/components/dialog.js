/** Accessible native <dialog> helpers matching sakuradio-next ContentDialog + Modern Web Guidance. */

import { h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";

let dialogCounter = 0;

export function attachLightDismissFallback(dialog) {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const isOutside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = isOutside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && isOutside(e)) dialog.close("");
  });
}

export function openFluentDialog({
  title,
  subtitle = "",
  wide = false,
  medium = false,
  closedby = "any",
  body = [],
  footer = [],
  onClose = null,
}) {
  dialogCounter += 1;
  const titleId = `dlg-title-${dialogCounter}`;
  const sizeClass = wide ? " wide" : medium ? " medium" : "";
  const dialog = h("dialog", {
    class: `content-dialog${sizeClass}`,
    closedby,
    "aria-labelledby": titleId,
  });

  if (closedby === "any") {
    attachLightDismissFallback(dialog);
  }

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "btn subtle icon-only",
      "aria-label": t.common.close,
      onclick: () => dialog.close(""),
    },
    icon("dismiss"),
  );

  const headEl = h(
    "div",
    { class: "dialog-head" },
    h(
      "div",
      { style: { flex: "1", minWidth: "0" } },
      h("h1", { id: titleId }, title),
      subtitle ? h("p", null, subtitle) : null,
    ),
    closeBtn,
  );

  const bodyItems = Array.isArray(body) ? body : [body];
  const bodyEl = h("div", { class: "dialog-body" }, headEl, ...bodyItems);
  dialog.append(bodyEl);

  const footerItems = Array.isArray(footer) ? footer.filter(Boolean) : [footer].filter(Boolean);
  if (footerItems.length) {
    dialog.append(h("div", { class: "dialog-footer" }, ...footerItems));
  }

  dialog.addEventListener(
    "close",
    () => {
      const val = dialog.returnValue;
      dialog.returnValue = "";
      if (typeof onClose === "function") onClose(val);
      dialog.remove();
    },
    { once: true },
  );

  document.body.appendChild(dialog);
  dialog.showModal();
  return { dialog, bodyEl, close: (val = "") => dialog.close(val) };
}

/** Accessible confirmation ContentDialog (autofocus on safe Cancel button). */
export function openConfirmDialog({
  title = "Підтвердження",
  message,
  confirmLabel = t.common.confirm,
  cancelLabel = t.common.cancel,
  danger = true,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const cancelBtn = h(
      "button",
      {
        type: "button",
        class: "btn",
        autofocus: true,
        onclick: () => {
          finish(false);
          dlg.close("cancel");
        },
      },
      cancelLabel,
    );

    const confirmBtn = h(
      "button",
      {
        type: "button",
        class: `btn ${danger ? "danger" : "accent"}`,
        onclick: () => {
          finish(true);
          dlg.close("confirm");
        },
      },
      confirmLabel,
    );

    const dlg = openFluentDialog({
      title,
      closedby: "closerequest",
      body: [h("p", { class: "text-2" }, message)],
      footer: [confirmBtn, cancelBtn],
      onClose: () => finish(false),
    });
  });
}
