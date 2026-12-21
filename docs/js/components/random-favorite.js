import { h, icon } from "../core/dom.js";
import { pickRandomAvailableTrack } from "../core/profile-logic.js";
import { getAllTracksFlat, getServerNowMs, isPersonalStreamActive, store } from "../core/store.js";
import { playPersonalTrack } from "../core/audio.js";
import { isTrackPlayableForPersonal } from "../core/personal-player-logic.js";
import { quickOrderTrack } from "./order-dialog.js";
import { showToast } from "./toast.js";

export function createRandomFavoriteButton(beforeOrder) {
  if (!store.session.user) return null;
  const personalMode = isPersonalStreamActive();
  const label = personalMode
    ? "Відтворити випадковий трек з обраного"
    : "Замовити випадковий трек з обраного";
  return h(
    "button",
    {
      type: "button",
      class: "btn accent icon-only random-favorite",
      title: label,
      "aria-label": label,
      onclick: () => {
        const ids = store.session.favoriteTrackIds;
        if (!ids.size) {
          showToast("В обраному ще немає треків", "info");
          return;
        }
        const favorites = getAllTracksFlat().filter((track) => ids.has(track.id));
        if (isPersonalStreamActive()) {
          const playable = favorites.filter(isTrackPlayableForPersonal);
          if (!playable.length) {
            showToast("В обраному немає доступних для відтворення треків", "info");
            return;
          }
          const picked = playable[Math.floor(Math.random() * playable.length)];
          beforeOrder?.();
          playPersonalTrack(picked);
          return;
        }
        const picked = pickRandomAvailableTrack(favorites, store.radio, getServerNowMs());
        if (!picked) {
          showToast("В обраному зараз немає доступних для замовлення треків", "info");
          return;
        }
        beforeOrder?.();
        quickOrderTrack(picked);
      },
    },
    icon("dice", "sm"),
  );
}
