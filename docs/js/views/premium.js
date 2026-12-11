import { h, icon } from "../core/dom.js";
import { apiRequest, exchangePremiumApi, fetchSession, redeemPromoApi } from "../core/api.js";
import { hasPremiumAccess, store, subscribe } from "../core/store.js";
import { openAuthDialog } from "../components/auth-dialog.js";
import { showToast } from "../components/toast.js";
import { navigate, profileRoute, routeHref } from "../core/router.js";

const TIERS = [
  { id: "sakura", flower: "🌸", name: "Sakura", votes: 3, description: "Ніжний початок для ваших улюблених треків." },
  { id: "peony", flower: "🪻", name: "Peony", votes: 5, description: "Більше підтримки для музики, яка вам подобається." },
  { id: "lotus", flower: "🪷", name: "Lotus", votes: 10, description: "Найбільша вага голосу серед Premium-рівнів." },
];

export function mountPremiumView(container) {
  let referralOwner = null;
  let referralItems = [];
  let referralTotal = 0;
  let referralHasMore = false;
  let referralState = "idle";
  let referralHost = null;
  let requestVersion = 0;
  let disposed = false;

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
        h("span", { class: `premium-invite-status${item.rewarded ? " is-rewarded" : ""}` }, item.rewarded ? "🌸 Нараховано" : "Очікується"),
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
    const activeTier = hasPremiumAccess() ? user?.premiumTier : null;
    const exchange = h("button", { class: "btn accent", type: "button", disabled: Boolean(user && Number(user.blossomBalance || 0) < 10), onclick: async (event) => {
      if (!store.session.user) return openAuthDialog({ initialTab: "login" });
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await exchangePremiumApi();
        showToast("Додано 7 днів Premium", "ok");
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

    container.replaceChildren(h("section", { class: "page premium-page" },
      h("header", { class: "premium-hero" },
        h("div", { class: "premium-hero-copy" },
          h("span", { class: "premium-eyebrow" }, icon("star", "sm"), "SAKURADIO PREMIUM"),
          h("h1", null, "Більше музики, ", h("span", null, "більше можливостей")),
          h("p", null, "Підтримуйте улюблені треки, налаштовуйте візуалізацію та діліться музикою з друзями."),
          h("div", { class: "premium-hero-status" }, icon("star", "sm"), activeTier ? `Ваш рівень: ${TIERS.find((tier) => tier.id === activeTier)?.name || activeTier}` : hasPremiumAccess() ? "Premium-доступ активний" : "Оберіть свій рівень Premium"),
        ),
        h("div", { class: "premium-hero-art", "aria-hidden": "true" }, h("span", null, "🌸")),
      ),
      h("div", { class: "premium-section-heading" }, h("div", null, h("span", { class: "premium-kicker" }, "ОБЕРІТЬ СВІЙ РІВЕНЬ"), h("h2", null, "Premium для вашої музики")), h("p", null, "Кожен рівень відкриває налаштування візуалізації та збільшує вагу вашого голосу.")),
      h("div", { class: "premium-tier-grid" }, ...TIERS.map((tier) => h("article", { class: `card premium-tier premium-tier--${tier.id}${activeTier === tier.id ? " is-active" : ""}` },
        h("div", { class: "premium-tier-top" }, h("span", { class: "premium-tier-flower", "aria-hidden": "true" }, tier.flower), activeTier === tier.id ? h("span", { class: "premium-tier-active" }, "ВАШ РІВЕНЬ") : null),
        h("h3", null, tier.name), h("p", { class: "premium-tier-description" }, tier.description),
        h("div", { class: "premium-tier-votes" }, h("strong", null, `×${tier.votes}`), h("span", null, "вага голосу")),
        h("div", { class: "premium-tier-foot" }, icon("star", "sm"), "Персональна візуалізація"),
        h("small", null, tier.id === "sakura" ? "7 днів за пелюстки · 30 днів від адміністратора" : "На 30 днів · видає адміністратор"),
      ))),
      h("div", { class: "premium-details-grid" },
        h("article", { class: "card premium-panel premium-petals" },
          h("div", { class: "premium-panel-heading" }, h("span", { class: "premium-panel-icon", "aria-hidden": "true" }, "🌸"), h("div", null, h("span", { class: "premium-kicker" }, "ВАША ВИНАГОРОДА"), h("h2", null, "Пелюстки"))),
          h("p", null, "Використовуйте пелюстки, щоб підтримати улюблений трек: одна пелюстка додає +99 до ваги голосу."),
          h("div", { class: "premium-balance" }, h("span", null, "Ваш баланс"), h("strong", null, user ? String(user.blossomBalance ?? 0) : "—")),
          h("div", { class: "premium-exchange" }, h("strong", null, "10 пелюсток → 7 днів Premium"), h("p", null, activeTier ? `Продовжіть свій рівень ${TIERS.find((tier) => tier.id === activeTier)?.name || activeTier} на 7 днів.` : "Отримайте Premium Sakura на 7 днів."), exchange, user && Number(user.blossomBalance || 0) < 10 ? h("small", null, "Для обміну потрібно щонайменше 10 пелюсток.") : null),
          h("small", null, "Отримуйте пелюстки за Hikka та запрошення друзів."),
        ),
        h("div", { class: "premium-side-stack" }, h("article", { class: "card premium-panel" },
          h("div", { class: "premium-panel-heading" }, h("span", { class: "premium-panel-icon", "aria-hidden": "true" }, "✦"), h("div", null, h("span", { class: "premium-kicker" }, "МАЄТЕ КОД?"), h("h2", null, "Промокод"))),
          h("p", null, "Активуйте промокод, щоб отримати винагороду."),
          h("div", { class: "premium-form" }, code, redeem),
        ), h("article", { class: "card premium-panel premium-invites" },
          h("div", { class: "premium-invite-heading" }, h("div", null, h("span", { class: "premium-kicker" }, "ВАША СПІЛЬНОТА"), h("h2", null, "Запрошені друзі")),
            user ? h("button", { class: "btn subtle sm", type: "button", onclick: () => loadReferrals() }, "Оновити") : null),
          h("p", { class: "premium-invite-description" }, "Винагороду буде нараховано після першого замовленого треку в ефірі."),
          referralHost = h("div", { class: "premium-invite-content", "aria-live": "polite" }),
        )),
      ),
      h("article", { class: "card premium-panel premium-referral" },
        h("div", { class: "premium-referral-copy" }, h("span", { class: "premium-kicker" }, "МУЗИКА ОБ’ЄДНУЄ"), h("h2", null, "Запросіть друзів"),
          h("p", null, "Поділіться посиланням. Коли друг зареєструється та його перший замовлений трек пролунає в ефірі, ви обоє отримаєте по 10 пелюсток.")),
        h("div", { class: "premium-referral-action" },
          h("span", { class: "premium-referral-reward" }, "🌸 +10 кожному"),
          referral ? h("div", { class: "premium-form" }, referralInput, copyReferral)
            : user ? h("div", { class: "premium-referral-missing" }, h("p", null, "Не вдалося отримати персональне посилання."), h("button", { class: "btn", type: "button", onclick: async () => { await fetchSession(); if (!store.session.user?.referralCode) showToast("Посилання поки недоступне. Перевірте підключення до сервера.", "err"); } }, "Спробувати ще раз"))
              : h("button", { class: "btn accent", type: "button", onclick: () => openAuthDialog({ initialTab: "login" }) }, "Увійти, щоб запросити")),
      ),
    ));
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
