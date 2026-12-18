/** Notification Center UI: TitleBar bell button + anchored flyout panel. */

import { fmtRelativeTime, h, icon } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import { store, subscribe } from "../core/store.js";
import { navigate } from "../core/router.js";
import {
  clearReadNotifications,
  fetchNotifications,
  getBrowserNotificationPermission,
  getNotificationKindMeta,
  isBrowserNotificationsEnabled,
  isBrowserNotificationsSupported,
  markAllNotificationsRead,
  markNotificationRead,
  requestBrowserNotificationPermission,
  setBrowserNotificationsEnabled,
} from "../core/notifications.js";
import { showToast } from "./toast.js";

let flyoutEl = null;
let isOpen = false;
let filterMode = "all"; // all | unread
let wiredGlobal = false;

function ensureFlyout() {
  if (flyoutEl) return flyoutEl;
  flyoutEl = h("aside", {
    id: "notif-flyout",
    class: "notif-flyout",
    role: "dialog",
    "aria-label": "Центр сповіщень",
    hidden: true,
  });
  document.body.appendChild(flyoutEl);

  if (!wiredGlobal) {
    wiredGlobal = true;
    subscribe("notifications", () => {
      if (isOpen) renderFlyoutContent();
    });
    subscribe("session", () => {
      if (!store.session.user && isOpen) closeNotificationCenter();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!isOpen) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest("#notif-flyout") || target.closest(".titlebar-notif-btn")) return;
      closeNotificationCenter();
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isOpen) {
        e.preventDefault();
        closeNotificationCenter();
      }
    });
  }

  return flyoutEl;
}

function positionFlyout(anchorBtn) {
  const el = ensureFlyout();
  if (!anchorBtn) return;
  const rect = anchorBtn.getBoundingClientRect();
  const top = Math.min(window.innerHeight - 120, Math.max(8, rect.bottom + 8));
  const right = Math.max(10, window.innerWidth - rect.right);
  el.style.top = `${Math.round(top)}px`;
  el.style.right = `${Math.round(right)}px`;
}

function renderFlyoutContent() {
  const el = ensureFlyout();
  const allItems = store.notifications.items || [];
  const unreadCount = Number(store.notifications.unreadCount || 0);
  const visible = filterMode === "unread" ? allItems.filter((it) => it && !it.isRead) : allItems;
  const hasRead = allItems.some((it) => it && it.isRead);

  const browserSupported = isBrowserNotificationsSupported();
  const browserPerm = getBrowserNotificationPermission();
  const browserOn = isBrowserNotificationsEnabled();

  const filterTabs = h(
    "div",
    { class: "selector-bar profile-pill-tabs notif-flyout-tabs", role: "tablist" },
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(filterMode === "all"),
        onclick: () => {
          filterMode = "all";
          renderFlyoutContent();
        },
      },
      "Усі",
      h("span", { class: "count num" }, String(allItems.length)),
    ),
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "aria-selected": String(filterMode === "unread"),
        onclick: () => {
          filterMode = "unread";
          renderFlyoutContent();
        },
      },
      "Непрочитані",
      h("span", { class: "count num" }, String(unreadCount)),
    ),
  );

  const browserBtn = browserSupported
    ? h(
        "button",
        {
          type: "button",
          class: `btn subtle sm notif-browser-btn${browserOn ? " is-active" : ""}`,
          disabled: browserPerm === "denied",
          "aria-pressed": String(browserOn),
          "aria-label":
            browserPerm === "denied"
              ? "Сповіщення заблоковано в браузері"
              : browserOn
              ? "Вимкнути сповіщення браузера"
              : "Увімкнути сповіщення браузера",
          title:
            browserPerm === "denied"
              ? "Сповіщення заблоковано в налаштуваннях браузера"
              : browserOn
              ? "Сповіщення браузера увімкнено — натисніть, щоб вимкнути"
              : "Отримувати сповіщення браузера, коли вкладка згорнута",
          onclick: async () => {
            if (browserOn) {
              setBrowserNotificationsEnabled(false);
              showToast("Браузерні сповіщення вимкнено", "info");
            } else {
              const res = await requestBrowserNotificationPermission();
              if (res === "granted") {
                showToast("Браузерні сповіщення увімкнено!", "ok");
              } else {
                showToast("Дозвіл на сповіщення браузера не надано", "err");
              }
            }
            renderFlyoutContent();
          },
        },
        icon("bell", "sm"),
        h(
          "span",
          null,
          browserPerm === "denied" ? "Заблоковано" : browserOn ? "Браузерні: Увімк." : "Браузерні",
        ),
        browserOn ? h("span", { class: "notif-browser-dot", "aria-hidden": "true" }) : null,
      )
    : null;

  const header = h(
    "div",
    { class: "notif-flyout-head" },
    h(
      "div",
      { class: "notif-flyout-title" },
      icon("bell", "sm"),
      h("strong", null, "Сповіщення"),
    ),
    filterTabs,
  );

  const hasRightActions = unreadCount > 0 || hasRead;
  const actionsBar =
    browserBtn || hasRightActions
      ? h(
          "div",
          { class: "notif-flyout-actions-bar" },
          browserBtn ? h("div", { class: "notif-flyout-actions-left" }, browserBtn) : null,
          hasRightActions
            ? h(
                "div",
                { class: "notif-flyout-actions-right" },
                unreadCount > 0
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn subtle sm",
                        title: "Позначити всі як прочитані",
                        onclick: () => markAllNotificationsRead(),
                      },
                      "Прочитати всі",
                    )
                  : null,
                hasRead
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn subtle icon-only sm",
                        title: "Очистити прочитані",
                        "aria-label": "Очистити прочитані",
                        onclick: () => clearReadNotifications(),
                      },
                      icon("trash", "sm"),
                    )
                  : null,
              )
            : null,
        )
      : null;

  const listNode = store.notifications.loading && !allItems.length
    ? h("div", { class: "notif-empty" }, icon("bell"), h("p", null, "Завантаження…"))
    : !visible.length
    ? h(
        "div",
        { class: "notif-empty" },
        icon("bell"),
        h("p", null, filterMode === "unread" ? "Непрочитаних сповіщень немає" : "Сповіщень поки немає"),
        h("small", { class: "muted" }, "Тут з'являться ваші замовлення в етері, присвяти, згадки в чаті та підписки"),
      )
    : h(
        "div",
        { class: "notif-list" },
        ...visible.map((it) => {
          const meta = getNotificationKindMeta(it.kind);
          const avatarEl = it.actorAvatar
            ? h("div", { class: "persona sm notif-avatar" }, h("img", { src: mediaUrl(it.actorAvatar), alt: it.actorUsername || "" }))
            : h("div", { class: `notif-kind-icon is-${meta.tone}`, "aria-hidden": "true" }, meta.emoji);

          return h(
            "button",
            {
              type: "button",
              class: `notif-item${it.isRead ? "" : " is-unread"}`,
              onclick: () => {
                if (!it.isRead) markNotificationRead(it.id);
                closeNotificationCenter();
                if (it.link) navigate(it.link);
              },
            },
            avatarEl,
            h(
              "div",
              { class: "notif-item-body" },
              h("div", { class: "notif-item-title" }, it.title),
              it.body ? h("div", { class: "notif-item-text" }, it.body) : null,
              h(
                "div",
                { class: "notif-item-meta" },
                h("span", null, meta.label),
                it.createdAt ? h("span", null, `· ${fmtRelativeTime(it.createdAt)}`) : null,
              ),
            ),
            !it.isRead ? h("span", { class: "notif-unread-dot", "aria-hidden": "true" }) : null,
          );
        }),
      );

  el.replaceChildren(...[header, actionsBar, listNode].filter(Boolean));
}

export function openNotificationCenter(anchorBtn) {
  if (!store.session.user) return;
  const el = ensureFlyout();
  isOpen = true;
  el.hidden = false;
  positionFlyout(anchorBtn);
  renderFlyoutContent();
  fetchNotifications({ silent: store.notifications.loaded });
}

export function closeNotificationCenter() {
  if (!flyoutEl) return;
  isOpen = false;
  flyoutEl.hidden = true;
}

export function toggleNotificationCenter(anchorBtn) {
  if (isOpen) closeNotificationCenter();
  else openNotificationCenter(anchorBtn);
}

export function createNotificationBellButton() {
  if (!store.session.user) return null;
  const unread = Number(store.notifications.unreadCount || 0);
  const btn = h(
    "button",
    {
      type: "button",
      class: `btn subtle icon-only titlebar-notif-btn${unread > 0 ? " has-unread" : ""}`,
      title: unread > 0 ? `Сповіщення (${unread} нових)` : "Центр сповіщень",
      "aria-label": unread > 0 ? `Сповіщення: ${unread} непрочитаних` : "Сповіщення",
      "aria-expanded": String(isOpen),
      onclick: (e) => {
        e.stopPropagation();
        toggleNotificationCenter(btn);
        btn.setAttribute("aria-expanded", String(isOpen));
      },
    },
    icon("bell", "sm"),
    unread > 0
      ? h("span", { class: "badge solid num titlebar-notif-badge" }, unread > 99 ? "99+" : String(unread))
      : null,
  );
  return btn;
}
