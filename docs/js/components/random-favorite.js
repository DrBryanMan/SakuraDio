import { h, icon } from "../core/dom.js";
import { pickRandomAvailableTrack } from "../core/profile-logic.js";
import { getServerNowMs, store } from "../core/store.js";
import { quickOrderTrack } from "./order-dialog.js";
import { showToast } from "./toast.js";

export function createRandomFavoriteButton(beforeOrder) {
  if (!store.session.user) return null;
  const label = "Замовити випадковий трек з обраного";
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
        const favorites = store.catalog.animes.flatMap((anime) =>
          (anime.tracks || []).filter((track) => ids.has(track.id)),
        );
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
