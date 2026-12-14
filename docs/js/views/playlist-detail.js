/** Playlist Detail view (/playlists/:id): Hero, Random Order, Reorder, Bulk Add, Clone, Like, Share to Chat, Admin Broadcast. */

import { createPosterEl, fmtDuration, h, icon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import {
  clonePlaylistApi,
  deletePlaylistApi,
  fetchPlaylistDetailApi,
  removeTrackFromPlaylistApi,
  reorderPlaylistTracksApi,
  setActiveBroadcastPlaylistApi,
  togglePlaylistLikeApi,
} from "../core/api.js";
import { getTrackAvailability, groupTracksByAnime } from "../core/catalog-logic.js";
import {
  filterPlaylistTracks,
  formatTotalDuration,
  moveArrayItem,
  pickRandomAvailablePlaylistTrack,
} from "../core/playlist-logic.js";
import { getServerNowMs, hasPersonalStreamAccess, isPlaylistLiked, store, subscribe } from "../core/store.js";
import { playPersonalPlaylist } from "../core/audio.js";
import { navigate, playlistRoute } from "../core/router.js";
import { createFavoriteButton, createUserMentionEl, openAuthDialog } from "../components/auth-dialog.js";
import { openConfirmDialog } from "../components/dialog.js";
import { openOrderDialog, quickOrderTrack } from "../components/order-dialog.js";
import {
  availabilityReason,
  createPersonalTrackActions,
  renderAnimeTrackCards,
  renderMetaLinks,
  renderTrackStatusBadge,
  tickCooldownBadges,
  typeChipClass,
} from "../components/anime-cards.js";
import {
  copyPlaylistLink,
  createPlaylistAddButton,
  createPlaylistCoverEl,
  openAddTracksToPlaylistDialog,
  openBroadcastPlaylistDialog,
  openPlaylistFormDialog,
  openSharePlaylistToChatDialog,
} from "../components/playlist-picker.js";
import { showToast } from "../components/toast.js";

export function mountPlaylistDetailView(container, playlistId) {
  let playlist = null;
  let loading = true;
  let loadError = "";
  let filterText = "";
  let viewMode = "list"; // list | anime
  let reordering = false;
  let disposed = false;

  const listHost = h("div", { class: "pl-detail-list-host" });

  const fetchDetail = async ({ silent = false } = {}) => {
    if (!playlistId) {
      loading = false;
      loadError = "Плейлист не знайдено";
      render();
      return;
    }
    if (!silent) {
      loading = true;
      loadError = "";
      render();
    }
    try {
      const res = await fetchPlaylistDetailApi(playlistId);
      if (disposed) return;
      playlist = res?.item || null;
      loadError = playlist ? "" : "Плейлист не знайдено";
    } catch (err) {
      if (disposed) return;
      loadError = err.message || "Не вдалося завантажити плейлист";
      playlist = null;
    } finally {
      if (!disposed) {
        loading = false;
        render();
      }
    }
  };

  const handleOrderRandom = () => {
    if (!playlist?.tracks?.length) {
      showToast("У цьому плейлисті ще немає треків", "info");
      return;
    }
    const { track } = pickRandomAvailablePlaylistTrack(playlist.tracks, store.radio, getServerNowMs());
    if (!track) {
      showToast("Зараз немає доступних для замовлення треків у цьому плейлисті (кулдаун, черга або у вас вже є голос)", "info", 4200);
      return;
    }
    quickOrderTrack(track);
  };

  const handleMoveTrack = async (index, delta) => {
    if (!playlist || reordering) return;
    const tracks = playlist.tracks || [];
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= tracks.length) return;

    const nextTracks = moveArrayItem(tracks, index, targetIdx);
    const prevTracks = playlist.tracks;
    playlist = { ...playlist, tracks: nextTracks };
    renderTracksOnly();

    reordering = true;
    try {
      const res = await reorderPlaylistTracksApi(
        playlist.id,
        nextTracks.map((tr) => tr.id),
      );
      if (res?.item) playlist = res.item;
    } catch (err) {
      playlist = { ...playlist, tracks: prevTracks };
      showToast(err.message || "Не вдалося змінити порядок треків", "err");
    } finally {
      reordering = false;
      renderTracksOnly();
    }
  };

  const handleRemoveTrack = async (track) => {
    if (!playlist?.id || !track?.id) return;
    try {
      const res = await removeTrackFromPlaylistApi(playlist.id, track.id);
      if (res?.item) playlist = res.item;
      showToast(`Прибрано «${track.title}» із плейлиста`, "info");
      render();
    } catch (err) {
      showToast(err.message || "Не вдалося прибрати трек", "err");
    }
  };

  const renderTrackRow = (tr, idx, totalFiltered, nowMs) => {
    const avail = getTrackAvailability(tr, store.radio, nowMs);
    const reasonText = availabilityReason(avail.status);
    const isPlaying = avail.status === "playing";
    const isPlayed = avail.status === "cooldown";
    const canReorder = Boolean(playlist?.canEdit && !filterText.trim());

    return h(
      "div",
      {
        class: `list-row pl-track-row${isPlaying ? " is-current" : ""}${isPlayed ? " is-played-cooldown" : ""}${
          !avail.canOrder && !isPlaying ? " is-dim" : ""
        }`,
        onclick: (e) => {
          if (!avail.canOrder) return;
          if (e.target instanceof Element && e.target.closest("a, button")) return;
          quickOrderTrack(tr);
        },
      },
      h("span", { class: "pl-track-num num" }, String(idx + 1)),
      createPosterEl(tr.animePoster, tr.animeTitle, "thumb poster"),
      h(
        "div",
        { class: "catalog-track-main-wrap" },
        h(
          "button",
          {
            type: "button",
            class: "catalog-track-trigger",
            disabled: !avail.canOrder,
            title: reasonText,
            onclick: () => quickOrderTrack(tr),
          },
          h(
            "span",
            { class: "row-main" },
            h("strong", { title: tr.title }, tr.title),
          ),
          tr.typeLabel ? h("span", { class: typeChipClass(tr.type) }, tr.typeLabel) : null,
          renderTrackStatusBadge(tr, avail, { showAnimeCooldown: true }),
          h("span", { class: "duration" }, fmtDuration(tr.duration)),
        ),
        h("div", { class: "catalog-track-sub truncate" }, renderMetaLinks(tr)),
      ),
      h(
        "div",
        { class: "row-actions catalog-track-actions" },
        ...createPersonalTrackActions(tr, { size: "sm" }),
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm icon-only",
            disabled: !avail.canOrder,
            title: avail.canOrder ? "Замовити з повідомленням" : reasonText,
            "aria-label": "Замовити з повідомленням",
            onclick: () => openOrderDialog(tr),
          },
          icon("mail", "sm"),
        ),
        createFavoriteButton(tr, { size: "sm" }),
        createPlaylistAddButton(tr, { size: "sm" }),
        canReorder
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                disabled: idx === 0 || reordering,
                title: "Перемістити вище",
                "aria-label": "Перемістити вище",
                onclick: (e) => {
                  e.stopPropagation();
                  handleMoveTrack(idx, -1);
                },
              },
              icon("arrowUp", "sm"),
            )
          : null,
        canReorder
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                disabled: idx >= totalFiltered - 1 || reordering,
                title: "Перемістити нижче",
                "aria-label": "Перемістити нижче",
                onclick: (e) => {
                  e.stopPropagation();
                  handleMoveTrack(idx, 1);
                },
              },
              icon("arrowDown", "sm"),
            )
          : null,
        playlist?.canEdit
          ? h(
              "button",
              {
                type: "button",
                class: "btn subtle sm icon-only",
                title: "Прибрати з плейлиста",
                "aria-label": "Прибрати з плейлиста",
                onclick: (e) => {
                  e.stopPropagation();
                  handleRemoveTrack(tr);
                },
              },
              icon("x", "sm"),
            )
          : null,
      ),
    );
  };

  const renderTracksOnly = () => {
    if (!playlist) return;
    const allTracks = playlist.tracks || [];
    const filtered = filterPlaylistTracks(allTracks, filterText);
    const nowMs = getServerNowMs();

    if (!filtered.length) {
      listHost.replaceChildren(
        h(
          "div",
          { class: "empty", style: { padding: "40px 20px" } },
          icon("music"),
          h(
            "p",
            null,
            allTracks.length
              ? "Нічого не знайдено за фільтром"
              : "У цьому плейлисті ще немає треків",
          ),
          !allTracks.length && playlist.canEdit
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn accent",
                  onclick: () =>
                    openAddTracksToPlaylistDialog(playlist, {
                      onUpdated: (updated) => {
                        playlist = updated;
                        render();
                      },
                    }),
                },
                icon("add", "sm"),
                "Додати треки з каталогу",
              )
            : null,
        ),
      );
      return;
    }

    if (viewMode === "anime") {
      const groups = groupTracksByAnime(
        filtered,
        "alpha",
        store.radio.stats?.trackRequestCounts || {},
      );
      listHost.replaceChildren(renderAnimeTrackCards(groups, { nowMs, showArtist: true }));
      return;
    }

    listHost.replaceChildren(
      h(
        "div",
        { class: "pl-track-list" },
        ...filtered.map((tr, idx) => renderTrackRow(tr, idx, filtered.length, nowMs)),
      ),
    );
  };

  const render = () => {
    if (loading && !playlist) {
      container.replaceChildren(
        h("div", { class: "card empty", style: { padding: "48px 20px" } }, icon("playlist"), h("p", null, "Завантаження плейлиста…")),
      );
      return;
    }
    if (loadError || !playlist) {
      container.replaceChildren(
        h(
          "section",
          { class: "card empty", style: { padding: "48px 20px" } },
          icon("playlist"),
          h("h2", null, loadError || "Плейлист не знайдено"),
          h(
            "button",
            { type: "button", class: "btn accent", onclick: () => navigate("/playlists") },
            icon("playlist", "sm"),
            "До всіх плейлистів",
          ),
        ),
      );
      return;
    }

    const activePl = store.radio.activePlaylist;
    const isActiveLive = Boolean(activePl && activePl.id === playlist.id);
    const isParticipant = Boolean(store.session.user);
    const liked = isParticipant && (isPlaylistLiked(playlist.id) || Boolean(playlist.isLiked));
    const canClone = Boolean((store.session.user || store.session.isAdmin) && !playlist.isOwner);
    const tracks = playlist.tracks || [];

    const authorNode = playlist.ownerUsername
      ? createUserMentionEl(playlist.ownerUsername, playlist.ownerUsername)
      : playlist.isOfficial
      ? h("span", { class: "pl-official-author" }, "SakuraDio")
      : null;

    const broadcastBtn = store.session.isAdmin
      ? isActiveLive
        ? h(
            "button",
            {
              type: "button",
              class: "btn",
              onclick: async () => {
                try {
                  await setActiveBroadcastPlaylistApi(null);
                  showToast("Ротацію за плейлистом зупинено — етер повернувся до всього каталогу", "info");
                  render();
                } catch (err) {
                  showToast(err.message || "Не вдалося зупинити ротацію", "err");
                }
              },
            },
            icon("stop", "sm"),
            "Зупинити етер за плейлистом",
          )
        : h(
            "button",
            {
              type: "button",
              class: "btn",
              disabled: !tracks.length,
              title: tracks.length ? "Запустити автопідбір етеру з цього плейлиста" : "Спочатку додайте треки",
              onclick: () => openBroadcastPlaylistDialog(playlist, { onUpdated: () => render() }),
            },
            icon("radio", "sm"),
            "Запустити в етер",
          )
      : null;

    const likeBtn = playlist.isPublic
      ? h(
          "button",
          {
            type: "button",
            class: `btn pl-like-btn${liked ? " is-liked" : ""}${!isParticipant ? " is-guest" : ""}`,
            "aria-pressed": String(liked),
            onclick: async () => {
              if (!store.session.user) {
                openAuthDialog({
                  initialTab: "login",
                  reason: "Увійдіть у профіль учасника, щоб вподобувати плейлисти.",
                });
                return;
              }
              try {
                const res = await togglePlaylistLikeApi(playlist.id);
                playlist = {
                  ...playlist,
                  isLiked: Boolean(res?.isLiked),
                  likesCount: typeof res?.likesCount === "number" ? res.likesCount : playlist.likesCount,
                };
                render();
              } catch (err) {
                showToast(err.message || "Не вдалося оновити вподобання", "err");
              }
            },
          },
          icon(liked ? "heartFilled" : "heart", "sm"),
          h("span", { class: "num" }, String(playlist.likesCount || 0)),
        )
      : null;

    const viewToggleBtns = [
      { id: "list", label: "Список" },
      { id: "anime", label: "По тайтлах" },
    ].map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(viewMode === opt.id),
          onclick: () => {
            viewMode = opt.id;
            render();
          },
        },
        opt.label,
      ),
    );

    const filterInput = h("input", {
      type: "search",
      class: "textbox",
      value: filterText,
      placeholder: "Фільтр треків у плейлисті…",
      "aria-label": "Фільтр треків у плейлисті",
      oninput: (e) => {
        filterText = e.target.value;
        renderTracksOnly();
      },
    });

    container.replaceChildren(
      h(
        "div",
        { class: "pl-detail-crumb" },
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm",
            onclick: () => navigate("/playlists"),
          },
          icon("playlist", "sm"),
          "← Усі плейлисти",
        ),
      ),
      h(
        "section",
        { class: `card pl-hero${isActiveLive ? " is-live-broadcast" : ""}` },
        createPlaylistCoverEl(playlist, "hero-cover"),
        h(
          "div",
          { class: "pl-hero-meta" },
          h(
            "div",
            { class: "pl-hero-eyebrow" },
            isActiveLive
              ? h(
                  "span",
                  { class: "live-pill" },
                  icon("radio", "sm"),
                  `В ЕТЕРІ · ${activePl.mode === "sequential" ? "ПО ПОРЯДКУ" : "ВИПАДКОВО"}`,
                )
              : null,
            playlist.isOfficial ? h("span", { class: "badge accent" }, icon("star", "sm"), "Офіційний") : null,
            h(
              "span",
              { class: "badge" },
              icon(playlist.isPublic ? "globe" : "lock", "sm"),
              playlist.isPublic ? "Публічний" : "Приватний",
            ),
            h("span", { class: "badge num" }, `${tracks.length} трек.`),
            h("span", { class: "badge num" }, formatTotalDuration(playlist.totalDuration)),
          ),
          h("h1", { class: "pl-hero-title" }, playlist.title),
          playlist.description ? h("p", { class: "pl-hero-desc" }, playlist.description) : null,
          authorNode ? h("div", { class: "pl-hero-author" }, "Автор: ", authorNode) : null,
          h(
            "div",
            { class: "pl-hero-actions" },
            hasPersonalStreamAccess()
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn accent",
                    disabled: !tracks.length,
                    title: "Слухати плейлист в особистому потоці без черг (Blossom Lotus 🪷)",
                    onclick: () => playPersonalPlaylist(playlist, { shuffle: false }),
                  },
                  icon("headphones", "sm"),
                  "🪷 Слухати плейлист",
                )
              : null,
            hasPersonalStreamAccess()
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn",
                    disabled: !tracks.length,
                    title: "Запустити плейлист у перемішаному порядку в особистому потоці",
                    onclick: () => playPersonalPlaylist(playlist, { shuffle: true }),
                  },
                  icon("shuffle", "sm"),
                  "Перемішати",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                class: hasPersonalStreamAccess() ? "btn" : "btn accent",
                disabled: !tracks.length,
                onclick: handleOrderRandom,
              },
              icon("musicPlus", "sm"),
              "Замовити випадковий",
            ),
            likeBtn,
            playlist.isPublic
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn",
                    title: "Надіслати картку плейлиста в чат кімнати",
                    onclick: () => openSharePlaylistToChatDialog(playlist),
                  },
                  icon("chat", "sm"),
                  "У чат",
                )
              : null,
            playlist.isPublic
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle icon-only",
                    title: "Скопіювати посилання",
                    "aria-label": "Скопіювати посилання",
                    onclick: () => copyPlaylistLink(playlist.id),
                  },
                  icon("share", "sm"),
                )
              : null,
            canClone && playlist.isPublic
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn",
                    title: "Зберегти власну копію цього плейлиста",
                    onclick: async () => {
                      try {
                        const res = await clonePlaylistApi(playlist.id);
                        showToast(`Скопійовано як «${res.item?.title || "копію"}»!`, "ok");
                        if (res?.item?.id) navigate(playlistRoute(res.item.id));
                      } catch (err) {
                        showToast(err.message || "Не вдалося скопіювати плейлист", "err");
                      }
                    },
                  },
                  icon("copy", "sm"),
                  "Зберегти копію",
                )
              : null,
            playlist.canEdit
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn",
                    onclick: () =>
                      openAddTracksToPlaylistDialog(playlist, {
                        onUpdated: (updated) => {
                          playlist = updated;
                          render();
                        },
                      }),
                  },
                  icon("add", "sm"),
                  "Додати треки",
                )
              : null,
            playlist.canEdit || playlist.canModerate
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle",
                    onclick: () =>
                      openPlaylistFormDialog({
                        playlist,
                        onSaved: (updated) => {
                          playlist = updated;
                          render();
                        },
                      }),
                  },
                  icon("edit", "sm"),
                  playlist.canEdit ? "Редагувати" : "Модерація",
                )
              : null,
            broadcastBtn,
            playlist.canDelete
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn subtle icon-only",
                    title: "Видалити плейлист",
                    "aria-label": "Видалити плейлист",
                    onclick: async () => {
                      const ok = await openConfirmDialog({
                        title: "Видалити плейлист?",
                        message: `Плейлист «${playlist.title}» буде видалено назавжди. Треки в каталозі залишаться недоторканими.`,
                        confirmText: "Видалити",
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await deletePlaylistApi(playlist.id);
                        showToast("Плейлист видалено", "info");
                        navigate("/playlists");
                      } catch (err) {
                        showToast(err.message || "Не вдалося видалити плейлист", "err");
                      }
                    },
                  },
                  icon("delete", "sm"),
                )
              : null,
          ),
        ),
      ),
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head fav-card-head" },
          h("h2", null, icon("music"), "Треки в плейлисті"),
          tracks.length > 0
            ? h(
                "div",
                { class: "fav-controls" },
                h("div", { class: "segmented", role: "radiogroup", "aria-label": "Вигляд списку" }, ...viewToggleBtns),
                h("div", { class: "textbox-wrap fav-search-wrap" }, filterInput, icon("search")),
              )
            : null,
        ),
        listHost,
      ),
    );

    renderTracksOnly();
  };

  fetchDetail();

  let lastActiveSig = () => {
    const a = store.radio.activePlaylist;
    return a && a.id === playlistId ? `${a.id}:${a.mode}:${a.tracksCount}` : "";
  };
  let prevActiveSig = lastActiveSig();

  const unsubRadio = subscribe("radio", () => {
    const nextSig = lastActiveSig();
    if (nextSig !== prevActiveSig) {
      prevActiveSig = nextSig;
      render();
    } else {
      renderTracksOnly();
    }
  });
  const unsubFavs = subscribe("favorites", () => renderTracksOnly());
  const unsubPl = subscribe("playlists", () => renderTracksOnly());
  const unsubSession = subscribe("session", () => fetchDetail({ silent: true }));
  const cdTimer = setInterval(() => {
    tickCooldownBadges(listHost, () => renderTracksOnly());
  }, 1000);

  return () => {
    disposed = true;
    clearInterval(cdTimer);
    unsubRadio();
    unsubFavs();
    unsubPl();
    unsubSession();
  };
}
