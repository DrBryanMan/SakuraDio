/** Shared Anime-Title Track Cards (used in Profile Favorites & Artist page), Artist Links, and Live Cooldown Ticker. */

import { createPosterEl, fmtDuration, h, icon, uiIcon } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getServerNowMs, hasPersonalStreamAccess, store } from "../core/store.js";
import { appendToPersonalQueue, playPersonalTrack } from "../core/audio.js";
import { isTrackPlayableForPersonal } from "../core/personal-player-logic.js";
import {
  formatCooldownRemaining,
  formatMoodMeta,
  getAnimeCooldownRemainingSec,
  getAnimeOrderState,
  getTrackAnimeOriginalTitle,
  getTrackAvailability,
  getTrackCooldownRemainingSec,
  normalizeQuery,
} from "../core/catalog-logic.js";
import { getAnimeTitleLang } from "../core/theme.js";
import { artistRoute, catalogRoute, navigate, profileRoute, routeHref } from "../core/router.js";
import { createFavoriteButton } from "./auth-dialog.js";
import { createPlaylistAddButton } from "./playlist-picker.js";
import { createVerifiedTrackBadge } from "./track-review.js";
import { createTvVideoButton } from "./tv-video-modal.js";
import { createPreviewButton } from "../core/preview.js";
import { openOrderDialog, queuedTrackHint, quickOrderTrack } from "./order-dialog.js";

export function typeChipClass(type, { muted = false } = {}) {
  if (muted) return "type-chip is-muted";
  if (type === "OP") return "type-chip op";
  if (type === "ED") return "type-chip ed";
  if (type === "OST") return "type-chip ost";
  return "type-chip";
}

export function typeDividerClass(type) {
  if (type === "OP") return "list-divider is-op";
  if (type === "ED") return "list-divider is-ed";
  if (type === "OST") return "list-divider is-ost";
  return "list-divider";
}

export function getTrackYtmUrl(track) {
  return (
    track?.links?.youtubeMusic ||
    (track?.ytmVideoId ? `https://music.youtube.com/watch?v=${encodeURIComponent(track.ytmVideoId)}` : null)
  );
}

/**
 * Reusable "Play Now in Personal Stream" button for Premium Lotus (Tier 3) & Admin.
 */
export function createPersonalPlayButton(track, { size = "sm", contextTracks = null, source = null } = {}) {
  if (!hasPersonalStreamAccess() || !isTrackPlayableForPersonal(track)) return null;
  return h(
    "button",
    {
      type: "button",
      class: `btn subtle ${size} icon-only personal-play-btn`,
      title: "Відтворити одразу в особистому потоці (Blossom Lotus)",
      "aria-label": `Відтворити «${track.title}» одразу в особистому потоці`,
      onclick: (e) => {
        e.stopPropagation();
        playPersonalTrack(track, { contextTracks, source });
      },
    },
    icon("headphones", size === "sm" ? "sm" : ""),
  );
}

/**
 * Reusable "Add to Personal Stream Queue" button for Premium Lotus (Tier 3) & Admin.
 */
export function createPersonalQueueButton(track, { size = "sm" } = {}) {
  if (!hasPersonalStreamAccess() || !isTrackPlayableForPersonal(track)) return null;
  return h(
    "button",
    {
      type: "button",
      class: `btn subtle ${size} icon-only personal-queue-btn`,
      title: "Додати в чергу особистого потоку (Blossom Lotus)",
      "aria-label": `Додати «${track.title}» в чергу особистого потоку`,
      onclick: (e) => {
        e.stopPropagation();
        appendToPersonalQueue(track);
      },
    },
    icon("queueAdd", size === "sm" ? "sm" : ""),
  );
}

/**
 * Convenience helper returning both personal-stream buttons (Play Now + Add to Queue).
 */
export function createPersonalTrackActions(track, { size = "sm", contextTracks = null, source = null } = {}) {
  if (!hasPersonalStreamAccess() || !isTrackPlayableForPersonal(track)) return [];
  return [
    createPersonalPlayButton(track, { size, contextTracks, source }),
    createPersonalQueueButton(track, { size }),
  ];
}

/**
 * Render clickable YouTube Music / Spotify icon links when available on a track.
 */
export function renderTrackExternalLinks(track) {
  const ytmHref = getTrackYtmUrl(track);
  const spotifyHref = track?.links?.spotify || null;

  return h(
    "span",
    { class: "track-ext-links" },
    ytmHref
      ? h(
          "a",
          {
            href: ytmHref,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "badge icon-badge ytm",
            title: "Відкрити у YouTube Music",
            "aria-label": "Відкрити у YouTube Music",
            onclick: (e) => e.stopPropagation(),
          },
          icon("ytm", "sm"),
        )
      : null,
    spotifyHref
      ? h(
          "a",
          {
            href: spotifyHref,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "badge icon-badge spotify",
            title: "Відкрити у Spotify",
            "aria-label": "Відкрити у Spotify",
            onclick: (e) => e.stopPropagation(),
          },
          icon("spotify", "sm"),
        )
      : null,
  );
}

export function availabilityReason(status) {
  switch (status) {
    case "playing":
      return t.availability.errPlaying;
    case "queued":
      return queuedTrackHint();
    case "cooldown":
      return t.availability.errCooldown;
    case "animeCooldown":
      return t.availability.errAnimeCooldown;
    case "busy":
      return t.availability.errBusy;
    case "unavailable":
      return t.availability.errUnavailable;
    case "banned":
      return t.availability.errBanned;
    case "nightBlocked":
      return "Заблоковано під час глибокої ночі — люди вже сплять!";
    default:
      return "Натисніть, щоб замовити трек";
  }
}

/**
 * Render clickable artist link(s) for a track, navigating to /artist/:id.
 */
export function renderArtistLinks(track, { onNavigate = null, excludeArtistId = null } = {}) {
  const ids = Array.isArray(track?.artistIds) ? track.artistIds : [];
  const names = Array.isArray(track?.artists) ? track.artists : [];
  const pairs = [];

  if (ids.length && ids.length === names.length) {
    for (let i = 0; i < ids.length; i++) {
      if (excludeArtistId && ids[i] === excludeArtistId) continue;
      pairs.push({ id: ids[i], name: names[i] });
    }
  } else if (ids.length) {
    const byId = new Map((store.catalog.artists || []).map((a) => [a.id, a]));
    for (const id of ids) {
      if (excludeArtistId && id === excludeArtistId) continue;
      const found = byId.get(id);
      if (found) pairs.push({ id: found.id, name: found.name });
    }
  } else if (track?.artistDisplay || track?.artist) {
    const raw = String(track.artistDisplay || track.artist);
    const byName = new Map(
      (store.catalog.artists || []).map((a) => [normalizeQuery(a.name), a]),
    );
    for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
      const found = byName.get(normalizeQuery(part));
      if (found) {
        if (excludeArtistId && found.id === excludeArtistId) continue;
        pairs.push({ id: found.id, name: part });
      } else {
        pairs.push({ id: null, name: part });
      }
    }
  }

  if (!pairs.length) {
    if (excludeArtistId) return null;
    return track?.artistDisplay || track?.artist || t.common.unknownArtist;
  }

  const out = [];
  pairs.forEach((p, idx) => {
    if (idx > 0) out.push(", ");
    if (p.id) {
      out.push(
        h(
          "a",
          {
            href: routeHref(artistRoute(p.id)),
            class: "artist-link",
            onclick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (typeof onNavigate === "function") onNavigate();
              navigate(artistRoute(p.id));
            },
          },
          p.name,
        ),
      );
    } else {
      out.push(p.name);
    }
  });
  return out;
}

export function hasAnimeInCatalog(animeTitle) {
  const norm = normalizeQuery(animeTitle);
  if (!norm) return false;
  return (store.catalog.animes || []).some(
    (a) =>
      normalizeQuery(a.titleUa) === norm ||
      normalizeQuery(a.title) === norm ||
      normalizeQuery(a.titleJa) === norm ||
      normalizeQuery(a.displayTitle) === norm,
  );
}

/**
 * Render a clickable anime title link that opens /catalog with the title prefilled in search.
 */
export function renderAnimeLink(
  animeTitle,
  { query = null, animeId = "", className = "anime-link", onNavigate = null, label = null, tabindex = null, ariaHidden = null } = {},
) {
  const cleanTitle = String(animeTitle || "").trim();
  const searchVal = String(query || cleanTitle).trim();
  if (!searchVal) return label ?? null;
  const targetRoute = catalogRoute(searchVal, { animeId });
  return h(
    "a",
    {
      href: routeHref(targetRoute),
      class: className,
      tabindex,
      "aria-hidden": ariaHidden,
      title: ariaHidden ? null : `Відкрити «${searchVal}» у каталозі`,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof onNavigate === "function") onNavigate();
        navigate(targetRoute);
      },
    },
    label ?? cleanTitle,
  );
}

/**
 * Render "Artist(s) · Anime Title" with clickable links to /artist/:id and /catalog?q=Title.
 */
export function renderMetaLinks(item, { onNavigate = null, excludeArtistId = null, fallbackText = "" } = {}) {
  const hasArtist = Boolean(
    item?.artistIds?.length || item?.artists?.length || item?.artistDisplay || item?.artist,
  );
  const artistNodes = hasArtist ? renderArtistLinks(item, { onNavigate, excludeArtistId }) : null;
  const animeTitle = String(item?.animeTitle || "").trim();
  const animeNode = animeTitle ? renderAnimeLink(animeTitle, { onNavigate }) : null;

  const out = [];
  if (artistNodes) {
    if (Array.isArray(artistNodes)) out.push(...artistNodes);
    else out.push(artistNodes);
  }
  if (animeNode) {
    if (out.length) out.push(" · ");
    out.push(animeNode);
  }
  return out.length ? out : fallbackText;
}

/**
 * Render a visibly banned, non-interactive track card (Variant C: muted top row + bottom reason bar).
 */
export function renderBannedTrackCard(
  track,
  { extraClass = "", subText = null } = {},
) {
  const reason = String(track?.bannedReason || "").trim();
  const subtitle =
    subText !== null
      ? subText
      : String(track?.artistDisplay || track?.artist || "").trim();

  return h(
    "div",
    {
      class: `track-card-banned${extraClass ? ` ${extraClass}` : ""}`,
      "aria-disabled": "true",
      title: reason ? `${t.availability.banned}: ${reason}` : t.availability.errBanned,
    },
    h(
      "div",
      { class: "track-card-banned-top" },
      track?.typeLabel
        ? h("span", { class: typeChipClass(track.type, { muted: true }) }, track.typeLabel)
        : h("span", { class: "type-chip is-muted" }, "—"),
      h(
        "div",
        { class: "track-card-banned-main" },
        h("strong", { class: "truncate", title: track?.title || "" }, track?.title || ""),
        subtitle
          ? h("small", { class: "truncate", title: subtitle }, subtitle)
          : null,
      ),
      h(
        "span",
        { class: "track-card-banned-badge" },
        icon("ban", "sm"),
        t.availability.banned,
      ),
    ),
    reason
      ? h(
          "div",
          { class: "track-card-banned-reason" },
          icon("ban", "sm"),
          h("span", { class: "truncate", title: reason }, `Причина: ${reason}`),
        )
      : null,
  );
}

export function renderAnimeOrderBadge(animeId, animeState) {
  if (!animeState?.ordered) return null;
  if (animeState.reason === "playing") {
    return h("span", { class: "badge accent" }, "Грає");
  }
  if (animeState.reason === "queued") {
    return h("span", { class: "badge caution" }, "У черзі");
  }
  if (animeState.reason === "animeCooldown") {
    return h(
      "span",
      {
        class: "badge caution num",
        dataset: { animeCd: animeId },
        title: t.availability.errAnimeCooldown,
      },
      icon("history", "sm"),
      h("span", { class: "cd-val" }, formatCooldownRemaining(animeState.cooldownRemainingSec)),
    );
  }
  return null;
}

export function renderTrackStatusBadge(track, avail, { showAnimeCooldown = true } = {}) {
  switch (avail.status) {
    case "playing":
      return h("span", { class: "badge accent" }, "грає");
    case "queued":
      return h("span", { class: "badge caution" }, "черга");
    case "cooldown": {
      const remText =
        typeof avail.cooldownRemainingSec === "number"
          ? formatCooldownRemaining(avail.cooldownRemainingSec)
          : t.availability.cooldown;
      return h(
        "span",
        {
          class: "badge caution num",
          dataset: { trackCd: track.id },
          title: t.availability.errCooldown,
        },
        icon("history", "sm"),
        h("span", { class: "cd-val" }, remText),
      );
    }
    case "animeCooldown": {
      if (!showAnimeCooldown) return null;
      return h(
        "span",
        {
          class: "badge caution num",
          dataset: { animeCd: track.animeId || "" },
          title: t.availability.errAnimeCooldown,
        },
        icon("history", "sm"),
        h("span", { class: "cd-val" }, formatCooldownRemaining(avail.cooldownRemainingSec)),
      );
    }
    case "unavailable":
      return h("span", { class: "badge critical" }, "немає аудіо");
    case "nightBlocked":
      return h(
        "span",
        {
          class: "badge night-blocked-badge",
          title: avail.nightMessage || "Заблоковано під час нічного етеру",
        },
        icon("moon", "sm"),
        "тиха ніч",
      );
    default:
      if (avail.nightWarn) {
        return h(
          "span",
          {
            class: "badge caution night-warn-badge",
            title: avail.nightMessage || "Гучний трек для нічного часу",
          },
          icon(avail.nightPhase === "transition_end" ? "sunrise" : "moon", "sm"),
          "гучний",
        );
      }
      return null;
  }
}

/**
 * Render a 2-column grid of anime-title cards, each listing its tracks with click-to-order.
 * Cards whose anime was recently ordered/played are dimmed; individually played tracks are crossed out.
 */
export function renderAnimeTrackCards(
  groups,
  { nowMs = getServerNowMs(), showArtist = true, excludeArtistId = null } = {},
) {
  return h(
    "div",
    { class: "fav-anime-grid" },
    ...groups.map((group) => {
      const animeState = getAnimeOrderState(group.animeId, store.radio, nowMs);
      const animeOrderBadge = renderAnimeOrderBadge(group.animeId, animeState);

      return h(
        "article",
        { class: `fav-anime-card${animeState.ordered ? " is-anime-ordered" : ""}` },
        h(
          "div",
          { class: "fav-anime-head" },
          group.releaseId
            ? createPosterEl(group.animePoster, group.animeTitle, "thumb fav-anime-poster fav-release-cover")
            : renderAnimeLink(group.animeTitle, {
                className: "anime-poster-link",
                tabindex: "-1",
                ariaHidden: "true",
                label: createPosterEl(group.animePoster, group.animeTitle, "thumb poster fav-anime-poster"),
              }),
          (() => {
            const origTitle = getTrackAnimeOriginalTitle(group, getAnimeTitleLang());
            return h(
              "div",
              { class: "fav-anime-info" },
              h("h3", { title: group.animeTitle }, group.releaseId ? group.animeTitle : renderAnimeLink(group.animeTitle)),
              origTitle && origTitle !== group.animeTitle
                ? h("p", { title: origTitle }, origTitle)
                : null,
              h(
                "div",
                { class: "fav-anime-badges" },
                h("span", { class: "badge num" }, `${group.tracks.length} трек.`),
                animeOrderBadge,
              ),
            );
          })(),
        ),
        h(
          "div",
          { class: "fav-track-list" },
          ...group.tracks.map((tr) => {
            if (tr.isBanned) {
              const subText = showArtist ? String(tr.artistDisplay || "").trim() : "";
              return renderBannedTrackCard(tr, { extraClass: "fav-track-row", subText });
            }
            const avail = getTrackAvailability(tr, store.radio, nowMs);
            const isPlaying = avail.status === "playing";
            const isPlayed = avail.status === "cooldown";
            const isNightBlocked = avail.status === "nightBlocked";
            const isNightWarn = Boolean(avail.nightWarn);
            const moodMeta = formatMoodMeta(tr.mood);
            const reason =
              (isNightBlocked || isNightWarn) && avail.nightMessage
                ? avail.nightMessage
                : availabilityReason(avail.status);
            const artistLinks =
              showArtist || excludeArtistId ? renderArtistLinks(tr, { excludeArtistId }) : null;

            const personalGroup = createPersonalTrackActions(tr, { size: "sm" }).filter(Boolean);
            const mediaGroup = [
              createPreviewButton(tr, { size: "sm" }),
              createTvVideoButton(tr, { size: "sm" }),
            ].filter(Boolean);
            const orderGroup = [
              h(
                "button",
                {
                  type: "button",
                  class: "btn subtle sm icon-only",
                  disabled: !avail.canOrder,
                  title: avail.canOrder ? "Замовити з повідомленням" : reason,
                  "aria-label": "Замовити з повідомленням",
                  onclick: () => openOrderDialog(tr),
                },
                icon("mail", "sm"),
              ),
            ];
            const actionGroups = [personalGroup, mediaGroup, orderGroup].filter((g) => g.length > 0);
            const groupedActionNodes = [];
            actionGroups.forEach((grp, idx) => {
              if (idx > 0) {
                groupedActionNodes.push(h("span", { class: "catalog-track-sep", "aria-hidden": "true" }));
              }
              groupedActionNodes.push(...grp);
            });

            return h(
              "div",
              {
                class: `fav-track-row${isPlaying ? " is-current" : ""}${isPlayed ? " is-played-cooldown" : ""}${
                  isNightBlocked ? " is-night-blocked" : isNightWarn ? " is-night-warn" : ""
                }${!avail.canOrder && !isPlaying ? " is-dim" : ""}`,
                onclick: (e) => {
                  if (e.target instanceof Element && e.target.closest("a, button")) return;
                  if (!avail.canOrder && !isNightBlocked) return;
                  quickOrderTrack(tr);
                },
              },
              h(
                "div",
                { class: "catalog-track-top" },
                tr.typeLabel ? h("span", { class: typeChipClass(tr.type) }, tr.typeLabel) : null,
                h(
                  "div",
                  { class: "fav-track-main-wrap" },
                  h(
                    "button",
                    {
                      type: "button",
                      class: "fav-track-trigger",
                      disabled: !avail.canOrder && !isNightBlocked,
                      title: reason,
                      onclick: () => quickOrderTrack(tr),
                    },
                    h(
                      "span",
                      { class: "fav-track-meta track-title-line" },
                      h("strong", { title: tr.title }, tr.title),
                      createVerifiedTrackBadge(tr),
                    ),
                  ),
                  tr.discoveredVia ? h("a", {
                    class: "fav-track-sub truncate", href: routeHref(profileRoute(tr.discoveredVia)),
                    onclick: e => { e.preventDefault(); navigate(profileRoute(tr.discoveredVia)); },
                  }, "Завдяки @" + tr.discoveredVia) : null,
                  artistLinks
                    ? h(
                        "div",
                        { class: "fav-track-sub truncate" },
                        excludeArtistId ? ["feat. ", artistLinks] : artistLinks,
                      )
                    : null,
                ),
                h(
                  "div",
                  { class: "catalog-track-top-right" },
                  renderTrackStatusBadge(tr, avail, { showAnimeCooldown: false }),
                  h("span", { class: "duration" }, fmtDuration(tr.duration)),
                  h("span", { class: "catalog-track-sep", "aria-hidden": "true" }),
                  h(
                    "div",
                    { class: "catalog-track-util" },
                    createFavoriteButton(tr, { size: "sm" }),
                    createPlaylistAddButton(tr, { size: "sm" }),
                  ),
                ),
              ),
              h(
                "div",
                { class: "catalog-track-bottom" },
                h(
                  "div",
                  { class: "catalog-track-bottom-meta" },
                  renderTrackExternalLinks(tr),
                  moodMeta
                    ? h(
                        "span",
                        {
                          class: `badge mood-chip ${moodMeta.cls}${tr.moodLocked ? "" : " is-unverified"}`,
                          title: `Настрій: ${moodMeta.label}${tr.energy != null ? ` (енергія ${Math.round(tr.energy * 100)}%)` : ""}${tr.bpm ? ` · ~${Math.round(tr.bpm)} BPM` : ""}${tr.moodLocked ? " · верифіковано" : " · автовизначення"}`,
                        },
                        uiIcon(moodMeta.iconName, "sm"),
                        moodMeta.shortLabel,
                      )
                    : null,
                ),
                h("div", { class: "fav-track-actions" }, ...groupedActionNodes),
              ),
            );
          }),
        ),
      );
    }),
  );
}

/**
 * Tick all live track & anime cooldown countdown badges inside rootEl.
 * Calls onAnyExpired() once any displayed countdown hits 0.
 */
export function tickCooldownBadges(rootEl, onAnyExpired) {
  if (!rootEl) return;
  const trackEls = rootEl.querySelectorAll("[data-track-cd]");
  const animeEls = rootEl.querySelectorAll("[data-anime-cd]");
  if (!trackEls.length && !animeEls.length) return;

  const nowMs = getServerNowMs();
  let expiredAny = false;

  trackEls.forEach((el) => {
    const tid = el.dataset.trackCd;
    const rem = getTrackCooldownRemainingSec(tid, store.radio, nowMs);
    if (rem === 0) {
      expiredAny = true;
    } else if (typeof rem === "number") {
      const valEl = el.querySelector(".cd-val");
      if (valEl) valEl.textContent = formatCooldownRemaining(rem);
    }
  });

  animeEls.forEach((el) => {
    const aid = el.dataset.animeCd;
    if (!aid) return;
    const rem = getAnimeCooldownRemainingSec(aid, store.radio, nowMs);
    if (rem === 0) {
      expiredAny = true;
    } else {
      const valEl = el.querySelector(".cd-val");
      if (valEl) valEl.textContent = formatCooldownRemaining(rem);
    }
  });

  if (expiredAny && typeof onAnyExpired === "function") {
    onAnyExpired();
  }
}
