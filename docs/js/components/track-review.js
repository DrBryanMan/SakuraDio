import { apiRequest, fetchCatalog } from "../core/api.js";
import { h, icon } from "../core/dom.js";
import { navigate } from "../core/router.js";
import { emit, store } from "../core/store.js";
import { openFluentDialog } from "./dialog.js";
import { showToast } from "./toast.js";

export function reportRoute(track) {
  const params = new URLSearchParams({ tab: "reports" });
  if (track?.id) params.set("track", track.id);
  if (track?.alternatePlayback && track.ytmVideoId) params.set("played", track.ytmVideoId);
  return `/requests?${params}`;
}

async function loadReview(playing) {
  const result = await apiRequest(`/api/tracks/${encodeURIComponent(playing.id)}/review`);
  const { track } = result;
  const changed = playing.reviewVersion
    ? playing.reviewVersion !== track.reviewVersion
    : playing.title !== track.title || (playing.ytmVideoId || "") !== (track.ytmVideoId || "") ||
      (playing.audioFileId || "") !== (track.audioFileId || "");
  if (changed) throw new Error("Версія треку змінилася. Оновіть дані перед перевіркою.");
  return result;
}

export async function verifyTrack(track) {
  const path = `/api/tracks/${encodeURIComponent(track.id)}`;
  const version = track.reviewVersion || (await loadReview(track)).track.reviewVersion;
  const result = await apiRequest(path + "/verify", { method: "POST", body: { version } });
  for (const current of [store.radio.current, ...store.personal.tracks]) {
    if (current?.id === track.id && !current.alternatePlayback && current.reviewVersion === version) {
      current.verified = true;
    }
  }
  emit("trackReview");
  fetchCatalog(result.catalogVersion).catch(() => {});
  showToast("Трек верифіковано", "ok");
}

export async function unverifyTrack(track) {
  const path = `/api/tracks/${encodeURIComponent(track.id)}`;
  const result = await apiRequest(path + "/verify", { method: "DELETE" });
  for (const current of [store.radio.current, ...store.personal.tracks]) {
    if (current?.id === track.id && !current.alternatePlayback) {
      current.verified = false;
    }
  }
  emit("trackReview");
  fetchCatalog(result.catalogVersion).catch(() => {});
  showToast("Верифікацію знято", "info");
}

export async function verifyTrackMood(track) {
  const path = `/api/tracks/${encodeURIComponent(track.id)}/verify-mood`;
  const result = await apiRequest(path, { method: "POST" });
  for (const current of [store.radio.current, ...store.personal.tracks]) {
    if (current?.id === track.id) {
      current.moodLocked = true;
    }
  }
  emit("trackReview");
  fetchCatalog(result.catalogVersion).catch(() => {});
  showToast("Настрій треку верифіковано", "ok");
}

export async function unverifyTrackMood(track) {
  const path = `/api/tracks/${encodeURIComponent(track.id)}/verify-mood`;
  const result = await apiRequest(path, { method: "DELETE" });
  for (const current of [store.radio.current, ...store.personal.tracks]) {
    if (current?.id === track.id) {
      current.moodLocked = false;
    }
  }
  emit("trackReview");
  fetchCatalog(result.catalogVersion).catch(() => {});
  showToast("Верифікацію настрою знято", "info");
}

async function askListener(playing) {
  const path = `/api/tracks/${encodeURIComponent(playing.id)}`;
  const { track, myVote } = await loadReview(playing);
  if (track.verified) {
    showToast("Цей трек уже перевірив адміністратор", "ok");
    return;
  }
  const vote = async (correct) => {
    yes.disabled = no.disabled = true;
    try {
      await apiRequest(path + "/vote", { method: "PUT", body: { version: track.reviewVersion, correct } });
      dialog.close();
      showToast(correct ? "Дякуємо за підтвердження" : "Дякуємо! Трек потрапив на перевірку", "ok");
    } catch (err) {
      yes.disabled = no.disabled = false;
      showToast(err.message, "err");
    }
  };
  const no = h("button", { type: "button", class: "btn", onclick: () => vote(false) }, "Ні, інший трек");
  const yes = h("button", { type: "button", class: "btn accent", onclick: () => vote(true) }, "Так, це він");
  const dialog = openFluentDialog({
    title: "Звучить правильний трек?",
    subtitle: [track.title, track.artistDisplay, track.animeTitle, track.typeLabel].filter(Boolean).join(" · "),
    body: [
      h("p", { class: "text-2" }, myVote == null
        ? "Якщо звучить інша пісня або версія, оберіть «Ні»."
        : `Ви вже відповіли «${myVote ? "Так" : "Ні"}». Можна змінити свій голос.`),
      h("button", { type: "button", class: "btn subtle sm", onclick: () => {
        dialog.close();
        navigate(reportRoute(playing));
      } }, icon("edit", "sm"), "Запропонувати виправлення"),
    ],
    footer: [no, yes],
  });
}

export function createVerifiedTrackBadge(track) {
  if (!track?.verified) return null;
  return h(
    "span",
    {
      class: "track-verified-mark",
      title: "Верифіковано адміністратором",
      "aria-label": "Верифіковано адміністратором",
    },
    icon("verified", "sm"),
  );
}

export function createTrackReviewButtons(track, compact = false, { withLabel = false } = {}) {
  const isAdmin = Boolean(store.session.isAdmin);
  const buttonClass = compact
    ? withLabel ? "btn subtle sm" : "btn subtle icon-only sm"
    : withLabel ? "btn" : "btn icon-only";
  const label = track.alternatePlayback ? "Грає резервна версія. Про помилку можна повідомити у скарзі"
    : track.verified ? (isAdmin ? "Зняти верифікацію треку" : "Верифіковано адміністратором")
    : isAdmin ? "Верифікувати трек" : "Перевірити трек";
  const verifyShortLabel = track.verified
    ? (isAdmin ? "Зняти верифікацію" : "Верифіковано")
    : isAdmin ? "Верифікувати трек" : "Перевірити трек";
  const verify = h("button", {
    type: "button", class: buttonClass + (track.verified ? " track-verified" : ""),
    title: label, "aria-label": label, disabled: Boolean(track.alternatePlayback || (!isAdmin && track.verified)),
    onclick: async () => {
      verify.disabled = true;
      try {
        if (store.session.isAdmin) {
          if (track.verified) await unverifyTrack(track);
          else await verifyTrack(track);
        } else {
          await askListener(track);
        }
      } catch (err) {
        showToast(err.message, "err");
      } finally {
        verify.disabled = Boolean(track.alternatePlayback || (!store.session.isAdmin && track.verified));
      }
    },
  }, icon("verified", "sm"), withLabel ? verifyShortLabel : null);
  const report = h("button", {
    type: "button", class: buttonClass, title: "Поскаржитися на трек", "aria-label": "Поскаржитися на трек",
    onclick: () => navigate(reportRoute(track)),
  }, icon("error", "sm"), withLabel ? "Поскаржитися на трек" : null);
  return [verify, report];
}
