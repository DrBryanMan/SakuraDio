import { debounce, h, tierIcon } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { mediaUrl } from "../core/config.js";
import { navigate, profileRoute, routeHref } from "../core/router.js";
import { showToast } from "../components/toast.js";
import { openConfirmDialog } from "../components/dialog.js";

const TIER_META = {
  sakura: { label: "Sakura", short: "Sakura", id: "sakura" },
  peony: { label: "Peony", short: "Peony", id: "peony" },
  lotus: { label: "Lotus", short: "Lotus", id: "lotus" },
};

function createRewardAvatar(user) {
  const initial = (user?.username || "?").slice(0, 1).toUpperCase();
  const src = mediaUrl(user?.avatar);
  const tierCls = user?.premiumTier ? ` has-tier tier-${user.premiumTier}` : "";
  if (!src) {
    return h("span", { class: `reward-avatar${tierCls}`, "aria-hidden": "true" }, initial);
  }
  const wrap = h("span", { class: `reward-avatar has-img${tierCls}` });
  const img = h("img", {
    src,
    alt: user?.username || "",
    loading: "lazy",
    decoding: "async",
    referrerpolicy: "no-referrer",
  });
  img.addEventListener("error", () => {
    wrap.classList.remove("has-img");
    wrap.replaceChildren(document.createTextNode(initial));
  });
  wrap.appendChild(img);
  return wrap;
}

export function mountAdminRewards(container) {
  const search = h("input", { type: "search", class: "textbox", placeholder: "Пошук користувача…" });
  const list = h("div", { class: "admin-stack reward-users-list" });
  let disposed = false;
  let loadSeq = 0;
  const load = async () => {
    const seq = ++loadSeq;
    try {
      const data = await apiRequest(`/api/admin/rewards/users?q=${encodeURIComponent(search.value.trim())}`);
      if (disposed || seq !== loadSeq) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        list.replaceChildren(
          h("div", { class: "empty", style: { padding: "24px 12px" } }, h("p", null, "Учасників не знайдено.")),
        );
        return;
      }
      list.replaceChildren(...items.map((u) => {
        const tierKey = u.premiumTier && TIER_META[u.premiumTier] ? u.premiumTier : null;
        const hasActivePremium = Boolean(tierKey && u.premiumExpiresAt);
        const tier = h(
          "select",
          { class: "select reward-tier-select", "aria-label": `Рівень Premium для ${u.username}` },
          ...Object.entries(TIER_META).map(([val, meta]) =>
            h("option", { value: val, selected: (tierKey || "sakura") === val }, meta.label),
          ),
        );
        const bloom = h("input", {
          class: "textbox num reward-bloom-input",
          type: "number",
          value: "10",
          "aria-label": `Кількість пелюсток для ${u.username}`,
        });
        const openProfile = (e) => {
          e.preventDefault();
          navigate(profileRoute(u.username));
        };
        const statusEl = hasActivePremium
          ? h(
              "span",
              { class: `reward-tier-pill tier-${tierKey}` },
              tierIcon(tierKey, "sm"),
              TIER_META[tierKey].short,
              h("span", { class: "reward-tier-exp" }, `· до ${new Date(u.premiumExpiresAt).toLocaleDateString("uk-UA")}`),
            )
          : h("span", { class: "reward-status-none" }, "Без Premium");

        const revokeBtn = hasActivePremium
          ? h(
              "button",
              {
                type: "button",
                class: "btn sm subtle reward-revoke-btn",
                title: "Відкликати Premium",
                onclick: async (e) => {
                  const ok = await openConfirmDialog({
                    title: "Відкликати Premium?",
                    message: `Зняти активний ${TIER_META[tierKey].short} у @${u.username}?`,
                    confirmLabel: "Відкликати",
                    danger: true,
                  });
                  if (!ok) return;
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  try {
                    await apiRequest(`/api/admin/rewards/users/${u.id}/premium`, { method: "DELETE" });
                    showToast(`Premium відкликано у @${u.username}`, "ok");
                    load();
                  } catch (err) {
                    showToast(err.message, "err");
                    btn.disabled = false;
                  }
                },
              },
              "Зняти",
            )
          : null;

        return h(
          "article",
          { class: `reward-user${hasActivePremium ? ` is-premium tier-${tierKey}` : ""}` },
          h(
            "div",
            { class: "reward-user-head" },
            h(
              "a",
              {
                href: routeHref(profileRoute(u.username)),
                class: "reward-identity",
                title: `Відкрити профіль @${u.username}`,
                onclick: openProfile,
              },
              createRewardAvatar(u),
              h(
                "div",
                { class: "reward-identity-meta" },
                h(
                  "div",
                  { class: "reward-name-line" },
                  h("strong", { class: "reward-username truncate" }, u.username),
                  statusEl,
                ),
                h("span", { class: "reward-profile-hint" }, `@${u.username} · Профіль ↗`),
              ),
            ),
            h(
              "div",
              { class: "reward-balance", title: "Поточний баланс пелюсток" },
              h("span", { class: "reward-balance-label" }, "Баланс"),
              h("strong", { class: "reward-balance-val num" }, `🌸 ${u.blossomBalance || 0}`),
            ),
          ),
          h(
            "div",
            { class: "reward-user-bar" },
            h(
              "div",
              { class: "reward-bar-group" },
              h("span", { class: "reward-bar-label" }, "Premium:"),
              tier,
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm",
                  onclick: async (e) => {
                    const btn = e.currentTarget;
                    btn.disabled = true;
                    try {
                      await apiRequest(`/api/admin/rewards/users/${u.id}/premium`, {
                        method: "PUT",
                        body: { tier: tier.value, days: 30 },
                      });
                      showToast(`${TIER_META[tier.value]?.short || tier.value} (+30 дн.) видано @${u.username}`, "ok");
                      load();
                    } catch (err) {
                      showToast(err.message, "err");
                      btn.disabled = false;
                    }
                  },
                },
                "+30 днів",
              ),
              revokeBtn,
            ),
            h(
              "div",
              { class: "reward-bar-group" },
              h("span", { class: "reward-bar-label" }, "Пелюстки:"),
              bloom,
              h(
                "button",
                {
                  type: "button",
                  class: "btn sm accent",
                  onclick: async (e) => {
                    const amount = Number(bloom.value);
                    if (!Number.isFinite(amount) || amount === 0) {
                      showToast("Вкажіть ненульову кількість пелюсток", "err");
                      return;
                    }
                    const btn = e.currentTarget;
                    btn.disabled = true;
                    try {
                      await apiRequest(`/api/admin/rewards/users/${u.id}/blossom`, {
                        method: "POST",
                        body: { amount, reason: "Адмінське нарахування" },
                      });
                      showToast(`Баланс @${u.username} змінено (${amount > 0 ? `+${amount}` : amount} 🌸)`, "ok");
                      load();
                    } catch (err) {
                      showToast(err.message, "err");
                      btn.disabled = false;
                    }
                  },
                },
                "Нарахувати",
              ),
            ),
          ),
        );
      }));
    } catch (err) {
      showToast(err.message, "err");
    }
  };
  const promoCode = h("input", { class: "textbox", placeholder: "КОД" });
  const promoTitle = h("input", { class: "textbox", placeholder: "Назва кампанії" });
  const promoBlossom = h("input", { class: "textbox", type: "number", value: "10" });
  const create = h("button", { class: "btn accent", onclick: async () => { try { await apiRequest("/api/admin/rewards/promos", { method: "POST", body: { code: promoCode.value, title: promoTitle.value, blossomAmount: Number(promoBlossom.value) } }); showToast("Промокод створено", "ok"); } catch (e) { showToast(e.message, "err"); } } }, "Створити промокод");

  // Levels & Titles Config Panel
  const maxLevelIn = h("input", { class: "textbox num", type: "number", min: "1", max: "200", value: "50", style: { width: "100px" } });
  const titlesHost = h("div", { class: "admin-levels-list" });
  let levelTitles = [];
  const renderLevelRows = () => {
    titlesHost.replaceChildren(
      ...levelTitles.map((row, idx) =>
        h(
          "div",
          { class: "admin-level-row" },
          h("input", {
            type: "number",
            class: "textbox num",
            min: "1",
            max: "200",
            value: String(row.minLevel),
            style: { width: "84px" },
            oninput: (e) => { row.minLevel = Number(e.target.value) || 1; },
          }),
          h("input", {
            type: "text",
            class: "textbox",
            maxlength: 48,
            value: row.title,
            placeholder: "Назва титулу рівня",
            oninput: (e) => { row.title = e.target.value; },
          }),
          row.minLevel === 1 && idx === 0
            ? h("span", { class: "muted", style: { fontSize: "0.75rem", padding: "0 8px" } }, "Базовий")
            : h(
                "button",
                {
                  type: "button",
                  class: "btn sm danger",
                  onclick: () => {
                    levelTitles.splice(idx, 1);
                    renderLevelRows();
                  },
                },
                "✕",
              ),
        ),
      ),
    );
  };
  const loadLevels = async () => {
    try {
      const res = await apiRequest("/api/admin/levels-config");
      const cfg = res.config || {};
      maxLevelIn.value = String(cfg.maxLevel || 50);
      levelTitles = (cfg.titles || []).map((x) => ({ minLevel: Number(x.minLevel) || 1, title: String(x.title || "") }));
      renderLevelRows();
    } catch {}
  };
  const levelsPanel = h(
    "div",
    { class: "card rewards-panel" },
    h(
      "div",
      { class: "rewards-panel-head" },
      h(
        "div",
        null,
        h("h3", null, "Рівні та титули учасників"),
        h("p", null, "Налаштуйте максимальну кількість рівнів та назви титулів. Формула XP: замовлення +15, голос +5, етер +10, прослуховування +3, заявка +40, лайк плейлиста +10."),
      ),
      h("label", { style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "0.82rem" } }, "Макс. рівень:", maxLevelIn),
    ),
    titlesHost,
    h(
      "div",
      { class: "row-actions", style: { marginTop: "10px" } },
      h(
        "button",
        {
          type: "button",
          class: "btn sm",
          onclick: () => {
            const lastMin = levelTitles.length ? Number(levelTitles[levelTitles.length - 1].minLevel || 1) : 1;
            levelTitles.push({ minLevel: Math.min(200, lastMin + 5), title: "Новий титул" });
            renderLevelRows();
          },
        },
        "+ Додати титул",
      ),
      h(
        "button",
        {
          type: "button",
          class: "btn sm accent",
          onclick: async () => {
            try {
              const res = await apiRequest("/api/admin/levels-config", {
                method: "PUT",
                body: {
                  maxLevel: Number(maxLevelIn.value) || 50,
                  titles: levelTitles.map((r) => ({ minLevel: Number(r.minLevel) || 1, title: String(r.title || "").trim() })),
                },
              });
              const cfg = res.config || {};
              maxLevelIn.value = String(cfg.maxLevel || 50);
              levelTitles = (cfg.titles || []).map((x) => ({ minLevel: Number(x.minLevel) || 1, title: String(x.title || "") }));
              renderLevelRows();
              showToast("Налаштування рівнів збережено!", "ok");
            } catch (e) {
              showToast(e.message || "Не вдалося зберегти рівні", "err");
            }
          },
        },
        "Зберегти рівні",
      ),
    ),
  );

  search.addEventListener("input", debounce(load, 220));
  container.replaceChildren(h("section", { class: "rewards-page" }, h("header", { class: "rewards-intro" }, h("small", null, "КЕРУВАННЯ СПІЛЬНОТОЮ"), h("h2", null, "Premium і пелюстки"), h("p", null, "Керуйте рівнями учасників, їхніми голосами та промокодами.")), h("div", { class: "card rewards-panel" }, h("div", { class: "rewards-panel-head" }, h("div", null, h("h3", null, "Учасники"), h("p", null, "Видавайте Premium на 30 днів та поповнюйте баланс.")), search), list), levelsPanel, h("div", { class: "card rewards-panel" }, h("div", { class: "rewards-panel-head" }, h("div", null, h("h3", null, "Промокампанія"), h("p", null, "Створіть код для нарахування пелюсток."))), h("div", { class: "rewards-promo" }, h("label", null, "Код", promoCode), h("label", null, "Назва кампанії", promoTitle), h("label", null, "Пелюстки", promoBlossom), create))));
  load();
  loadLevels();
  return {
    destroy() {
      disposed = true;
    },
  };
}
