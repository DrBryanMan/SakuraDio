/** Participant Profile view (/profile and /u/:username): Live WS Presence, Active Order, Recent Orders, Favorites, Achievements. */

import { createPosterEl, fmtRelativeTime, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { mediaUrl } from "../core/config.js";
import { getBlossomTierMeta, getServerNowMs, store, subscribe } from "../core/store.js";
import { apiRequest, fetchSession, logoutAccount } from "../core/api.js";
import {
  getTrackAnimeOriginalTitle,
  groupAndSortFavorites,
  normalizeQuery,
} from "../core/catalog-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { navigate, playlistRoute, profileRoute } from "../core/router.js";
import { openFluentDialog } from "../components/dialog.js";
import {
  openAuthDialog,
  startHikkaOAuthRedirect,
} from "../components/auth-dialog.js";
import { renderAnimeLink, renderAnimeTrackCards, renderMetaLinks, tickCooldownBadges } from "../components/anime-cards.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { openPlaylistFormDialog } from "../components/playlist-picker.js";
import {
  renderAchievementsComingSoon,
  renderAchievementsSection,
} from "../components/achievement-card.js";
import { showToast } from "../components/toast.js";
import {
  createPlaylistCardEl,
  LS_PLAYLISTS_VIEW_MODE,
} from "./playlists.js";
import {
  createViewModeSwitcher,
  loadViewMode,
  saveViewMode,
} from "../components/view-mode-switcher.js";

function typeChipClass(type) {
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

function presenceInfo(user) {
  if (user.presence === "listening") {
    return { cls: "is-listening", label: "Слухає етер" };
  }
  if (user.presence === "online") {
    return { cls: "is-online", label: "Онлайн" };
  }
  const seen = user.lastSeenAt ? ` · був(ла) ${fmtRelativeTime(user.lastSeenAt)}` : "";
  return { cls: "is-offline", label: `Офлайн${seen}` };
}

function openEditProfileDialog(user, onSaved) {
  let chosenSource = user.hasHikka ? user.nickSource || "custom" : "custom";

  const nickInput = h("input", {
    type: "text",
    class: "textbox",
    value: user.customUsername || user.username || "",
    minlength: 2,
    maxlength: 30,
  });
  const loginInput = h("input", {
    type: "text",
    class: "textbox",
    value: store.session.user?.login || user.username || "",
    minlength: 3,
    maxlength: 40,
    placeholder: "Логін для входу за паролем",
  });
  const avatarUrlInput = h("input", {
    type: "text",
    class: "textbox",
    value: user.avatar || "",
    placeholder: "https://... або завантажте файл нижче",
  });
  const avatarFileInput = h("input", { type: "file", accept: "image/*" });
  const curPassInput = h("input", {
    type: "password",
    class: "textbox",
    autocomplete: "current-password",
    placeholder: "Поточний пароль",
  });
  const newPassInput = h("input", {
    type: "password",
    class: "textbox",
    autocomplete: "new-password",
    placeholder: user.hasPassword ? "Новий пароль (мін. 6 символів)" : "Задати пароль (мін. 6 символів)",
  });

  const nickField = h("div", { class: "field" }, h("label", { class: "req" }, "Власний нікнейм"), nickInput);
  const hikkaSrcBtn = h("button", { type: "button", role: "radio" }, `Hikka (@${user.hikkaUsername || ""})`);
  const customSrcBtn = h("button", { type: "button", role: "radio" }, "Власний нік");

  const syncNickField = () => {
    hikkaSrcBtn.setAttribute("aria-checked", String(chosenSource === "hikka"));
    customSrcBtn.setAttribute("aria-checked", String(chosenSource === "custom"));
    nickField.hidden = user.hasHikka && chosenSource === "hikka";
    nickInput.required = !nickField.hidden;
  };
  hikkaSrcBtn.addEventListener("click", () => {
    chosenSource = "hikka";
    syncNickField();
  });
  customSrcBtn.addEventListener("click", () => {
    chosenSource = "custom";
    syncNickField();
  });
  syncNickField();

  let dlg;
  const save = async (e) => {
    e?.preventDefault();
    try {
      const f = avatarFileInput.files?.[0];
      let res;
      if (f) {
        const fd = new FormData();
        fd.append("nickSource", chosenSource);
        if (chosenSource === "custom") fd.append("username", nickInput.value.trim());
        if (loginInput.value.trim()) fd.append("login", loginInput.value.trim());
        fd.append("avatarFile", f);
        if (newPassInput.value) {
          if (curPassInput.value) fd.append("currentPassword", curPassInput.value);
          fd.append("newPassword", newPassInput.value);
        }
        res = await apiRequest("/api/me/profile", { method: "PUT", body: fd });
      } else {
        const body = {
          nickSource: chosenSource,
          avatar: avatarUrlInput.value.trim(),
        };
        if (chosenSource === "custom") body.username = nickInput.value.trim();
        if (loginInput.value.trim() && (newPassInput.value || loginInput.value.trim() !== (store.session.user?.login || ""))) {
          body.login = loginInput.value.trim();
        }
        if (newPassInput.value) {
          body.currentPassword = curPassInput.value;
          body.newPassword = newPassInput.value;
        }
        res = await apiRequest("/api/me/profile", { method: "PUT", body });
      }
      showToast("Профіль оновлено!", "ok");
      await fetchSession();
      dlg.close("saved");
      if (typeof onSaved === "function") onSaved(res.user);
    } catch (err) {
      showToast(err.message || "Не вдалося зберегти профіль", "err");
    }
  };

  const form = h(
    "form",
    { style: { display: "grid", gap: "12px" }, onsubmit: save },
    user.hasHikka
      ? h(
          "div",
          { class: "field" },
          h("label", null, "Джерело нікнейму"),
          h("div", { class: "segmented", role: "radiogroup", style: { justifySelf: "start" } }, hikkaSrcBtn, customSrcBtn),
        )
      : null,
    nickField,
    h("div", { class: "field" }, h("label", null, "Аватар (URL)"), avatarUrlInput),
    h("div", { class: "field" }, h("label", null, "Або завантажити новий аватар"), avatarFileInput),
    h("div", { class: "field" }, h("label", null, user.hasPassword ? "Логін для входу" : "Логін (для входу за паролем)"), loginInput),
    user.hasPassword
      ? h("div", { class: "field" }, h("label", null, "Поточний пароль (лише для зміни пароля)"), curPassInput)
      : null,
    h(
      "div",
      { class: "field" },
      h("label", null, user.hasPassword ? "Новий пароль (необов'язково)" : "Створити пароль (необов'язково)"),
      newPassInput,
    ),
  );

  dlg = openFluentDialog({
    title: "Редагувати профіль",
    subtitle: "Зміни одразу відобразяться в етері, черзі та на вашій сторінці",
    body: [form],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, t.common.cancel),
      h("button", { type: "button", class: "btn accent", onclick: save }, t.common.save),
    ],
  });
}

export function mountProfileView(container, routeUsername = null) {
  let activeTab = "overview"; // overview | favorites | playlists | achievements
  let achievementsFilter = "all"; // all | unlocked | in_progress | locked
  let topStatsTab = "tracks"; // tracks | animes
  let recentActivityTab = "orders"; // orders | votes
  let favFilter = "";
  let favSort = "date"; // date | alpha
  let favListHost = null;
  let favMetaEl = null;
  let profileData = null;
  let loadError = "";
  let loading = true;
  let disposed = false;

  const resolveUsername = () => routeUsername || store.session.user?.username || null;

  const fetchProfile = async ({ silent = false } = {}) => {
    const uname = resolveUsername();
    if (!uname) {
      loading = false;
      profileData = null;
      render();
      return;
    }
    if (!silent) {
      loading = true;
      loadError = "";
      render();
    }
    try {
      const data = await apiRequest(`/api/users/${encodeURIComponent(uname)}`);
      if (disposed) return;
      profileData = data;
      loadError = "";
    } catch (err) {
      if (disposed) return;
      loadError = err.message || "Не вдалося завантажити профіль";
      profileData = null;
    } finally {
      if (!disposed) {
        loading = false;
        render();
      }
    }
  };

  const renderActiveOrderBanner = (order) => {
    if (!order) return null;
    const isPlaying = order.status === "playing";
    const statusText = isPlaying
      ? "Зараз грає в етері"
      : `У черзі #${order.position} · голосів: ${order.votesCount}`;
    const dedParts = [];
    if (order.target) dedParts.push(`Для ${order.target}`);
    if (order.message) dedParts.push(order.message);

    return h(
      "section",
      { class: `card active-order-banner${isPlaying ? " is-playing" : ""}` },
      h(
        "div",
        { class: "active-order-head" },
        h(
          "span",
          { class: `badge ${isPlaying ? "solid" : "accent"}` },
          icon(isPlaying ? "radio" : "queue", "sm"),
          statusText,
        ),
        order.typeLabel ? h("span", { class: "type-chip op" }, order.typeLabel) : null,
      ),
      h(
        "div",
        { class: "active-order-body" },
        createPosterEl(order.animePoster, order.animeTitle, "thumb poster"),
        h(
          "div",
          { class: "row-main" },
          h("strong", null, order.title),
          h("small", null, renderMetaLinks(order)),
          dedParts.length ? h("div", { class: "queue-note" }, dedParts.join(" — ")) : null,
        ),
        h(
          "button",
          { type: "button", class: "btn sm", onclick: () => navigate("/") },
          "До етеру",
        ),
      ),
    );
  };

  const renderOverviewTab = () => {
    const orders = (profileData.recentOrders || []).slice(0, 10);
    const votes = (profileData.recentVotes || []).slice(0, 10);
    const directOrdersCount = profileData.stats?.directOrdersCount ?? orders.length;
    const votesCount = profileData.stats?.votesCount ?? votes.length;
    const topTracks = profileData.topOrderedTracks || [];
    const topAnimes = profileData.topOrderedAnimes || [];
    const uniqueTracksCount = profileData.stats?.uniqueTracksCount ?? topTracks.length;
    const uniqueAnimesCount = profileData.stats?.uniqueAnimesCount ?? topAnimes.length;
    const activeBanner = renderActiveOrderBanner(profileData.activeOrder);

    let topTracksCard = null;
    if (topTracks.length || topAnimes.length) {
      const topListHost = h("div", { role: "tabpanel" });
      const renderTopStatsList = () => {
        const isTracks = topStatsTab === "tracks";
        const items = isTracks ? topTracks : topAnimes;
        if (!items.length) {
          topListHost.replaceChildren(
            h(
              "div",
              { class: "empty" },
              icon("trophy"),
              h("p", null, isTracks ? "Топ треків поки порожній" : "Топ тайтлів поки порожній"),
            ),
          );
          return;
        }
        topListHost.replaceChildren(
          h(
            "div",
            { class: "activity-list" },
            ...items.map((item, idx) => {
              const rankCls = `rank-badge num${idx === 0 ? " is-gold" : idx === 1 ? " is-silver" : idx === 2 ? " is-bronze" : ""}`;
              if (isTracks) {
                return h(
                  "div",
                  { class: "list-row" },
                  h("span", { class: rankCls }, `#${idx + 1}`),
                  createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
                  h(
                    "div",
                    { class: "row-main" },
                    h("strong", { title: item.title }, item.title),
                    h("small", null, renderMetaLinks(item)),
                  ),
                  h(
                    "div",
                    { class: "side-meta" },
                    h(
                      "span",
                      { class: "badge accent num", title: `Замовлень і голосів: ${item.ordersCount}` },
                      `${item.ordersCount}×`,
                    ),
                  ),
                );
              }
              const subParts = [];
              const origTitle = getTrackAnimeOriginalTitle(item, getAnimeTitleLang());
              if (origTitle && origTitle !== item.animeTitle) {
                subParts.push(origTitle);
              }
              if (item.uniqueTracksCount > 0) {
                subParts.push(`Треків: ${item.uniqueTracksCount}`);
              }
              return h(
                "div",
                { class: "list-row" },
                h("span", { class: rankCls }, `#${idx + 1}`),
                createPosterEl(item.animePoster, item.animeTitle, "thumb poster"),
                h(
                  "div",
                  { class: "row-main" },
                  h("strong", { title: item.animeTitle }, renderAnimeLink(item.animeTitle || "Без тайтлу")),
                  subParts.length ? h("small", { title: subParts.join(" · ") }, subParts.join(" · ")) : null,
                ),
                h(
                  "div",
                  { class: "side-meta" },
                  h(
                    "span",
                    { class: "badge accent num", title: `Замовлень і голосів: ${item.ordersCount}` },
                    `${item.ordersCount}×`,
                  ),
                ),
              );
            }),
          ),
        );
      };

      const topTabs = [
        { id: "tracks", label: "Треки", count: uniqueTracksCount },
        { id: "animes", label: "Тайтли", count: uniqueAnimesCount },
      ];
      const topTabBtns = topTabs.map((tb) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(topStatsTab === tb.id),
            onclick: () => {
              if (topStatsTab === tb.id) return;
              topStatsTab = tb.id;
              topTabBtns.forEach((btn, idx) =>
                btn.setAttribute("aria-selected", String(topTabs[idx].id === topStatsTab)),
              );
              renderTopStatsList();
            },
          },
          tb.label,
          h("span", { class: "count" }, String(tb.count)),
        ),
      );

      renderTopStatsList();

      topTracksCard = h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", null, icon("trophy"), "Найчастіше замовлені"),
          h(
            "div",
            { class: "selector-bar", role: "tablist", "aria-label": "Найчастіше замовлені" },
            ...topTabBtns,
          ),
        ),
        topListHost,
      );
    }

    const recentListHost = h("div", { role: "tabpanel" });
    const renderRecentActivityList = () => {
      const isOrders = recentActivityTab === "orders";
      const items = isOrders ? orders : votes;
      if (!items.length) {
        recentListHost.replaceChildren(
          h(
            "div",
            { class: "empty" },
            icon("history"),
            h("p", null, isOrders ? "Замовлень ще немає" : "Голосів підтримки ще немає"),
          ),
        );
        return;
      }
      recentListHost.replaceChildren(
        h(
          "div",
          { class: "activity-list" },
          ...items.map((ord) => {
            const dedParts = [];
            if (ord.target) dedParts.push(`Для ${ord.target}`);
            if (ord.message) dedParts.push(ord.message);
            return h(
              "div",
              { class: "list-row" },
              createPosterEl(ord.animePoster, ord.animeTitle, "thumb poster"),
              h(
                "div",
                { class: "row-main" },
                h("strong", null, ord.title),
                h("small", null, renderMetaLinks(ord)),
                dedParts.length ? h("div", { class: "queue-note" }, dedParts.join(" — ")) : null,
              ),
              h(
                "div",
                { class: "side-meta" },
                h("span", { class: "time" }, fmtRelativeTime(ord.requestedAt)),
              ),
            );
          }),
        ),
      );
    };

    const activityTabs = [
      { id: "orders", label: "Замовлення", count: directOrdersCount },
      { id: "votes", label: "Голоси", count: votesCount },
    ];
    const activityTabBtns = activityTabs.map((tb) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": String(recentActivityTab === tb.id),
          onclick: () => {
            if (recentActivityTab === tb.id) return;
            recentActivityTab = tb.id;
            activityTabBtns.forEach((btn, idx) =>
              btn.setAttribute("aria-selected", String(activityTabs[idx].id === recentActivityTab)),
            );
            renderRecentActivityList();
          },
        },
        tb.label,
        h("span", { class: "count" }, String(tb.count)),
      ),
    );

    renderRecentActivityList();

    const recentCard = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", null, icon("history"), "Останні голоси та замовлення"),
        h(
          "div",
          { class: "selector-bar", role: "tablist", "aria-label": "Останні голоси та замовлення" },
          ...activityTabBtns,
        ),
      ),
      recentListHost,
    );

    const overviewContent = topTracksCard
      ? h("div", { class: "profile-overview-grid" }, topTracksCard, recentCard)
      : recentCard;

    const ownUser = store.session.user && profileData.user?.id === store.session.user.id;
    const signedUser = store.session.user;
    const expiresAt = Number(signedUser?.premiumExpiresAt || 0);
    const activeTierMeta = expiresAt > getServerNowMs() ? getBlossomTierMeta(signedUser?.premiumTier) : null;
    const adminAccess = Boolean(store.session.isAdmin || signedUser?.isAdmin || signedUser?.role === "admin");
    const rewardsCards = ownUser
      ? h("div", { class: "profile-rewards-grid" }, h("section", { class: "card profile-blossom-card" },
          h("div", { class: "profile-blossom-icon", "aria-hidden": "true" }, "🌸"),
          h("div", { class: "profile-blossom-copy" }, h("h2", null, "Пелюстки"), h("p", null, "Запрошуйте друзів і отримуйте пелюстки разом."), h("button", { type: "button", class: "btn sm", onclick: () => navigate("/premium") }, "Запросити друзів")),
          h("div", { class: "profile-blossom-balance" }, h("strong", null, String(signedUser.blossomBalance ?? 0)), h("span", null, "доступно"))),
        h("section", { class: "card profile-blossom-card profile-premium-card" },
          h("div", { class: "profile-blossom-icon profile-premium-icon", "aria-hidden": "true" }, activeTierMeta ? activeTierMeta.icon : icon("star")),
          h("div", { class: "profile-blossom-copy" }, h("h2", null, activeTierMeta ? `Blossom · ${activeTierMeta.name}` : "Blossom"),
            h("p", null, activeTierMeta ? `Активний до ${new Date(expiresAt).toLocaleDateString("uk-UA")}` : adminAccess ? "Доступ адміністратора активний" : "Розквітни на повну — активуйте Blossom за пелюстки."),
            h("button", { type: "button", class: "btn sm", onclick: () => navigate("/premium") }, activeTierMeta || adminAccess ? "Про Blossom" : "Переглянути Blossom"))))
      : null;
    return h("div", { class: "profile-tab-stack" }, rewardsCards, activeBanner, overviewContent);
  };

  const renderFavoritesListOnly = () => {
    if (!favListHost || !profileData) return;
    const allFavs = profileData.favorites || [];
    const needle = normalizeQuery(favFilter);
    const filtered = needle
      ? allFavs.filter(
          (tr) =>
            normalizeQuery(tr.title).includes(needle) ||
            normalizeQuery(tr.artistDisplay).includes(needle) ||
            normalizeQuery(tr.animeTitle).includes(needle) ||
            normalizeQuery(tr.animeOriginalTitle).includes(needle) ||
            normalizeQuery(tr.animeTitleJa).includes(needle),
        )
      : allFavs;

    const groups = groupAndSortFavorites(filtered, favSort);
    if (favMetaEl) {
      favMetaEl.textContent = `Тайтлів: ${groups.length} · Треків: ${filtered.length}`;
    }

    if (!groups.length) {
      favListHost.replaceChildren(
        h(
          "div",
          { class: "empty" },
          icon("heart"),
          h("p", null, allFavs.length ? "Нічого не знайдено за фільтром" : "У списку «Обране» ще немає треків"),
        ),
      );
      return;
    }

    favListHost.replaceChildren(
      renderAnimeTrackCards(groups, { nowMs: getServerNowMs(), showArtist: true }),
    );
  };

  const renderFavoritesTab = () => {
    const allFavs = profileData.favorites || [];
    const isOwnProfile = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    favMetaEl = h("span", { class: "fav-summary-meta num" });
    favListHost = h("div", { class: "fav-list-host" });

    const sortOptions = [
      { id: "date", label: "За датою" },
      { id: "alpha", label: "За алфавітом" },
    ];
    const sortBtns = sortOptions.map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(favSort === opt.id),
          onclick: () => {
            favSort = opt.id;
            sortBtns.forEach((btn, idx) =>
              btn.setAttribute("aria-checked", String(sortOptions[idx].id === favSort)),
            );
            renderFavoritesListOnly();
          },
        },
        opt.label,
      ),
    );

    const searchIn = h("input", {
      type: "search",
      class: "textbox",
      value: favFilter,
      placeholder: "Фільтр в обраному…",
      "aria-label": "Фільтр в обраному",
      oninput: (e) => {
        favFilter = e.target.value;
        renderFavoritesListOnly();
      },
    });

    const sectionEl = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head fav-card-head" },
        h(
          "div",
          { class: "fav-head-title" },
          h("h2", null, icon("heartFilled"), "Обране"),
          favMetaEl,
        ),
        allFavs.length > 0
          ? h(
              "div",
              { class: "fav-controls" },
              isOwnProfile
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn sm",
                      title: "Створити новий плейлист з усіх треків в «Обраному»",
                      onclick: () =>
                        openPlaylistFormDialog({
                          fromFavorites: true,
                          onSaved: (created) => {
                            if (created?.id) navigate(playlistRoute(created.id));
                          },
                        }),
                    },
                    icon("playlistAdd", "sm"),
                    "У плейлист",
                  )
                : null,
              h("div", { class: "segmented", role: "radiogroup", "aria-label": "Сортування обраного" }, ...sortBtns),
              h("div", { class: "textbox-wrap fav-search-wrap" }, searchIn, icon("search")),
            )
          : null,
      ),
      favListHost,
    );

    renderFavoritesListOnly();
    return sectionEl;
  };

  const renderPlaylistsTab = () => {
    const pls = profileData.playlists || [];
    const isOwnProfile = Boolean(store.session.user && profileData?.user?.id === store.session.user.id);
    const hasFavs = (profileData.favorites || []).length > 0;

    return h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head fav-card-head" },
        h(
          "div",
          { class: "fav-head-title" },
          h("h2", null, icon("playlist"), "Плейлисти"),
          h("span", { class: "fav-summary-meta num" }, `Всього: ${pls.length}`),
        ),
        isOwnProfile
          ? h(
              "div",
              { class: "row-actions" },
              hasFavs
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn sm",
                      onclick: () =>
                        openPlaylistFormDialog({
                          fromFavorites: true,
                          onSaved: (created) => {
                            if (created?.id) navigate(playlistRoute(created.id));
                            else fetchProfile({ silent: true });
                          },
                        }),
                    },
                    icon("heartFilled", "sm"),
                    "З «Обраного»",
                  )
                : null,
              h(
                "button",
                {
                  type: "button",
                  class: "btn accent cta sm",
                  onclick: () =>
                    openPlaylistFormDialog({
                      onSaved: (created) => {
                        if (created?.id) navigate(playlistRoute(created.id));
                        else fetchProfile({ silent: true });
                      },
                    }),
                },
                icon("playlistCreate", "sm"),
                "Створити плейлист",
              ),
            )
          : null,
      ),
      pls.length
        ? (() => {
            let plViewMode = loadViewMode(LS_PLAYLISTS_VIEW_MODE, "compact");
            const gridHost = h("div");
            const renderProfilePlaylistsGrid = () => {
              gridHost.replaceChildren(
                h(
                  "div",
                  { class: `pl-grid is-view-${plViewMode}` },
                  ...pls.map((pl) =>
                    createPlaylistCardEl(pl, {
                      viewMode: plViewMode,
                      onChanged: () => fetchProfile({ silent: true }),
                    }),
                  ),
                ),
              );
            };
            const switcher = createViewModeSwitcher({
              value: plViewMode,
              ariaLabel: "Вигляд плейлистів",
              onChange: (nextMode) => {
                plViewMode = nextMode;
                saveViewMode(LS_PLAYLISTS_VIEW_MODE, nextMode);
                renderProfilePlaylistsGrid();
              },
            });
            renderProfilePlaylistsGrid();
            return h(
              "div",
              { class: "profile-pl-wrap" },
              h("div", { class: "profile-pl-bar" }, switcher.el),
              gridHost,
            );
          })()
        : h(
            "div",
            { class: "empty", style: { padding: "40px 20px" } },
            icon("playlist"),
            h(
              "p",
              null,
              isOwnProfile
                ? "У вас ще немає плейлистів. Створіть добірку улюблених треків!"
                : "У цього учасника ще немає публічних плейлистів",
            ),
          ),
    );
  };

  const renderAchievementsTab = () => {
    const achievements = Array.isArray(profileData?.achievements) ? profileData.achievements : [];
    if (achievements.length > 0) {
      return renderAchievementsSection(achievements, {
        initialFilter: achievementsFilter,
        onFilterChange: (next) => {
          achievementsFilter = next;
        },
      });
    }
    return renderAchievementsComingSoon();
  };

  const render = () => {
    favListHost = null;
    favMetaEl = null;
    const uname = resolveUsername();
    if (!uname) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty", style: { padding: "48px 20px" } },
          icon("person"),
          h("h1", { style: { font: "var(--t-subtitle)", color: "var(--text-1)" } }, "Увійдіть у профіль учасника"),
          h(
            "p",
            { style: { maxWidth: "440px" } },
            "Створіть локальний профіль або увійдіть через Hikka, щоб зберігати «Обране», закріпити свій нікнейм та бачити історію замовлень.",
          ),
          h(
            "div",
            { class: "row-actions", style: { marginTop: "8px" } },
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () =>
                  openAuthDialog({
                    initialTab: "login",
                    onSuccess: () => fetchProfile(),
                  }),
              },
              icon("person", "sm"),
              "Увійти / Реєстрація",
            ),
            h(
              "button",
              { type: "button", class: "btn", onclick: () => startHikkaOAuthRedirect() },
              hikkaIcon("sm"),
              "Увійти через Hikka",
            ),
          ),
        ),
      );
      return;
    }

    if (loading && !profileData) {
      container.replaceChildren(h("div", { class: "card empty" }, h("p", null, "Завантаження профілю…")));
      return;
    }

    if (loadError || !profileData) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty" },
          icon("person"),
          h("h2", null, loadError || "Профіль не знайдено"),
          h("button", { type: "button", class: "btn", onclick: () => navigate("/") }, "На головну"),
        ),
      );
      return;
    }

    const user = profileData.user;
    const isOwn = Boolean(store.session.user && store.session.user.id === user.id);
    const pres = presenceInfo(user);

    const avatarEl = user.avatar
      ? h("div", { class: "profile-avatar" }, h("img", { src: mediaUrl(user.avatar), alt: user.username }))
      : h("div", { class: "profile-avatar" }, (user.username || "?").slice(0, 1).toUpperCase());

    const coverStyle = user.cover
      ? { backgroundImage: `url("${mediaUrl(user.cover)}")` }
      : undefined;

    const ownerButtons = isOwn
      ? h(
          "div",
          { class: "profile-actions" },
          h(
            "button",
            {
              type: "button",
              class: "btn",
              onclick: () =>
                openEditProfileDialog(user, (updated) => {
                  if (routeUsername && updated?.username && updated.username !== routeUsername) {
                    navigate(profileRoute(updated.username), { replace: true });
                  } else {
                    fetchProfile();
                  }
                }),
            },
            icon("edit", "sm"),
            "Редагувати",
          ),
          !user.hasHikka
            ? h(
                "button",
                { type: "button", class: "btn", onclick: () => startHikkaOAuthRedirect() },
                hikkaIcon("sm"),
                "Прив'язати Hikka",
              )
            : null,
          h(
            "button",
            {
              type: "button",
              class: "btn danger",
              onclick: async () => {
                await logoutAccount();
                showToast("Ви вийшли з профілю", "info");
                navigate("/");
              },
            },
            "Вийти",
          ),
        )
      : null;

    const stats = profileData.stats || {};
    const statsStrip = h(
      "div",
      { class: "profile-stats-strip", title: "Статистика голосів у черзі, відтворень та прослуховувань (без рандомних треків)" },
      h(
        "div",
        { class: "profile-stat-item is-primary", title: "Усі замовлення та голоси підтримки в черзі" },
        h("span", { class: "profile-stat-val num" }, String(stats.ordersCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "Голосів у черзі"),
      ),
      h(
        "div",
        { class: "profile-stat-item", title: "Скільки разів ваші замовлення реально запустилися в етері" },
        h("span", { class: "profile-stat-val num" }, String(stats.playedOrdersCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "Прозвучало в етері"),
      ),
      h(
        "div",
        { class: "profile-stat-item", title: "Скільки замовлених (не рандомних) треків ви прослухали з увімкненим плеєром" },
        h("span", { class: "profile-stat-val num" }, String(stats.listensCount ?? 0)),
        h("span", { class: "profile-stat-lbl" }, "Прослуховувань"),
      ),
      h(
        "div",
        { class: "profile-stat-item" },
        h("span", { class: "profile-stat-val num" }, String(stats.favoritesCount ?? (profileData.favorites || []).length)),
        h("span", { class: "profile-stat-lbl" }, "В обраному"),
      ),
    );

    const achievementsCount = Number(stats.achievementsCount ?? 0);
    const tabs = [
      { id: "overview", label: "Огляд", count: null },
      { id: "favorites", label: "Обране", count: (profileData.favorites || []).length },
      { id: "playlists", label: "Плейлисти", count: (profileData.playlists || []).length },
      { id: "achievements", label: "Досягнення", count: achievementsCount > 0 ? achievementsCount : null },
    ];

    const bodyContent =
      activeTab === "overview"
        ? renderOverviewTab()
        : activeTab === "favorites"
        ? renderFavoritesTab()
        : activeTab === "playlists"
        ? renderPlaylistsTab()
        : renderAchievementsTab();

    container.replaceChildren(
      h(
        "section",
        { class: "card profile-hero" },
        h("div", { class: `profile-cover${user.cover ? " has-img" : ""}`, style: coverStyle }),
        h(
          "div",
          { class: "profile-hero-body" },
          avatarEl,
          h(
            "div",
            { class: "profile-hero-info" },
            h(
              "div",
              { class: "profile-name-row" },
              h("h1", null, user.username),
              user.isAdmin ? h("span", { class: "badge accent" }, icon("shield", "sm"), "Адмін") : h("span", { class: "badge" }, "Учасник"),
              (() => {
                const tm = getBlossomTierMeta(user.premiumTier);
                return tm
                  ? h("span", { class: "badge accent blossom-tier-badge", title: `Blossom · ${tm.name}` }, tm.label)
                  : null;
              })(),
              user.hasHikka
                ? h(
                    "a",
                    {
                      class: "badge hikka-badge",
                      href: `https://hikka.io/u/${encodeURIComponent(user.hikkaUsername || "")}`,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      title: `Профіль на Hikka (@${user.hikkaUsername || ""})`,
                    },
                    hikkaIcon("sm"),
                    h("span", null, `Hikka · ${user.hikkaUsername}`),
                  )
                : null,
            ),
            h(
              "div",
              { class: "profile-presence-row" },
              h("span", { class: `presence-pill ${pres.cls}` }, h("span", { class: "presence-dot" }), pres.label),
            ),
          ),
          ownerButtons,
        ),
        statsStrip,
        h(
          "div",
          { class: "profile-tabs-bar" },
          h(
            "div",
            { class: "selector-bar", role: "tablist" },
            ...tabs.map((tb) =>
              h(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": String(activeTab === tb.id),
                  onclick: () => {
                    activeTab = tb.id;
                    render();
                    if (tb.id === "overview") fetchProfile({ silent: true });
                  },
                },
                tb.label,
                tb.count !== null ? h("span", { class: "count" }, String(tb.count)) : null,
              ),
            ),
          ),
        ),
      ),
      bodyContent,
    );
  };

  const unsubs = [
    subscribe("presence", (msg) => {
      if (profileData?.user && msg?.userId === profileData.user.id) {
        profileData.user.presence = msg.presence;
        if (msg.lastSeenAt) profileData.user.lastSeenAt = msg.lastSeenAt;
        render();
      }
    }),
    subscribe("radio", () => {
      if (!profileData) return;
      if (activeTab === "favorites" && favListHost) {
        renderFavoritesListOnly();
      } else {
        fetchProfile({ silent: true });
      }
    }),
    subscribe("favorites", () => {
      if (profileData) fetchProfile({ silent: true });
    }),
    subscribe("playlists", () => {
      if (profileData) fetchProfile({ silent: true });
    }),
    subscribe("session", () => {
      if (!routeUsername) fetchProfile();
      else render();
    }),
  ];

  const cdTimer = setInterval(() => {
    if (activeTab !== "favorites" || !favListHost) return;
    tickCooldownBadges(favListHost, renderFavoritesListOnly);
  }, 1000);

  fetchProfile();
  return () => {
    disposed = true;
    clearInterval(cdTimer);
    unsubs.forEach((fn) => fn());
  };
}
