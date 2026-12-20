/** Partners view (/partners): Large 2-column partner cards + Partner Widget & Telegram contact. */

import { h, icon } from "../core/dom.js";
import { navigate, routeHref } from "../core/router.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { PARTNERS_LIST, TELEGRAM_CHANNEL_URL } from "../core/partners-data.js";

function renderPartnerEmblem(partner) {
  if (partner.useHikkaFavicon) {
    return h("span", { class: "partner-emblem is-favicon", "aria-hidden": "true" }, hikkaIcon());
  }
  return h(
    "span",
    {
      class: "partner-emblem",
      style: partner.accent ? { "--partner-accent": partner.accent } : undefined,
      "aria-hidden": "true",
    },
    partner.iconName ? icon(partner.iconName) : partner.name.slice(0, 1).toUpperCase(),
  );
}

export function mountPartnersView(container) {
  const partnerCards = PARTNERS_LIST.map((p) =>
    h(
      "article",
      { class: "card partner-lg-card" },
      h(
        "div",
        { class: "partner-lg-head" },
        renderPartnerEmblem(p),
        h(
          "div",
          { class: "partner-lg-title-wrap" },
          h("h2", { class: "partner-lg-name" }, p.name),
          p.badge ? h("span", { class: "badge accent" }, p.badge) : null,
        ),
      ),
      h("p", { class: "partner-lg-desc" }, p.fullDesc || p.shortDesc),
      p.tags?.length
        ? h(
            "div",
            { class: "partner-lg-tags" },
            ...p.tags.map((tag) => h("span", { class: "badge" }, tag)),
          )
        : null,
      h(
        "div",
        { class: "partner-lg-foot" },
        h(
          "a",
          {
            href: p.url,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "btn accent sm",
          },
          "Відкрити сайт",
          icon("open", "sm"),
        ),
      ),
    ),
  );

  const becomePartnerCard = h(
    "article",
    { class: "card partner-lg-card is-become-partner" },
    h(
      "div",
      { class: "partner-lg-head" },
      h("span", { class: "partner-emblem is-accent", "aria-hidden": "true" }, icon("plus")),
      h(
        "div",
        { class: "partner-lg-title-wrap" },
        h("h2", { class: "partner-lg-name" }, "Стати партнером"),
        h("span", { class: "badge accent" }, "Відкрито до співпраці"),
      ),
    ),
    h(
      "p",
      { class: "partner-lg-desc" },
      "Маєте аніме-сайт, портал, Discord-спільноту чи канал на Twitch/YouTube? Вбудуйте наш легкий плеєр-віджет sakuradio. (iframe або OBS) та напишіть нам у Telegram-канал або в чат — і ми додамо ваш проєкт у розділ партнерів!",
    ),
    h(
      "div",
      { class: "partner-lg-tags" },
      h("span", { class: "badge" }, "iframe віджет"),
      h("span", { class: "badge" }, "OBS Browser Source"),
      h("span", { class: "badge" }, "Безкоштовно"),
    ),
    h(
      "div",
      { class: "partner-lg-foot" },
      h(
        "a",
        {
          href: TELEGRAM_CHANNEL_URL,
          target: "_blank",
          rel: "noopener noreferrer",
          class: "btn accent sm",
        },
        icon("send", "sm"),
        "Telegram-канал",
      ),
      h(
        "a",
        {
          href: routeHref("/chat"),
          class: "btn sm",
          onclick: (e) => {
            e.preventDefault();
            navigate("/chat");
          },
        },
        icon("chat", "sm"),
        "Написати в чат",
      ),
      h(
        "a",
        {
          href: routeHref("/share"),
          class: "btn subtle sm",
          onclick: (e) => {
            e.preventDefault();
            navigate("/share");
          },
        },
        icon("widget", "sm"),
        "Конструктор віджета",
      ),
    ),
  );

  container.replaceChildren(
    h(
      "header",
      { class: "page-head" },
      h(
        "div",
        { class: "grow" },
        h("h1", null, "Партнери sakuradio."),
        h("p", null, "Друзі, інтеграції та проєкти, які підтримують і вбудовують наше аніме-радіо"),
      ),
      h(
        "a",
        {
          href: routeHref("/share"),
          class: "btn accent cta",
          onclick: (e) => {
            e.preventDefault();
            navigate("/share");
          },
        },
        icon("widget", "sm"),
        "Отримати віджет",
      ),
    ),
    h("div", { class: "partners-page-grid" }, ...partnerCards, becomePartnerCard),
  );

  return () => {};
}
