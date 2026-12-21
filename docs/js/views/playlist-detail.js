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
import { appendToPersonalQueue, playPersonalPlaylist } from "../core/audio.js";
import { isTrackPlayableForPersonal } from "../core/personal-player-logic.js";
import { navigate, playlistRoute } from "../core/router.js";
import { createFavoriteButton, createUserMentionEl, openAuthDialog } from "../components/auth-dialog.js";
import { openActionSheetDialog, openConfirmDialog } from "../components/dialog.js";
import { openOrderDialog, quickOrderTrack } from "../components/order-dialog.js";
import {
  availabilityReason,
  createPersonalPlayButton,
  createPersonalQueueButton,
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
  openPlaylistPickerDialog,
  openSharePlaylistToChatDialog,
} from "../components/playlist-picker.js";
import { showToast } from "../components/toast.js";

export function mountPlaylistDetailView(container, playlistId) {
  let playlist = null;
  let loading = true;
  let loadError = "";
  let filterText = "";
  const viewKey = "sakuradio.playlistView";
  let viewMode = "cards";
  try {
    const saved = localStorage.getItem(viewKey);
    if (saved === "list" || saved === "anime") viewMode = saved;
  } catch { /* Storage may be disabled. */ }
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

  const markDesktopAction = (el) => {
    if (el) el.classList.add("pl-track-desktop-action");
    return el;
  };

  const renderTrackRow = (tr, idx, totalFiltered, nowMs) => {
    const avail = getTrackAvailability(tr, store.radio, nowMs);
    const reasonText = availabilityReason(avail.status);
    const isPlaying = avail.status === "playing";
    const isPlayed = avail.status === "cooldown";
    const canReorder = Boolean(playlist?.canEdit && !filterText.trim());
    const canPersonal = hasPersonalStreamAccess() && isTrackPlayableForPersonal(tr);

    const openTrackMoreSheet = () => {
      const subParts = [tr.artist, tr.animeTitle].filter(Boolean).join(" · ");
      openActionSheetDialog({
        title: tr.title,
        subtitle: subParts,
        items: [
          canPersonal
            ? {
                icon: "queueAdd",
                label: "Додати в чергу особистого потоку",
                onClick: () => appendToPersonalQueue(tr),
              }
            : null,
          {
            icon: "mail",
            label: "Замовити в етер з повідомленням",
            hint: avail.canOrder ? "" : reasonText,
            disabled: !avail.canOrder,
            onClick: () => openOrderDialog(tr),
          },
          {
            icon: "playlistAdd",
            label: "Додати в плейлист",
            onClick: () => openPlaylistPickerDialog(tr),
          },
          canReorder
            ? {
                icon: "arrowUp",
                label: "Перемістити вище",
                disabled: idx === 0 || reordering,
                onClick: () => handleMoveTrack(idx, -1),
              }
            : null,
          canReorder
            ? {
                icon: "arrowDown",
                label: "Перемістити нижче",
                disabled: idx >= totalFiltered - 1 || reordering,
                onClick: () => handleMoveTrack(idx, 1),
              }
            : null,
          playlist?.canEdit
            ? {
                icon: "x",
                label: "Прибрати з плейлиста",
                danger: true,
                onClick: () => handleRemoveTrack(tr),
              }
            : null,
        ],
      });
    };

    return h(
      "div",
      {
        class: `list-row pl-track-row${isPlaying ? " is-current" : ""}${isPlayed ? " is-played-cooldown" : ""}${
          !avail.canOrder && !isPlaying ? " is-dim" : ""
        }`,
        onclick: (e) => {
          if (!avail.canOrder) return;
          if (e.target instanceof Element && e.target.closest("a, button, .pl-track-actions")) return;
          quickOrderTrack(tr);
        },
      },
      h("span", { class: "pl-track-num num" }, String(idx + 1)),
      createPosterEl(tr.animePoster, tr.animeTitle, "thumb poster pl-track-poster"),
      h(
        "div",
        { class: "catalog-track-main-wrap pl-track-main" },
        h(
          "button",
          {
            type: "button",
            class: "catalog-track-trigger pl-track-title-btn",
            disabled: !avail.canOrder,
            title: reasonText,
            onclick: () => quickOrderTrack(tr),
          },
          h(
            "span",
            { class: "row-main" },
            h("strong", { title: tr.title }, tr.title),
          ),
        ),
        h("div", { class: "catalog-track-sub truncate" }, renderMetaLinks(tr)),
      ),
      h(
        "div",
        { class: "pl-track-meta" },
        tr.typeLabel ? h("span", { class: typeChipClass(tr.type) }, tr.typeLabel) : null,
        renderTrackStatusBadge(tr, avail, { showAnimeCooldown: true }),
        h("span", { class: "duration" }, fmtDuration(tr.duration)),
      ),
      h(
        "div",
        { class: "row-actions catalog-track-actions pl-track-actions" },
        h(
          "div",
          { class: "pl-actions-group pl-actions-play", role: "group", "aria-label": "Відтворення" },
          createPersonalPlayButton(tr, { size: "sm" }),
          markDesktopAction(createPersonalQueueButton(tr, { size: "sm" })),
        ),
        h(
          "div",
          { class: "pl-actions-group pl-actions-user", role: "group", "aria-label": "Особисті дії" },
          h(
            "button",
            {
              type: "button",
              class: "btn subtle sm icon-only pl-track-desktop-action",
              disabled: !avail.canOrder,
              title: avail.canOrder ? "Замовити з повідомленням" : reasonText,
              "aria-label": "Замовити з повідомленням",
              onclick: () => openOrderDialog(tr),
            },
            icon("mail", "sm"),
          ),
          createFavoriteButton(tr, { size: "sm" }),
          markDesktopAction(createPlaylistAddButton(tr, { size: "sm" })),
        ),
        playlist?.canEdit
          ? h(
              "div",
              { class: "pl-actions-group pl-actions-edit", role: "group", "aria-label": "Керування плейлистом" },
              canReorder
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "btn subtle sm icon-only pl-track-desktop-action",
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
                      class: "btn subtle sm icon-only pl-track-desktop-action",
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
              h(
                "button",
                {
                  type: "button",
                  class: "btn subtle sm icon-only pl-track-desktop-action",
                  title: "Прибрати з плейлиста",
                  "aria-label": "Прибрати з плейлиста",
                  onclick: (e) => {
                    e.stopPropagation();
                    handleRemoveTrack(tr);
                  },
                },
                icon("x", "sm"),
              )
            )
          : null,
        h(
          "button",
          {
            type: "button",
            class: "btn subtle sm icon-only pl-track-more-btn",
            title: "Ще дії з треком",
            "aria-label": `Ще дії для «${tr.title}»`,
            onclick: (e) => {
              e.stopPropagation();
              openTrackMoreSheet();
            },
          },
          icon("more", "sm"),
        ),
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
        { class: `pl-track-list pl-view-${viewMode}` },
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
      ? h("span", { class: "pl-official-author" }, "sakuradio.")
      : null;

    const canPersonalStream = hasPersonalStreamAccess();

    const handleStopBroadcast = async () => {
      try {
        await setActiveBroadcastPlaylistApi(null);
        showToast("Ротацію за плейлистом зупинено — етер повернувся до всього каталогу", "info");
        render();
      } catch (err) {
        showToast(err.message || "Не вдалося зупинити ротацію", "err");
      }
    };

    const handleClonePlaylist = async () => {
      try {
        const res = await clonePlaylistApi(playlist.id);
        showToast(`Скопійовано як «${res.item?.title || "копію"}»!`, "ok");
        if (res?.item?.id) navigate(playlistRoute(res.item.id));
      } catch (err) {
        showToast(err.message || "Не вдалося скопіювати плейлист", "err");
      }
    };

    const handleDeletePlaylist = async () => {
      const ok = await openConfirmDialog({
        title: "Видалити плейлист?",
        message: `Плейлист «${playlist.title}» буде видалено назавжди. Треки в каталозі залишаться недоторканими.`,
        confirmLabel: "Видалити",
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
    };

    const shareLinkSpec = playlist.isPublic
      ? {
          icon: "share",
          label: "Скопіювати посилання",
          title: "Скопіювати посилання",
          btnClass: "btn subtle icon-only",
          iconOnly: true,
          onClick: () => copyPlaylistLink(playlist.id),
        }
      : null;

    const manageSpecs = [
      canClone && playlist.isPublic
        ? {
            icon: "copy",
            label: "Зберегти копію",
            title: "Зберегти власну копію цього плейлиста",
            btnClass: "btn",
            onClick: handleClonePlaylist,
          }
        : null,
      playlist.canEdit
        ? {
            icon: "add",
            label: "Додати треки",
            btnClass: "btn",
            onClick: () =>
              openAddTracksToPlaylistDialog(playlist, {
                onUpdated: (updated) => {
                  playlist = updated;
                  render();
                },
              }),
          }
        : null,
      playlist.canEdit || playlist.canModerate
        ? {
            icon: "edit",
            label: playlist.canEdit ? "Редагувати" : "Модерація",
            btnClass: "btn subtle",
            onClick: () =>
              openPlaylistFormDialog({
                playlist,
                onSaved: (updated) => {
                  playlist = updated;
                  render();
                },
              }),
          }
        : null,
      store.session.isAdmin
        ? isActiveLive
          ? {
              icon: "stop",
              label: "Зупинити етер за плейлистом",
              btnClass: "btn",
              onClick: handleStopBroadcast,
            }
          : {
              icon: "radio",
              label: "Запустити в етер",
              title: tracks.length ? "Запустити автопідбір етеру з цього плейлиста" : "Спочатку додайте треки",
              btnClass: "btn",
              disabled: !tracks.length,
              onClick: () => openBroadcastPlaylistDialog(playlist, { onUpdated: () => render() }),
            }
        : null,
      playlist.canDelete
        ? {
            icon: "delete",
            label: "Видалити плейлист",
            title: "Видалити плейлист",
            btnClass: "btn subtle icon-only",
            iconOnly: true,
            danger: true,
            onClick: handleDeletePlaylist,
          }
        : null,
    ].filter(Boolean);

    const heroOverflowSpecs = [shareLinkSpec, ...manageSpecs].filter(Boolean);

    const useHeroOverflowSheet = heroOverflowSpecs.length >= 2;
    const renderOverflowSpecBtn = (spec, extraClass = "") =>
      h(
        "button",
        {
          type: "button",
          class: `${spec.btnClass}${extraClass ? ` ${extraClass}` : ""}`,
          disabled: Boolean(spec.disabled),
          title: spec.title || spec.label,
          "aria-label": spec.iconOnly ? spec.label : undefined,
          onclick: spec.onClick,
        },
        icon(spec.icon, "sm"),
        spec.iconOnly ? null : spec.label,
      );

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

    const orderRandomBtn = h(
      "button",
      {
        type: "button",
        class: `${canPersonalStream ? "btn" : "btn accent"} pl-hero-order-btn`,
        disabled: !tracks.length,
        onclick: handleOrderRandom,
      },
      icon("musicPlus", "sm"),
      "Замовити випадковий",
    );

    const viewToggleBtns = [
      { id: "cards", label: "Картки" },
      { id: "list", label: "Список" },
      { id: "anime", label: "По тайтлах" },
    ].map((opt) =>
      h(
        "button",
        {
          type: "button",
          role: "radio",
          "aria-checked": String(viewMode === opt.id),
          onclick: (event) => {
            viewMode = opt.id;
            try {
              localStorage.setItem(viewKey, viewMode);
            } catch { /* Keep the selection for this page. */ }
            viewToggleBtns.forEach((btn) => btn.setAttribute("aria-checked", String(btn === event.currentTarget)));
            renderTracksOnly();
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
            h(
              "div",
              { class: "pl-hero-actions-row" },
              h(
                "div",
                { class: "pl-hero-actions-primary" },
                canPersonalStream
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn accent pl-hero-play-btn",
                        disabled: !tracks.length,
                        title: "Слухати плейлист в особистому потоці без черг (Blossom Lotus)",
                        onclick: () => playPersonalPlaylist(playlist, { shuffle: false }),
                      },
                      icon("headphones", "sm"),
                      "Слухати плейлист",
                    )
                  : orderRandomBtn,
                canPersonalStream
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn pl-hero-shuffle-btn",
                        disabled: !tracks.length,
                        title: "Запустити плейлист у перемішаному порядку в особистому потоці",
                        "aria-label": "Перемішати плейлист",
                        onclick: () => playPersonalPlaylist(playlist, { shuffle: true }),
                      },
                      icon("shuffle", "sm"),
                      h("span", { class: "pl-hero-btn-label" }, "Перемішати"),
                    )
                  : null,
              ),
              h(
                "div",
                { class: "pl-hero-actions-secondary" },
                canPersonalStream ? orderRandomBtn : null,
                likeBtn,
                playlist.isPublic
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn pl-hero-chat-btn",
                        title: "Надіслати картку плейлиста в чат кімнати",
                        "aria-label": "Надіслати плейлист у чат",
                        onclick: () => openSharePlaylistToChatDialog(playlist),
                      },
                      icon("chat", "sm"),
                      h("span", { class: "pl-hero-btn-label" }, "У чат"),
                    )
                  : null,
                shareLinkSpec ? renderOverflowSpecBtn(shareLinkSpec, useHeroOverflowSheet ? "pl-hero-desktop-only" : "") : null,
                useHeroOverflowSheet
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn icon-only pl-hero-more-btn",
                        title: "Ще дії з плейлистом",
                        "aria-label": "Ще дії з плейлистом",
                        onclick: () =>
                          openActionSheetDialog({
                            title: playlist.title,
                            subtitle: "Дії з плейлистом",
                            items: heroOverflowSpecs,
                          }),
                      },
                      icon("more", "sm"),
                    )
                  : null,
              ),
            ),
            manageSpecs.length
              ? h(
                  "div",
                  { class: `pl-hero-actions-row is-manage${useHeroOverflowSheet ? " pl-hero-desktop-only" : ""}` },
                  ...manageSpecs.map((spec) => renderOverflowSpecBtn(spec)),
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
