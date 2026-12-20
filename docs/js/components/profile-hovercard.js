/** Global Participant Profile Hovercard (appears on hover over user mentions / leaderboard links). */

import { h, icon } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { store } from "../core/store.js";
import { navigate, parseProfileUsername, profileRoute } from "../core/router.js";
import { resolveEffectiveProfileHue } from "../core/profile-logic.js";
import { createBannerArtEl, createProfileAvatarEl } from "./profile-banners.js";
import { createPreviewButton } from "../core/preview.js";
import { showToast } from "./toast.js";

const CACHE_TTL_MS = 60_000;
const SHOW_DELAY_MS = 300;
const HIDE_DELAY_MS = 180;

const cardCache = new Map();
let initialized = false;
let popoverEl = null;
let showTimer = null;
let hideTimer = null;
let activeAnchor = null;
let activeUsername = "";

function extractUsernameFromTarget(el) {
  if (!(el instanceof Element)) return null;
  if (el.closest(".profile-hovercard") || el.closest(".profile-hero") || el.closest("[data-no-hovercard]")) return null;
  const trigger = el.closest("a[href*='/u/'], [data-hover-username]");
  if (!trigger) return null;
  const explicit = trigger.getAttribute("data-hover-username");
  if (explicit) return { trigger, username: explicit.trim() };
  const href = trigger.getAttribute("href") || "";
  const idx = href.indexOf("/u/");
  if (idx < 0) return null;
  const uname = parseProfileUsername(href.slice(idx));
  if (!uname) return null;
  return { trigger, username: uname };
}

function ensurePopoverEl() {
  if (popoverEl) return popoverEl;
  popoverEl = h("div", { class: "profile-hovercard", role: "dialog", hidden: true });
  popoverEl.addEventListener("mouseenter", () => {
    clearTimeout(hideTimer);
  });
  popoverEl.addEventListener("mouseleave", () => {
    scheduleHide();
  });
  document.body.appendChild(popoverEl);
  return popoverEl;
}

function positionPopover(anchor) {
  if (!popoverEl || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardW = 300;
  const cardH = popoverEl.offsetHeight || 220;

  let left = rect.left;
  if (left + cardW > vw - 12) left = vw - cardW - 12;
  if (left < 12) left = 12;

  let top = rect.bottom + 8;
  if (top + cardH > vh - 12 && rect.top - cardH - 8 >= 12) {
    top = rect.top - cardH - 8;
  }

  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.style.top = `${Math.round(top)}px`;
}

function hidePopoverNow() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  activeAnchor = null;
  activeUsername = "";
  if (popoverEl) {
    popoverEl.hidden = true;
    popoverEl.replaceChildren();
  }
}

function scheduleHide() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hidePopoverNow, HIDE_DELAY_MS);
}

function renderCardContent(data) {
  const pop = ensurePopoverEl();
  const user = data.user || {};
  const lvl = data.levelInfo || {};
  const streak = data.orderStreak || {};
  const social = data.social || {};
  const pinned = data.pinnedTrack || null;
  const hue = resolveEffectiveProfileHue(user);
  const viewerId = store.session.user?.id || null;
  const isOwn = Boolean(viewerId && viewerId === user.id);

  const followBtn =
    viewerId && !isOwn
      ? h(
          "button",
          {
            type: "button",
            class: "hero-action-btn is-sm",
            onclick: async (e) => {
              e.stopPropagation();
              try {
                const method = social.isFollowing ? "DELETE" : "POST";
                const upd = await apiRequest(`/api/users/${encodeURIComponent(user.username)}/follow`, { method });
                data.social = { ...social, ...upd };
                cardCache.set(user.username.toLowerCase(), { ts: Date.now(), data });
                renderCardContent(data);
              } catch (err) {
                showToast(err.message || "Помилка підписки", "err");
              }
            },
          },
          social.isMutual ? [icon("mutual", "sm"), " Взаємно"] : social.isFollowing ? [icon("check", "sm"), " Ви підписані"] : "+ Підписатися",
        )
      : null;

  const art = createBannerArtEl({
    cover: user.cover,
    coverPreset: user.coverPreset,
    coverPosition: user.coverPosition,
  });

  const inner = h(
    "div",
    {
      class: `profile-hovercard-inner profile-scope${hue !== null ? " has-profile-hue" : ""}`,
      style: hue !== null ? { "--profile-hue": String(hue) } : undefined,
    },
    h("div", { class: "profile-hovercard-cover" }, art),
    h(
      "div",
      { class: "profile-hovercard-body" },
      h(
        "div",
        { class: "profile-hovercard-top" },
        createProfileAvatarEl(user, { size: "sm", showGender: true }),
        followBtn,
      ),
      h(
        "div",
        { class: "profile-hovercard-title-row" },
        h(
          "a",
          {
            href: profileRoute(user.username),
            class: "profile-hovercard-name truncate",
            onclick: (e) => {
              e.preventDefault();
              hidePopoverNow();
              navigate(profileRoute(user.username));
            },
          },
          user.username,
        ),
        lvl.level ? h("span", { class: "badge accent num" }, `LVL ${lvl.level}`) : null,
      ),
      h(
        "div",
        { class: "profile-hovercard-meta num" },
        streak.current > 0 ? [icon("flame", "sm"), ` ${streak.current} дн. · `] : "",
        `${social.followersCount ?? 0} підписників · ${social.followingCount ?? 0} підписок`,
      ),
      user.bio ? h("p", { class: "profile-hovercard-bio" }, user.bio) : null,
      pinned
        ? h(
            "div",
            { class: "profile-hovercard-pinned" },
            h("span", { class: "truncate" }, icon("pin", "sm"), ` ${pinned.title} — ${pinned.artistDisplay || ""}`),
            createPreviewButton(pinned, { size: "sm" }),
          )
        : null,
    ),
  );

  pop.replaceChildren(inner);
  pop.hidden = false;
  if (activeAnchor) positionPopover(activeAnchor);
}

async function showFor(trigger, username) {
  const key = username.toLowerCase();
  activeAnchor = trigger;
  activeUsername = key;

  const cached = cardCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    renderCardContent(cached.data);
    return;
  }

  try {
    const data = await apiRequest(`/api/users/${encodeURIComponent(username)}/card`);
    cardCache.set(key, { ts: Date.now(), data });
    if (activeUsername === key && activeAnchor === trigger) {
      renderCardContent(data);
    }
  } catch {
    // Silent ignore for non-existent usernames
  }
}

export function invalidateHovercardCache(username = null) {
  if (!username) cardCache.clear();
  else cardCache.delete(String(username).toLowerCase());
}

export function initProfileHovercard() {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  document.addEventListener("mouseover", (e) => {
    const match = extractUsernameFromTarget(e.target);
    if (!match) return;
    clearTimeout(hideTimer);
    if (activeAnchor === match.trigger) return;
    clearTimeout(showTimer);
    showTimer = setTimeout(() => showFor(match.trigger, match.username), SHOW_DELAY_MS);
  });

  document.addEventListener("mouseout", (e) => {
    if (!activeAnchor) return;
    const rel = e.relatedTarget;
    if (rel instanceof Element && (activeAnchor.contains(rel) || popoverEl?.contains(rel))) return;
    scheduleHide();
  });

  document.addEventListener("click", (e) => {
    if (popoverEl && !popoverEl.hidden && !(e.target instanceof Element && popoverEl.contains(e.target))) {
      hidePopoverNow();
    }
  });

  window.addEventListener("scroll", hidePopoverNow, true);
}
