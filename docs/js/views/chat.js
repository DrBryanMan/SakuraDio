/** Dedicated full-page Chat view (/chat) with live Room Users sidebar & Now Playing/Queue card. */

import { createPosterEl, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { getDisplayNick, store, subscribe } from "../core/store.js";
import { navigate, profileRoute } from "../core/router.js";
import { wsRequestTrack, wsUnvote } from "../core/ws.js";
import { mountChatWidget } from "../components/chat-widget.js";
import { closeChatModal } from "../components/chat-modal.js";
import { openSearchModal } from "../components/search-modal.js";
import { renderMetaLinks } from "../components/anime-cards.js";

function createAvatar(user) {
  const initial = String(user?.nick || "А").trim().slice(0, 1).toUpperCase() || "А";
  if (user?.avatar) {
    return h("span", { class: "persona sm" }, h("img", { src: mediaUrl(user.avatar), alt: user.nick || "" }));
  }
  if (typeof user?.avatarHue === "number" && Number.isFinite(user.avatarHue)) {
    return h(
      "span",
      {
        class: "persona sm has-guest-hue",
        style: { "--guest-hue": String(((Math.round(user.avatarHue) % 360) + 360) % 360) },
      },
      initial,
    );
  }
  return h("span", { class: "persona sm" }, initial);
}

export function mountChatView(container) {
  closeChatModal();

  const chatHost = h("section", { class: "card chat-page-main" });
  const roomCard = h("section", { class: "card chat-room-card" });
  const airCard = h("section", { class: "card chat-air-card" });

  let widget = null;

  const renderRoomUsers = () => {
    const users = store.chat.roomUsers || [];
    const anon = Number(store.chat.anonymousCount || 0);
    const total = Math.max(1, Number(store.radio.listenersCount || 0));

    const listEl = users.length
      ? h(
          "div",
          { class: "chat-room-list" },
          ...users.map((u) => {
            const nameEl = u.username
              ? h(
                  "a",
                  {
                    href: profileRoute(u.username),
                    class: "chat-room-user-name truncate",
                    title: `Відкрити профіль ${u.username}`,
                    onclick: (e) => {
                      e.preventDefault();
                      navigate(profileRoute(u.username));
                    },
                  },
                  u.nick,
                )
              : h("span", { class: "chat-room-user-name truncate" }, u.nick);

            return h(
              "div",
              { class: `chat-room-row${u.isSelf ? " is-self" : ""}` },
              createAvatar(u),
              h(
                "div",
                { class: "chat-room-user-meta" },
                h(
                  "div",
                  { class: "chat-room-user-line" },
                  nameEl,
                  u.isSelf ? h("span", { class: "badge" }, "ви") : null,
                  u.role === "admin" ? h("span", { class: "badge accent" }, "Адмін") : null,
                ),
                h(
                  "span",
                  { class: `chat-presence-pill${u.listening ? " is-listening" : ""}` },
                  h("span", { class: "chat-presence-dot", "aria-hidden": "true" }),
                  u.listening ? t.chat.listeningBadge : t.chat.onlineBadge,
                ),
              ),
              !u.isSelf
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn subtle icon-only sm",
                      title: `Згадати @${u.nick}`,
                      "aria-label": `Згадати @${u.nick}`,
                      onclick: () => widget?.insertMention(u.nick),
                    },
                    icon("mention", "sm"),
                  )
                : null,
            );
          }),
        )
      : h(
          "div",
          { class: "empty chat-room-empty" },
          icon("person"),
          h("p", null, "Поки що в кімнаті лише анонімні слухачі"),
        );

    const roomChildren = [
      h(
        "div",
        { class: "card-head" },
        h("h2", null, icon("person"), t.chat.inRoom),
        h("span", { class: "badge success num" }, String(total)),
      ),
      listEl,
    ];
    if (anon > 0) {
      roomChildren.push(h("div", { class: "chat-room-anon-footer" }, t.chat.anonGuests(anon)));
    }
    roomCard.replaceChildren(...roomChildren);
  };

  const renderAirCard = () => {
    const cur = store.radio.current;
    const queue = store.radio.queue || [];
    const clientHasVote = queue.some((item) => (item.votes || []).some((v) => v.isMine));

    const handleSupport = (item) => {
      const nick = getDisplayNick().trim() || t.common.anonymous;
      wsRequestTrack({ trackId: item.id, nick });
    };

    const curBlock = cur
      ? h(
          "div",
          { class: "chat-air-now" },
          createPosterEl(cur.animePoster, cur.animeTitle, "thumb poster chat-air-thumb"),
          h(
            "div",
            { class: "row-main" },
            h("span", { class: "t-caption text-3" }, t.radio.nowPlaying),
            h("strong", { class: "truncate", title: cur.title }, cur.title),
            h(
              "small",
              { class: "truncate", title: `${cur.artistDisplay}${cur.animeTitle ? ` · ${cur.animeTitle}` : ""}` },
              renderMetaLinks(cur),
            ),
          ),
        )
      : h("p", { class: "t-caption text-3" }, t.silence);

    const queuePreview = queue.length
      ? h(
          "div",
          { class: "chat-air-queue" },
          ...queue.slice(0, 4).map((item, idx) => {
            const isMine = (item.votes || []).some((v) => v.isMine);
            let btn = null;
            if (isMine) {
              btn = h(
                "button",
                {
                  type: "button",
                  class: "btn icon-only sm chat-air-vote-btn is-voted",
                  title: t.chat.removeVote,
                  "aria-label": t.chat.removeVote,
                  onclick: () => wsUnvote(),
                },
                icon("minus", "sm"),
              );
            } else if (!clientHasVote) {
              btn = h(
                "button",
                {
                  type: "button",
                  class: "btn icon-only sm chat-air-vote-btn",
                  title: t.chat.boostQueue,
                  "aria-label": t.chat.boostQueue,
                  onclick: () => handleSupport(item),
                },
                icon("arrowUp", "sm"),
              );
            }
            return h(
              "div",
              { class: "chat-air-qrow" },
              h("span", { class: `fp-queue-pos num${idx === 0 ? " is-next" : ""}` }, String(idx + 1)),
              h(
                "div",
                { class: "row-main" },
                h("strong", { class: "truncate", title: item.title }, item.title),
                h("small", { class: "truncate" }, `${item.votesCount} · @${item.requestedBy}`),
              ),
              btn,
            );
          }),
        )
      : h("p", { class: "chat-air-empty t-caption text-3" }, t.radio.queueEmpty);

    airCard.replaceChildren(
      h(
        "div",
        { class: "card-head" },
        h("h2", null, icon("queue"), "Ефір і черга"),
        h("span", { class: "badge accent num" }, String(queue.length)),
      ),
      h("div", { class: "chat-air-body" }, curBlock, h("div", { class: "chat-air-sep" }), queuePreview),
    );
  };

  container.replaceChildren(
    h(
      "header",
      { class: "page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, t.chat.title),
        h("p", null, t.chat.subtitle),
      ),
      h(
        "div",
        { class: "row-actions" },
        h(
          "button",
          { type: "button", class: "btn accent cta", onclick: () => openSearchModal() },
          icon("musicPlus", "sm"),
          "Замовити трек",
        ),
      ),
    ),
    h(
      "div",
      { class: "chat-page-grid" },
      chatHost,
      h("aside", { class: "chat-page-side", "aria-label": "Кімната та ефір" }, roomCard, airCard),
    ),
  );

  widget = mountChatWidget(chatHost, { mode: "page", autofocus: true });
  renderRoomUsers();
  renderAirCard();

  const unsubs = [
    subscribe("roomUsers", renderRoomUsers),
    subscribe("radio", () => {
      renderRoomUsers();
      renderAirCard();
    }),
  ];

  return () => {
    unsubs.forEach((fn) => fn());
    widget?.unmount();
  };
}
