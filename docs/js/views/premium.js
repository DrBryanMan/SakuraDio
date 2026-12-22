import { h, icon, tierIcon } from "../core/dom.js";
import { apiRequest, exchangePremiumApi, fetchSession, redeemPromoApi } from "../core/api.js";
import { getActualBlossomTier, hasPremiumAccess, store, subscribe } from "../core/store.js";
import { openAuthDialog } from "../components/auth-dialog.js";
import { showToast } from "../components/toast.js";
import { navigate, profileRoute, routeHref } from "../core/router.js";

const TIERS = [
  {
    id: "sakura",
    flower: "🌸",
    name: "Sakura",
    votes: 3,
    description: "Ніжний початок: персональний колір, базові стилі візуалізатора та ×3 голос.",
    perks: [
      { iconId: "sakura", text: "Вільний вибір акцентного кольору та персональний колір профілю" },
      { iconId: "sakura", text: "Анімована рамка аватара, 2 векторні банери та приватність профілю" },
      { iconId: "sakura", text: "Розташування візуалізатора + 3 стилі (Смуги, Горизонт, Призми)" },
      { iconId: "sakura", text: "Бейдж Sakura у профілі та чаті" },
    ],
  },
  {
    id: "peony",
    flower: "🪻",
    name: "Peony",
    votes: 5,
    description: "Повна студія візуалізації та ще більше підтримки для улюблених OST.",
    perks: [
      { iconId: "sakura", text: "Усі можливості рівня Sakura" },
      { iconId: "peony", text: "Усі 14 стилів візуалізатора + 3 детальні художні банери профілю" },
      { iconId: "peony", text: "Ірисова анімована рамка аватара та бейдж Peony" },
    ],
  },
  {
    id: "lotus",
    flower: "🪷",
    name: "Lotus",
    votes: 10,
    description: "Максимальна свобода: найбільша вага голосу та особистий потік без черг.",
    perks: [
      { iconId: "peony", text: "Усі можливості рівня Peony" },
      { iconId: "lotus", text: "Особистий потік: вільні OST і плейлисти без черг" },
      { iconId: "lotus", text: "5 колекційних банерів Frieren та JoJo/Аракі + золота рамка Lotus" },
    ],
  },
];

export function mountPremiumView(container) {
  let referralOwner = null;
  let referralItems = [];
  let referralTotal = 0;
  let referralHasMore = false;
  let referralState = "idle";
  let referralHost = null;
  let showcaseTier = getActualBlossomTier()?.id || "lotus";
  let showcaseHost = null;
  let requestVersion = 0;
  let disposed = false;

  const createEqBars = (count = 10) => {
    const delays = [0, 0.18, 0.42, 0.1, 0.55, 0.25, 0.65, 0.15, 0.35, 0.5, 0.2, 0.48];
    return h(
      "div",
      { class: "blossom-eq", "aria-hidden": "true" },
      ...Array.from({ length: count }, (_, i) =>
        h("span", {
          class: "blossom-eq-bar",
          style: {
            height: `${38 + ((i * 29) % 62)}%`,
            animationDelay: `${delays[i % delays.length]}s`,
          },
        }),
      ),
    );
  };

  const renderShowcase = () => {
    if (!showcaseHost) return;
    const tabs = TIERS.map((tier) => {
      const isActive = showcaseTier === tier.id;
      return h(
        "button",
        {
          type: "button",
          role: "tab",
          class: `blossom-tab-pill${isActive ? " is-active" : ""}`,
          "aria-selected": String(isActive),
          onclick: () => {
            if (showcaseTier === tier.id) return;
            showcaseTier = tier.id;
            renderShowcase();
          },
        },
        tierIcon(tier.id, "sm"),
        h("span", null, tier.name),
      );
    });

    let cardBody;
    if (showcaseTier === "sakura") {
      cardBody = h(
        "div",
        { class: "blossom-preview-card" },
        h(
          "div",
          { class: "blossom-preview-head" },
          h("div", { class: "blossom-preview-icon", "aria-hidden": "true" }, tierIcon("sakura", "lg")),
          h(
            "div",
            { class: "blossom-preview-meta" },
            h("strong", null, "Вільний акцентний колір"),
            h("span", null, "Повна OKLCH-палітра та 3 стилі візуалізатора"),
          ),
          h("span", { class: "badge accent num" }, "×3"),
        ),
        h("div", { class: "blossom-spectrum-strip", "aria-hidden": "true" }, h("span", { class: "blossom-spectrum-thumb" })),
        h(
          "div",
          { class: "blossom-preview-foot" },
          h(
            "div",
            { class: "blossom-preview-tags" },
            h("span", { class: "badge" }, "Смуги"),
            h("span", { class: "badge" }, "Горизонт"),
            h("span", { class: "badge" }, "Призми"),
          ),
          h(
            "button",
            { type: "button", class: "btn subtle sm", onclick: () => navigate("/settings") },
            "Налаштувати",
            icon("chevronRight", "sm"),
          ),
        ),
      );
    } else if (showcaseTier === "peony") {
      cardBody = h(
        "div",
        { class: "blossom-preview-card" },
        h(
          "div",
          { class: "blossom-preview-head" },
          h("div", { class: "blossom-preview-icon", "aria-hidden": "true" }, tierIcon("peony", "lg")),
          h(
            "div",
            { class: "blossom-preview-meta" },
            h("strong", null, "Повна студія візуалізації"),
            h("span", null, "Усі 14 анімованих стилів і 6 розташувань"),
          ),
          h("span", { class: "badge accent num" }, "×5"),
        ),
        h("div", { class: "blossom-preview-viz" }, createEqBars(14)),
        h(
          "div",
          { class: "blossom-preview-foot" },
          h(
            "div",
            { class: "blossom-preview-tags" },
            h("span", { class: "badge" }, "Шовк"),
            h("span", { class: "badge" }, "Пелюстки"),
            h("span", { class: "badge" }, "Спіраль"),
            h("span", { class: "badge" }, "+11"),
          ),
          h(
            "button",
            { type: "button", class: "btn subtle sm", onclick: () => navigate("/settings/visualizer") },
            "Студія",
            icon("chevronRight", "sm"),
          ),
        ),
      );
    } else {
      cardBody = h(
        "div",
        { class: "blossom-preview-card" },
        h(
          "div",
          { class: "blossom-preview-head" },
          h("div", { class: "blossom-preview-icon", "aria-hidden": "true" }, icon("headphones")),
          h(
            "div",
            { class: "blossom-preview-meta" },
            h("strong", null, "Особистий потік · Ваш вайб"),
            h("span", null, "Слухайте будь-які OST і плейлисти без черг"),
          ),
          createEqBars(8),
        ),
        h(
          "div",
          { class: "blossom-preview-progress", "aria-hidden": "true" },
          h("div", { class: "blossom-preview-progress-fill" }),
        ),
        h(
          "div",
          { class: "blossom-preview-foot" },
          h(
            "div",
            { class: "blossom-preview-tags" },
            h("span", { class: "badge accent num" }, tierIcon("lotus", "sm"), "×10"),
            h("span", { class: "badge" }, "Без черг"),
            h("span", { class: "badge" }, "Перемотування"),
          ),
          h(
            "button",
            { type: "button", class: "btn subtle sm", onclick: () => navigate("/playlists") },
            "Плейлисти",
            icon("chevronRight", "sm"),
          ),
        ),
      );
    }

    showcaseHost.replaceChildren(
      h("div", { class: "blossom-showcase-tabs", role: "tablist", "aria-label": "Прев'ю можливостей рівнів Blossom" }, ...tabs),
      cardBody,
    );
  };

  const renderReferrals = () => {
    if (!referralHost) return;
    const user = store.session.user;
    const children = [];
    if (!user) {
      children.push(h("p", { class: "premium-referral-empty" }, "Увійдіть, щоб бачити запрошених учасників."));
    } else if (referralState === "loading" && !referralItems.length) {
      children.push(h("p", { class: "premium-referral-empty" }, "Завантажуємо запрошення…"));
    } else if (referralState === "error" && !referralItems.length) {
      children.push(h("p", { class: "premium-referral-empty" }, "Не вдалося завантажити запрошення."));
      children.push(h("button", { type: "button", class: "btn sm", onclick: () => loadReferrals() }, "Спробувати ще раз"));
    } else if (!referralItems.length) {
      children.push(h("p", { class: "premium-referral-empty" }, "Тут з’являться друзі, які зареєструються за вашим посиланням."));
    } else {
      children.push(h("div", { class: "premium-invite-count" }, `Запрошено: ${referralTotal}`));
      children.push(h("ul", { class: "premium-invite-list" }, ...referralItems.map((item) => h("li", { class: "premium-invite-row" },
        h("button", { class: "premium-invite-user", type: "button", onclick: () => navigate(profileRoute(item.username)) }, h("span", { class: "premium-invite-avatar", "aria-hidden": "true" }, item.username.slice(0, 1).toUpperCase()), h("span", { class: "truncate" }, item.username)),
        h("span", { class: `premium-invite-status${item.rewarded ? " is-rewarded" : ""}` }, item.rewarded ? [tierIcon("sakura", "sm"), " Нараховано"] : "Очікується"),
      ))));
      if (referralHasMore || referralState === "error") children.push(h("button", { type: "button", class: "btn sm", disabled: referralState === "loading", onclick: () => loadReferrals(true) }, referralState === "loading" ? "Завантаження…" : referralState === "error" ? "Спробувати ще раз" : "Показати ще"));
    }
    referralHost.replaceChildren(...children);
  };

  const loadReferrals = async (append = false) => {
    const owner = store.session.user?.id;
    if (!owner || referralState === "loading") return;
    const version = ++requestVersion;
    referralState = "loading";
    if (!append) referralItems = [];
    renderReferrals();
    try {
      const result = await apiRequest(`/api/me/referrals?offset=${append ? referralItems.length : 0}&limit=20`);
      if (disposed || version !== requestVersion || owner !== store.session.user?.id) return;
      referralItems = append ? [...referralItems, ...result.items] : result.items;
      referralTotal = result.total;
      referralHasMore = result.hasMore;
      referralState = "ready";
    } catch {
      if (disposed || version !== requestVersion) return;
      referralState = "error";
    }
    renderReferrals();
  };

  const render = () => {
    const user = store.session.user;
    const actualTier = getActualBlossomTier();
    const activeTier = actualTier?.id || null;
    const isBetaFree = Boolean(store.session.betaFreeBlossom);
    const exchange = h("button", { class: "btn accent", type: "button", disabled: Boolean(user && Number(user.blossomBalance || 0) < 10), onclick: async (event) => {
      if (!store.session.user) return openAuthDialog({ initialTab: "login" });
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await exchangePremiumApi();
        showToast("Додано 7 днів Blossom", "ok");
      } catch (err) {
        showToast(err.message, "err");
        button.disabled = false;
      }
    } }, user ? "Обміняти 10 пелюсток" : "Увійти для обміну");
    const referral = user?.referralCode ? `${location.origin}${routeHref("/")}?ref=${encodeURIComponent(user.referralCode)}` : null;
    const code = h("input", { class: "textbox premium-input", placeholder: "Введіть промокод", maxlength: 48, "aria-label": "Промокод" });
    const redeem = h("button", { class: "btn accent", type: "button", onclick: async () => {
      if (!store.session.user) return openAuthDialog({ initialTab: "login" });
      try {
        const res = await redeemPromoApi(code.value);
        showToast(`Активовано: ${res.promo.title}`, "ok");
      } catch (err) { showToast(err.message, "err"); }
    } }, "Активувати");
    const referralInput = referral ? h("input", { class: "textbox premium-input", value: referral, readonly: true, "aria-label": "Ваше посилання для запрошення", onclick: (event) => event.currentTarget.select() }) : null;
    const copyReferral = referral ? h("button", { class: "btn", type: "button", onclick: async () => {
      try {
        await navigator.clipboard.writeText(referral);
        showToast("Посилання скопійовано", "ok");
      } catch {
        referralInput.focus();
        referralInput.select();
        showToast("Скопіюйте виділене посилання", "info");
      }
    } }, "Копіювати") : null;

    container.replaceChildren(h("section", { class: "premium-page" },
      h("header", { class: "premium-hero" },
        h("div", { class: "premium-hero-copy" },
          h("span", { class: "premium-eyebrow" }, icon("star", "sm"), "SAKURADIO BLOSSOM"),
          h("h1", null, "Розквітни ", h("span", null, "на повну")),
          h("p", null, "Більше музики, більше барв: обирайте власний акцентний колір, налаштовуйте візуалізатор та слухайте плейлисти в особистому потоці."),
          h("div", { class: "premium-hero-status" },
            actualTier ? tierIcon(actualTier.id, "sm") : icon("star", "sm"),
            actualTier
              ? `Ваш рівень: ${actualTier.name}`
              : isBetaFree
              ? "Бета-доступ: усі функції Blossom тимчасово відкриті для всіх!"
              : hasPremiumAccess()
              ? "Доступ Blossom активний"
              : "Оберіть свій рівень Blossom",
          ),
        ),
        showcaseHost = h("div", { class: "blossom-showcase" }),
      ),
      h("div", { class: "premium-section-heading" }, h("div", null, h("span", { class: "premium-kicker" }, "ОБЕРІТЬ СВІЙ РІВЕНЬ"), h("h2", null, "Blossom для вашої музики")), h("p", null, "Три рівні розквіту: від власного кольору та базової візуалізації до особистого потоку без черг.")),
      h("div", { class: "premium-tier-grid" }, ...TIERS.map((tier) => h("article", { class: `card premium-tier premium-tier--${tier.id}${activeTier === tier.id ? " is-active" : ""}` },
        h("div", { class: "premium-tier-top" }, h("span", { class: "premium-tier-flower", "aria-hidden": "true" }, tierIcon(tier.id, "lg")), activeTier === tier.id ? h("span", { class: "premium-tier-active" }, "ВАШ РІВЕНЬ") : null),
        h("h3", null, tier.name), h("p", { class: "premium-tier-description" }, tier.description),
        h("div", { class: "premium-tier-votes" }, h("strong", null, `×${tier.votes}`), h("span", null, "вага голосу")),
        h("div", { class: "premium-tier-perks" }, ...tier.perks.map((perk) => h("div", { class: "premium-tier-foot" }, tierIcon(perk.iconId, "sm"), h("span", null, perk.text)))),
        h("small", null, tier.id === "sakura" ? "7 днів за пелюстки · 30 днів від адміністратора" : "На 30 днів · видає адміністратор"),
      ))),
      h("div", { class: "premium-details-grid" },
        h("article", { class: "card premium-panel premium-petals" },
          h("div", { class: "premium-panel-heading" }, h("span", { class: "premium-panel-icon", "aria-hidden": "true" }, tierIcon("sakura", "lg")), h("div", null, h("span", { class: "premium-kicker" }, "ВАША ВИНАГОРОДА"), h("h2", null, "Пелюстки"))),
          h("p", null, "Використовуйте пелюстки, щоб підтримати улюблений трек: одна пелюстка додає +99 до ваги голосу."),
          h("div", { class: "premium-balance" }, h("span", null, "Ваш баланс"), h("strong", null, user ? String(user.blossomBalance ?? 0) : "—")),
          h("div", { class: "premium-exchange" }, h("strong", null, "10 пелюсток → 7 днів Blossom"), h("p", null, actualTier ? `Продовжіть свій рівень ${actualTier.name} на 7 днів.` : "Отримайте Blossom Sakura на 7 днів."), exchange, user && Number(user.blossomBalance || 0) < 10 ? h("small", null, "Для обміну потрібно щонайменше 10 пелюсток.") : null),
          h("small", null, "Отримуйте пелюстки за Hikka та запрошення друзів. За кожне схвалене виправлення треку ви отримаєте 1 пелюстку."),
        ),
        h("div", { class: "premium-side-stack" }, h("article", { class: "card premium-panel" },
          h("div", { class: "premium-panel-heading" }, h("span", { class: "premium-panel-icon", "aria-hidden": "true" }, icon("star", "lg")), h("div", null, h("span", { class: "premium-kicker" }, "МАЄТЕ КОД?"), h("h2", null, "Промокод"))),
          h("p", null, "Активуйте промокод, щоб отримати винагороду."),
          h("div", { class: "premium-form" }, code, redeem),
        ), h("article", { class: "card premium-panel premium-invites" },
          h("div", { class: "premium-invite-heading" }, h("div", null, h("span", { class: "premium-kicker" }, "ВАША СПІЛЬНОТА"), h("h2", null, "Запрошені друзі")),
            user ? h("button", { class: "btn subtle sm", type: "button", onclick: () => loadReferrals() }, "Оновити") : null),
          h("p", { class: "premium-invite-description" }, "Винагороду буде нараховано після першого замовленого треку в етері."),
          referralHost = h("div", { class: "premium-invite-content", "aria-live": "polite" }),
        )),
      ),
      h("article", { class: "card premium-panel premium-referral" },
        h("div", { class: "premium-referral-copy" }, h("span", { class: "premium-kicker" }, "МУЗИКА ОБ’ЄДНУЄ"), h("h2", null, "Запросіть друзів"),
          h("p", null, "Поділіться посиланням. Коли друг зареєструється та його перший замовлений трек пролунає в етері, ви обоє отримаєте по 10 пелюсток.")),
        h("div", { class: "premium-referral-action" },
          h("span", { class: "premium-referral-reward" }, tierIcon("sakura", "sm"), "+10 кожному"),
          referral ? h("div", { class: "premium-form" }, referralInput, copyReferral)
            : user ? h("div", { class: "premium-referral-missing" }, h("p", null, "Не вдалося отримати персональне посилання."), h("button", { class: "btn", type: "button", onclick: async () => { await fetchSession(); if (!store.session.user?.referralCode) showToast("Посилання поки недоступне. Перевірте підключення до сервера.", "err"); } }, "Спробувати ще раз"))
              : h("button", { class: "btn accent", type: "button", onclick: () => openAuthDialog({ initialTab: "login" }) }, "Увійти, щоб запросити")),
      ),
    ));
    renderShowcase();
    renderReferrals();
  };
  const syncSession = () => {
    const owner = store.session.user?.id || null;
    if (owner !== referralOwner) {
      referralOwner = owner;
      referralItems = [];
      referralTotal = 0;
      referralHasMore = false;
      referralState = "idle";
      requestVersion++;
      render();
      if (owner) loadReferrals();
      return;
    }
    render();
  };
  syncSession();
  const unsub = subscribe("session", syncSession);
  return () => { disposed = true; requestVersion++; unsub(); };
}
