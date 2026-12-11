import { h } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { showToast } from "../components/toast.js";

export function mountAdminRewards(container) {
  const search = h("input", { class: "textbox", placeholder: "Пошук користувача" });
  const list = h("div", { class: "admin-stack" });
  const load = async () => {
    try {
      const data = await apiRequest(`/api/admin/rewards/users?q=${encodeURIComponent(search.value)}`);
      list.replaceChildren(...data.items.map((u) => {
        const tier = h("select", { class: "select" }, ...["sakura", "peony", "lotus"].map((x) => h("option", { value: x, selected: u.premiumTier === x }, x)));
        const bloom = h("input", { class: "textbox", type: "number", value: "10", style: { width: "90px" } });
        return h("article", { class: "reward-user" },
          h("div", { class: "reward-identity" }, h("span", { class: "reward-avatar" }, u.username.slice(0, 1).toUpperCase()), h("div", null, h("strong", null, u.username), h("div", { class: "reward-muted" }, u.premiumTier && u.premiumExpiresAt ? `${u.premiumTier} · до ${new Date(u.premiumExpiresAt).toLocaleDateString("uk-UA")}` : "Premium не активний"))),
          h("div", { class: "reward-balance" }, h("small", null, "🌸 Пелюстки"), h("strong", null, String(u.blossomBalance || 0))),
          h("div", { class: "reward-actions" }, h("div", { class: "reward-action" }, tier, h("button", { class: "btn sm", onclick: async () => { try { await apiRequest(`/api/admin/rewards/users/${u.id}/premium`, { method: "PUT", body: { tier: tier.value, days: 30 } }); load(); } catch (e) { showToast(e.message, "err"); } } }, "+30 днів")), h("div", { class: "reward-action" }, bloom, h("button", { class: "btn sm", onclick: async () => { try { await apiRequest(`/api/admin/rewards/users/${u.id}/blossom`, { method: "POST", body: { amount: Number(bloom.value), reason: "Адмінське нарахування" } }); load(); } catch (e) { showToast(e.message, "err"); } } }, "Нарахувати"))));
      }));
    } catch (err) { showToast(err.message, "err"); }
  };
  const promoCode = h("input", { class: "textbox", placeholder: "КОД" });
  const promoTitle = h("input", { class: "textbox", placeholder: "Назва кампанії" });
  const promoBlossom = h("input", { class: "textbox", type: "number", value: "10" });
  const create = h("button", { class: "btn accent", onclick: async () => { try { await apiRequest("/api/admin/rewards/promos", { method: "POST", body: { code: promoCode.value, title: promoTitle.value, blossomAmount: Number(promoBlossom.value) } }); showToast("Промокод створено", "ok"); } catch (e) { showToast(e.message, "err"); } } }, "Створити промокод");
  search.addEventListener("input", load);
  container.replaceChildren(h("section", { class: "rewards-page" }, h("header", { class: "rewards-intro" }, h("small", null, "КЕРУВАННЯ СПІЛЬНОТОЮ"), h("h2", null, "Premium і пелюстки"), h("p", null, "Керуйте рівнями учасників, їхніми голосами та промокодами.")), h("div", { class: "card rewards-panel" }, h("div", { class: "rewards-panel-head" }, h("div", null, h("h3", null, "Учасники"), h("p", null, "Видавайте Premium на 30 днів та поповнюйте баланс.")), search), list), h("div", { class: "card rewards-panel" }, h("div", { class: "rewards-panel-head" }, h("div", null, h("h3", null, "Промокампанія"), h("p", null, "Створіть код для нарахування пелюсток."))), h("div", { class: "rewards-promo" }, h("label", null, "Код", promoCode), h("label", null, "Назва кампанії", promoTitle), h("label", null, "Пелюстки", promoBlossom), create))));
  load();
  return { destroy() {} };
}
