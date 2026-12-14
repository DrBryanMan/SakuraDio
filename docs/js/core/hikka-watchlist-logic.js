/** Pure domain helpers for Hikka watchlist sync prompts, status labels, and user preference rules. */

export const HIKKA_WATCHLIST_MODES = ["always", "ask", "never"];

export const HIKKA_WATCHLIST_MODE_OPTIONS = [
  {
    id: "always",
    label: "Завжди додавати",
    hint: "При додаванні треку в «Обране» тайтл автоматично додається у «Заплановано» на Hikka (якщо його ще немає у списках).",
  },
  {
    id: "ask",
    label: "Завжди питати",
    hint: "Після додавання треку в «Обране» показувати картку з інформацією про тайтл і пропозицією додати в «Заплановано» або відновити перегляд.",
  },
  {
    id: "never",
    label: "Не додавати",
    hint: "Не показувати діалог і не змінювати списки Hikka при додаванні треків в «Обране».",
  },
];

export const HIKKA_WATCH_STATUS_LABELS = {
  completed: "Переглянуто",
  watching: "Дивлюсь",
  planned: "Заплановано",
  on_hold: "Відкладено",
  dropped: "Кинуто",
};

export function normalizeHikkaWatchlistMode(raw) {
  const cleaned = String(raw || "").trim().toLowerCase();
  return HIKKA_WATCHLIST_MODES.includes(cleaned) ? cleaned : "ask";
}

export function getHikkaWatchlistModeMeta(mode) {
  const norm = normalizeHikkaWatchlistMode(mode);
  return HIKKA_WATCHLIST_MODE_OPTIONS.find((opt) => opt.id === norm) || HIKKA_WATCHLIST_MODE_OPTIONS[1];
}

export function formatHikkaWatchStatusLabel(status) {
  const key = String(status || "").trim().toLowerCase();
  return HIKKA_WATCH_STATUS_LABELS[key] || "";
}

export function formatHikkaEpisodesProgress(watchEntry, anime) {
  const watched = Number(watchEntry?.episodes || 0);
  const total = Number(anime?.episodes || anime?.episodesReleased || 0);
  if (watched > 0 && total > 0) return `${watched} / ${total} еп.`;
  if (watched > 0) return `${watched} еп.`;
  if (total > 0) return `0 / ${total} еп.`;
  return "";
}

export function shouldRunHikkaFavoriteHook(user) {
  if (!user || !user.hasHikka) return false;
  return normalizeHikkaWatchlistMode(user.hikkaWatchlistMode) !== "never";
}

export function resolveHikkaRuleOnSubmit({ dontAskChecked = false, selectedRule = "never" } = {}) {
  if (!dontAskChecked) return null;
  const cleaned = String(selectedRule || "").trim().toLowerCase();
  return cleaned === "always" ? "always" : "never";
}

export function buildHikkaWatchlistPromptCopy(checkResult, track) {
  const action = String(checkResult?.action || "");
  const hikkaHandle = checkResult?.hikkaUsername ? `@${checkResult.hikkaUsername}` : "Hikka";
  const animeTitle = checkResult?.anime?.displayTitle || checkResult?.anime?.titleUa || checkResult?.anime?.title || track?.animeTitle || "цей тайтл";

  if (action === "reauth") {
    return {
      mode: "reauth",
      heading: "Оновіть доступ до списків Hikka",
      promptText: `Ваш акаунт ${hikkaHandle} прив'язано раніше лише для профілю. Підтвердіть дозволи списків перегляду на Hikka, щоб перевіряти переглянуті тайтли та додавати нові у «Заплановано».`,
      primaryLabel: "Підтвердити на Hikka",
      secondaryLabel: "Не зараз",
      targetStatus: null,
      statusBadge: null,
      statusTone: "caution",
      animeTitle,
    };
  }

  if (action === "prompt_resume") {
    const curStatus = String(checkResult?.watchStatus || "").toLowerCase();
    const statusLabel = formatHikkaWatchStatusLabel(curStatus) || "списку";
    const progress = formatHikkaEpisodesProgress(checkResult?.watchEntry, checkResult?.anime);
    const badgeText = progress ? `${statusLabel} · ${progress}` : statusLabel;
    return {
      mode: "prompt_resume",
      heading: animeTitle,
      promptText:
        curStatus === "dropped"
          ? `Тайтл зараз у списку «Кинуто»${progress ? ` (${progress})` : ""} на ${hikkaHandle}. Відновити перегляд?`
          : `Тайтл зараз у списку «Відкладено»${progress ? ` (${progress})` : ""} на ${hikkaHandle}. Відновити перегляд?`,
      primaryLabel: "Відновити перегляд",
      secondaryLabel: "Не зараз",
      targetStatus: "watching",
      statusBadge: badgeText,
      statusTone: curStatus === "dropped" ? "critical" : "caution",
      animeTitle,
    };
  }

  return {
    mode: "prompt_plan",
    heading: animeTitle,
    promptText: `Додати «${animeTitle}» у «Заплановано» на ваш акаунт Hikka (${hikkaHandle})?`,
    primaryLabel: "Запланувати на Hikka",
    secondaryLabel: "Не зараз",
    targetStatus: "planned",
    statusBadge: null,
    statusTone: "accent",
    animeTitle,
  };
}
