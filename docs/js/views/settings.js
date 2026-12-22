/** Settings view (/settings): Appearance, Nickname Source (Hikka vs Custom), Local Login/Password, Hikka Link, Volume, Admin-only Tunnel URL. */

import { h, icon, syncSliderFill, tierIcon } from "../core/dom.js";
import { createDiagnosticsPanel } from "../components/diagnostics-panel.js";
import { createUiPrefsSettingsSection } from "../components/ui-prefs-settings.js";
import { getVoteMode, saveVoteMode } from "../core/vote-preference.js";
import { t } from "../i18n/uk.js";
import { getServerNowMs, hasPremiumAccess, store, subscribe } from "../core/store.js";
import { getApiBaseUrl, mediaUrl, setCustomServerUrl } from "../core/config.js";
import {
  adminLogin,
  adminLogout,
  apiRequest,
  fetchCatalog,
  fetchSession,
  setBetaFreeBlossomApi,
  setBroadcastPausedApi,
  updateGuestNick,
  updateHikkaWatchlistSettingsApi,
} from "../core/api.js";
import {
  getHikkaPromptStyle,
  getHikkaWatchlistModeMeta,
  HIKKA_PROMPT_STYLE_OPTIONS,
  HIKKA_WATCHLIST_MODE_OPTIONS,
  normalizeHikkaWatchlistMode,
  setHikkaPromptStyle,
} from "../core/hikka-watchlist-logic.js";
import { formatGuestCooldownRemaining } from "../core/chat-logic.js";
import {
  ACCENT_PRESETS,
  applyAccentHue,
  applyAnimeTitleLang,
  applyColorScheme,
  applyHolidayGarland,
  applyHolidayMode,
  applyPerfMode,
  applyPlayerLayout,
  getAccentHue,
  getAnimeTitleLang,
  getColorScheme,
  getHolidayGarland,
  getHolidayMode,
  getHolidayTimerConfig,
  getHolidayTimerPresetMeta,
  getHolidayTimerStyleMeta,
  getPerfPreference,
  getPlayerLayout,
  hexToOklchHue,
  HOLIDAY_GARLANDS,
  isPresetAccentHue,
  oklchHueToHex,
  onThemeChange,
} from "../core/theme.js";
import { getDefaultVolume, setDefaultVolume } from "../core/audio.js";
import {
  formatVisualizerComboLabel,
  getVisualizerConfig,
  onVisualizerChange,
  VISUALIZER_PLACEMENTS,
  VISUALIZER_STYLES,
} from "../core/visualizer-engine.js";
import { reconnectWsFresh } from "../core/ws.js";
import {
  createTelegramLink,
  fetchTelegramStatus,
  getBrowserNotificationPermission,
  getNotificationChannelPrefs,
  isBrowserNotificationsEnabled,
  isBrowserNotificationsSupported,
  isInAppNotificationToastsEnabled,
  isTelegramNotificationsEnabled,
  NOTIFICATION_KIND_OPTIONS,
  requestBrowserNotificationPermission,
  sendTestBrowserNotification,
  sendTestTelegramNotification,
  setBrowserNotificationsEnabled,
  setInAppNotificationToastsEnabled,
  setNotificationKindChannelEnabled,
  setTelegramNotificationsEnabled,
  unlinkTelegram,
} from "../core/notifications.js";
import {
  canInstallPwa,
  isPwaInstalled,
  onPwaStateChange,
  promptPwaInstall,
} from "../core/pwa.js";
import { isDocumentPiPSupported, isPiPOpen, onPiPStateChange, togglePiPPlayer } from "../components/pip-player.js";
import { isLiveReactionsVisible, setLiveReactionsVisible } from "../components/live-reactions.js";
import { navigate } from "../core/router.js";
import { openConfirmDialog } from "../components/dialog.js";
import { openAuthDialog, startHikkaOAuthRedirect } from "../components/auth-dialog.js";
import { resolveEffectiveHolidayTimer } from "../components/holiday.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { showToast } from "../components/toast.js";

export function mountSettingsView(container) {
  let pendingNickSource = null;
  let lastBroadcastPaused = Boolean(store.radio.broadcastPaused);
  let isAdjustingCustomAccent = false;
  let activeAnchorId = "settings-appearance";
  let anchorObserver = null;
  let handledInitialHash = false;
  let pendingTgLink = null;
  let tgLinkBusy = false;
  let tgTestBusy = false;
  let tgPollTimer = null;

  const stopTgPoll = () => {
    if (tgPollTimer) {
      clearInterval(tgPollTimer);
      tgPollTimer = null;
    }
  };

  const checkTgLinkStatus = async ({ silent = true } = {}) => {
    if (!store.session.user) return false;
    try {
      const st = await fetchTelegramStatus();
      if (st?.hasTelegram) {
        pendingTgLink = null;
        stopTgPoll();
        store.session.user = {
          ...store.session.user,
          hasTelegram: true,
          telegramUsername: st.telegramUsername || null,
          telegramLinkedAt: st.telegramLinkedAt || Date.now(),
        };
        if (!silent) showToast("Telegram успішно прив'язано!", "ok");
        render();
        return true;
      }
      if (!silent) showToast("Очікуємо підтвердження в боті Telegram…", "info");
    } catch {
      if (!silent) showToast("Не вдалося перевірити статус прив'язки Telegram", "err");
    }
    return false;
  };

  const startTgPoll = () => {
    stopTgPoll();
    tgPollTimer = setInterval(() => {
      if (!pendingTgLink || !store.session.user || store.session.user.hasTelegram) {
        stopTgPoll();
        return;
      }
      if (pendingTgLink.expiresAt && Date.now() >= pendingTgLink.expiresAt) {
        pendingTgLink = null;
        stopTgPoll();
        render();
        return;
      }
      checkTgLinkStatus({ silent: true });
    }, 4000);
  };

  let anchorResizeObserver = null;
  const disconnectAnchorObserver = () => {
    if (anchorObserver) {
      anchorObserver.disconnect();
      anchorObserver = null;
    }
    if (anchorResizeObserver) {
      anchorResizeObserver.disconnect();
      anchorResizeObserver = null;
    }
  };

  const render = () => {
    const scheme = getColorScheme();
    const canUseCustomAccent = hasPremiumAccess();
    const activeHue = getAccentHue({ allowCustom: canUseCustomAccent });
    const isCustomHueActive = canUseCustomAccent && !isPresetAccentHue(activeHue);
    const playerLayout = getPlayerLayout();
    const perfMode = getPerfPreference();
    const holidayMode = getHolidayMode();
    const holidayGarland = getHolidayGarland();
    const holidayTimerCfg = getHolidayTimerConfig();
    const animeTitleLang = getAnimeTitleLang();
    const canCustomizeVisualizer = canUseCustomAccent;
    const vizCfg = getVisualizerConfig();
    const vizSummary = formatVisualizerComboLabel(vizCfg.placement, vizCfg.style);
    const signedUser = store.session.user;
    const voteMode = getVoteMode(signedUser?.id);
    const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    const systemHint = systemDark ? "зараз темна" : "зараз світла";

    const defaultVolPct = Math.round(getDefaultVolume() * 100);
    const volLabel = h(
      "small",
      null,
      `Стартова гучність при відкритті або оновленні сторінки: ${defaultVolPct}%`,
    );
    const volSlider = h("input", {
      type: "range",
      class: "slider setting-vol-slider",
      min: "0",
      max: "100",
      value: String(defaultVolPct),
      "aria-label": "Гучність за замовчуванням",
      oninput: (e) => {
        const pct = Math.round(Number(e.target.value));
        syncSliderFill(e.target);
        setDefaultVolume(pct / 100);
        volLabel.textContent = `Стартова гучність при відкритті або оновленні сторінки: ${pct}%`;
      },
    });
    syncSliderFill(volSlider);

    // Server/Tunnel URL section — visible ONLY to administrators
    let serverGroup = null;
    if (store.session.isAdmin) {
      const serverInput = h("input", {
        type: "url",
        class: "textbox",
        value: getApiBaseUrl(),
        placeholder: "Порожньо = поточний хост (або https://...trycloudflare.com)",
      });

      const serverStatus = h(
        "span",
        { class: "field-hint" },
        getApiBaseUrl()
          ? `Активний сервер: ${getApiBaseUrl()}`
          : "Використовується поточний сервер (same-origin)",
      );

      const testAndSaveServer = async (urlVal) => {
        setCustomServerUrl(urlVal);
        try {
          const health = await apiRequest("/api/health");
          if (health?.ok) {
            showToast("Підключено до сервера sakuradio.", "ok");
            await Promise.all([fetchSession(), fetchCatalog().catch(() => {})]);
            reconnectWsFresh();
            render();
          }
        } catch (err) {
          showToast(err.message || "Сервер недоступний за цією адресою", "err");
        }
      };

      serverGroup = h(
        "section",
        { id: "settings-server", class: "settings-group" },
        h("h2", null, "Підключення до сервера (лише адмін)"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "setting" },
            icon("globe"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Адреса сервера / тунелю"),
              h("small", null, "Для GitHub Pages вкажіть HTTPS-адресу тунелю (Cloudflare Tunnel). Локально залиште порожнім."),
            ),
          ),
          h(
            "div",
            { style: { padding: "0 16px 16px", display: "grid", gap: "8px" } },
            h(
              "div",
              { class: "inline-row" },
              serverInput,
              h("button", { type: "button", class: "btn accent", onclick: () => testAndSaveServer(serverInput.value) }, "Підключити"),
              h("button", { type: "button", class: "btn", onclick: () => testAndSaveServer("") }, "Локальний"),
            ),
            serverStatus,
          ),
        ),
      );
    }

    let statsGroup = null;
    if (store.session.isAdmin) {
      let resetBtn;
      resetBtn = h(
        "button",
        {
          type: "button",
          class: "btn danger",
          onclick: async () => {
            const ok = await openConfirmDialog({
              title: "Скинути статистику",
              message:
                "Ви впевнені, що хочете повністю скинути статистику замовлень, прослуховувань та історію етеру? Цю дію неможливо скасувати.",
              confirmLabel: "Скинути статистику",
              danger: true,
            });
            if (!ok) return;
            resetBtn.disabled = true;
            try {
              await apiRequest("/api/admin/stats", { method: "DELETE" });
              showToast("Статистику успішно скинуто!", "ok");
            } catch (err) {
              showToast(err.message || "Не вдалося скинути статистику", "err");
            } finally {
              resetBtn.disabled = false;
            }
          },
        },
        icon("trash", "sm"),
        "Скинути статистику",
      );

      statsGroup = h(
        "section",
        { id: "settings-stats", class: "settings-group" },
        h("h2", null, "Статистика (лише адмін)"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "setting" },
            icon("trophy"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Скидання статистики"),
              h(
                "small",
                null,
                "Очистити всю статистику замовлень, прослуховувань та історію відтворень. Акаунти, каталог, обране та чат залишаться без змін. Рандомні пісні у статистиці не враховуються.",
              ),
            ),
            h("div", { class: "setting-control" }, resetBtn),
          ),
        ),
      );
    }

    // Account, Nickname Source & Sign-in Methods
    let accountRows;
    let hikkaWatchlistGroup = null;
    let signInMethodsGroup = null;

    if (signedUser) {
      const activeSource = pendingNickSource || (signedUser.hasHikka ? signedUser.nickSource || "custom" : "custom");
      const customNickInput = h("input", {
        type: "text",
        class: "textbox setting-nick-input",
        value: signedUser.customUsername || (signedUser.nickSource === "custom" ? signedUser.username : ""),
        minlength: 2,
        maxlength: 30,
        placeholder: "Власний нікнейм (2–30 символів)",
      });

      const saveNickSettings = async (source, customVal = null) => {
        try {
          const body = { nickSource: source };
          if (source === "custom") {
            const clean = (customVal ?? customNickInput.value).trim();
            if (clean.length < 2) {
              showToast("Вкажіть власний нікнейм (мін. 2 символи)", "err");
              customNickInput.focus();
              return;
            }
            body.username = clean;
          }
          await apiRequest("/api/me/profile", { method: "PUT", body });
          pendingNickSource = null;
          await fetchSession();
          showToast("Відображуваний нікнейм оновлено!", "ok");
        } catch (err) {
          showToast(err.message || "Не вдалося оновити нікнейм", "err");
        }
      };

      const nickRow = signedUser.hasHikka
        ? h(
            "div",
            { class: "setting", style: { alignItems: "flex-start" } },
            icon("edit"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Відображуваний нікнейм"),
              h(
                "small",
                null,
                "Оберіть, чи показувати ваш нік із Hikka, чи власний нікнейм (раніше створений зберігається).",
              ),
              activeSource === "custom"
                ? h(
                    "div",
                    { class: "inline-row", style: { marginTop: "8px" } },
                    customNickInput,
                    h(
                      "button",
                      {
                        type: "button",
                        class: "btn accent sm",
                        onclick: () => saveNickSettings("custom"),
                      },
                      t.common.save,
                    ),
                  )
                : null,
            ),
            h(
              "div",
              { class: "setting-control" },
              h(
                "div",
                { class: "segmented", role: "radiogroup", "aria-label": "Джерело нікнейму" },
                h(
                  "button",
                  {
                    type: "button",
                    role: "radio",
                    "aria-checked": String(activeSource === "hikka"),
                    onclick: () => saveNickSettings("hikka"),
                  },
                  `Hikka (@${signedUser.hikkaUsername})`,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    role: "radio",
                    "aria-checked": String(activeSource === "custom"),
                    onclick: () => {
                      if (signedUser.customUsername && signedUser.nickSource !== "custom") {
                        saveNickSettings("custom", signedUser.customUsername);
                      } else {
                        pendingNickSource = "custom";
                        render();
                      }
                    },
                  },
                  "Власний нік",
                ),
              ),
            ),
          )
        : h(
            "div",
            { class: "setting" },
            icon("edit"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, "Відображуваний нікнейм"),
              h("small", null, "Ваш постійний унікальний нік в етері, черзі та профілі"),
            ),
            h(
              "div",
              { class: "setting-control" },
              customNickInput,
              h(
                "button",
                {
                  type: "button",
                  class: "btn accent",
                  onclick: () => saveNickSettings("custom"),
                },
                t.common.save,
              ),
            ),
          );

      accountRows = [
        h(
          "div",
          { class: "setting" },
          signedUser.avatar
            ? h("div", { class: "persona" }, h("img", { src: mediaUrl(signedUser.avatar), alt: signedUser.username }))
            : h("div", { class: "persona" }, (signedUser.username || "?").slice(0, 1).toUpperCase()),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, signedUser.username),
            h(
              "small",
              null,
              [
                signedUser.isAdmin ? "Адміністратор" : signedUser.isPremium ? "Premium-учасник" : "Учасник",
                signedUser.hasHikka ? `Hikka: @${signedUser.hikkaUsername}` : null,
                signedUser.hasPassword ? `Логін: ${signedUser.login || signedUser.username}` : null,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              { type: "button", class: "btn accent", onclick: () => navigate("/profile") },
              icon("person", "sm"),
              "Відкрити профіль",
            ),
            h(
              "button",
              {
                type: "button",
                class: "btn danger",
                onclick: async () => {
                  await adminLogout();
                  showToast("Ви вийшли з профілю", "info");
                  render();
                },
              },
              "Вийти",
            ),
          ),
        ),
        nickRow,
      ];

      // Sign-in Methods Group: Local Login/Password + Link/Unlink Hikka
      const loginInput = h("input", {
        type: "text",
        class: "textbox",
        value: signedUser.login || signedUser.username || "",
        minlength: 3,
        maxlength: 40,
        autocomplete: "username",
        placeholder: "Логін для входу (3–40 символів)",
      });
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
        placeholder: signedUser.hasPassword ? "Новий пароль (необов'язково)" : "Пароль (мін. 6 символів)",
      });
      const confirmPassInput = h("input", {
        type: "password",
        class: "textbox",
        autocomplete: "new-password",
        placeholder: "Повторіть пароль",
      });

      const credsForm = h(
        "form",
        {
          class: "form-grid",
          style: { padding: "0 16px 16px" },
          onsubmit: async (e) => {
            e.preventDefault();
            const loginVal = loginInput.value.trim();
            const np = newPassInput.value;
            if (!signedUser.hasPassword && !np) {
              showToast("Вкажіть пароль (мін. 6 символів)", "err");
              newPassInput.focus();
              return;
            }
            if (np && np !== confirmPassInput.value) {
              showToast("Паролі не збігаються", "err");
              confirmPassInput.focus();
              return;
            }
            try {
              const body = {};
              if (loginVal && loginVal !== (signedUser.login || "")) body.login = loginVal;
              if (np) {
                body.newPassword = np;
                if (signedUser.hasPassword) body.currentPassword = curPassInput.value;
              }
              if (!body.login && !body.newPassword) {
                showToast("Немає змін для збереження", "info");
                return;
              }
              await apiRequest("/api/me/profile", { method: "PUT", body });
              await fetchSession();
              showToast(
                signedUser.hasPassword
                  ? "Дані локального входу оновлено!"
                  : "Локальний логін і пароль створено! Тепер можна входити і без Hikka.",
                "ok",
                4200,
              );
              render();
            } catch (err) {
              showToast(err.message || "Не вдалося зберегти дані входу", "err");
            }
          },
        },
        h("div", { class: "field" }, h("label", { class: "req" }, "Логін"), loginInput),
        signedUser.hasPassword
          ? h("div", { class: "field" }, h("label", null, "Поточний пароль (для зміни пароля)"), curPassInput)
          : h("div", { class: "field" }, h("label", { class: "req" }, "Пароль"), newPassInput),
        signedUser.hasPassword
          ? h("div", { class: "field" }, h("label", null, "Новий пароль"), newPassInput)
          : h("div", { class: "field" }, h("label", { class: "req" }, "Підтвердження пароля"), confirmPassInput),
        signedUser.hasPassword
          ? h("div", { class: "field" }, h("label", null, "Підтвердження нового пароля"), confirmPassInput)
          : null,
        h(
          "div",
          { class: "span-2" },
          h(
            "button",
            { type: "submit", class: "btn accent" },
            signedUser.hasPassword ? "Оновити логін / пароль" : "Створити логін і пароль",
          ),
        ),
      );

      const hikkaLinkRow = h(
        "div",
        { class: "setting" },
        hikkaIcon(),
        h(
          "div",
          { class: "setting-text" },
          h("strong", null, "Акаунт Hikka"),
          h(
            "small",
            null,
            signedUser.hasHikka
              ? `Прив'язано @${signedUser.hikkaUsername}.${
                  signedUser.hasPassword
                    ? " Ви можете входити як через Hikka, так і за логіном/паролем."
                    : " Створіть локальний пароль вище, щоб мати резервний вхід або відв'язати Hikka."
                }`
              : "Прив'яжіть свій акаунт Hikka для входу в один клік, синхронізації аватара, вибору ніку та списків перегляду",
          ),
        ),
        h(
          "div",
          { class: "setting-control" },
          signedUser.hasHikka
            ? h(
                "button",
                {
                  type: "button",
                  class: "btn danger",
                  disabled: !signedUser.hasPassword,
                  title: signedUser.hasPassword
                    ? "Відв'язати Hikka від профілю"
                    : "Спочатку створіть локальний логін і пароль",
                  onclick: async () => {
                    const ok = await openConfirmDialog({
                      title: "Відв'язати Hikka",
                      message: `Відв'язати акаунт Hikka (@${signedUser.hikkaUsername}) від вашого профілю? Ви зможете входити за локальним логіном і паролем.`,
                      confirmLabel: "Відв'язати",
                    });
                    if (!ok) return;
                    try {
                      await apiRequest("/api/me/hikka", { method: "DELETE" });
                      await fetchSession();
                      showToast("Акаунт Hikka відв'язано", "info");
                    } catch (err) {
                      showToast(err.message, "err");
                    }
                  },
                },
                "Відв'язати Hikka",
              )
            : h(
                "button",
                { type: "button", class: "btn accent", onclick: () => startHikkaOAuthRedirect({ returnRoute: "/settings" }) },
                hikkaIcon("sm"),
                "Прив'язати акаунт Hikka",
              ),
        ),
      );

      if (signedUser.hasHikka) {
        const wlMode = normalizeHikkaWatchlistMode(signedUser.hikkaWatchlistMode);
        const wlMeta = getHikkaWatchlistModeMeta(wlMode);
        const wlPromptStyle = getHikkaPromptStyle();
        const wlStyleMeta =
          HIKKA_PROMPT_STYLE_OPTIONS.find((opt) => opt.id === wlPromptStyle) || HIKKA_PROMPT_STYLE_OPTIONS[0];
        const wlReady = Boolean(signedUser.hikkaWatchlistReady);
        let savingWlMode = false;

        const saveWlMode = async (nextMode) => {
          if (savingWlMode || nextMode === wlMode) return;
          savingWlMode = true;
          try {
            await updateHikkaWatchlistSettingsApi(nextMode);
            const nextMeta = getHikkaWatchlistModeMeta(nextMode);
            showToast(`Режим списків Hikka: «${nextMeta.label}»`, "ok");
          } catch (err) {
            showToast(err?.message || "Не вдалося оновити налаштування Hikka", "err");
          } finally {
            savingWlMode = false;
          }
        };

        hikkaWatchlistGroup = h(
          "section",
          { id: "settings-hikka", class: "settings-group" },
          h("h2", null, "Списки перегляду Hikka"),
          h(
            "div",
            { class: "card" },
            h(
              "div",
              { class: "setting" },
              icon("calendar"),
              h(
                "div",
                { class: "setting-text" },
                h(
                  "strong",
                  { class: "hikka-wl-setting-title" },
                  "Додавати тайтл у «Заплановано» при додаванні в «Обране»",
                ),
                h(
                  "small",
                  null,
                  `${wlMeta.hint} Тайтли у «Переглянуто», «Дивлюсь» і «Заплановано» пропускаються; для «Відкладено» та «Кинуто» пропонується відновити перегляд.`,
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Режим додавання в списки Hikka" },
                  ...HIKKA_WATCHLIST_MODE_OPTIONS.map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(wlMode === opt.id),
                        onclick: () => saveWlMode(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              icon("viewCompact"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", { class: "hikka-wl-setting-title" }, "Вигляд вікна пропозиції"),
                h("small", null, `${wlStyleMeta.hint} Перемкнути вигляд також можна кнопкою в куті самого вікна.`),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Вигляд вікна пропозиції Hikka" },
                  ...HIKKA_PROMPT_STYLE_OPTIONS.map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(wlPromptStyle === opt.id),
                        onclick: () => {
                          setHikkaPromptStyle(opt.id);
                          render();
                        },
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              hikkaIcon(),
              h(
                "div",
                { class: "setting-text" },
                h(
                  "strong",
                  { class: "hikka-wl-setting-title" },
                  "Доступ до списків перегляду Hikka",
                  h(
                    "span",
                    { class: `badge ${wlReady ? "success" : "caution"}` },
                    wlReady ? "Активний" : "Потрібен дозвіл",
                  ),
                ),
                h(
                  "small",
                  null,
                  wlReady
                    ? `Прив'язано @${signedUser.hikkaUsername} · Дозволи активні й автоматично подовжуються сервером, доки ви не відкличете токен у налаштуваннях Hikka.`
                    : `Акаунт @${signedUser.hikkaUsername} прив'язано без доступу до списків перегляду (або токен відкликано). Підтвердіть дозвіл Hikka, щоб синхронізація запрацювала.`,
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "button",
                  {
                    type: "button",
                    class: `btn ${wlReady ? "subtle" : "accent"}`,
                    onclick: () => startHikkaOAuthRedirect({ returnRoute: "/settings" }),
                  },
                  hikkaIcon("sm"),
                  wlReady ? "Оновити дозвіл" : "Підтвердити на Hikka",
                ),
              ),
            ),
          ),
        );
      }

      signInMethodsGroup = h(
        "section",
        { id: "settings-signin", class: "settings-group" },
        h("h2", null, "Способи входу"),
        h(
          "div",
          { class: "card" },
          h(
            "div",
            { class: "setting" },
            icon("person"),
            h(
              "div",
              { class: "setting-text" },
              h("strong", null, signedUser.hasPassword ? "Локальний вхід (логін і пароль)" : "Створити логін і пароль"),
              h(
                "small",
                null,
                signedUser.hasPassword
                  ? `Активний логін: ${signedUser.login || signedUser.username}. Можна змінити логін або пароль нижче.`
                  : "Ви увійшли через Hikka. Задайте логін і пароль, щоб входити також звичайним способом.",
              ),
            ),
          ),
          credsForm,
          hikkaLinkRow,
        ),
      );
    } else {
      const guestNickInput = h("input", {
        type: "text",
        class: "textbox setting-nick-input",
        value: store.nick || "",
        maxlength: 30,
        placeholder: "Анонім",
      });

      const guestCooldown = formatGuestCooldownRemaining(store.guest?.nextNickChangeAt, getServerNowMs());
      let guestSaveBtn;
      guestSaveBtn = h(
        "button",
        {
          type: "button",
          class: "btn",
          onclick: async () => {
            guestSaveBtn.disabled = true;
            try {
              const res = await updateGuestNick(guestNickInput.value.trim());
              const finalNick = res?.guest?.nick || store.nick || t.common.anonymous;
              showToast(`Нік збережено: ${finalNick}`, "ok");
            } catch (err) {
              showToast(err?.message || "Не вдалося зберегти нік", "err");
              guestNickInput.value = store.nick || "";
            } finally {
              guestSaveBtn.disabled = false;
            }
          },
        },
        t.common.save,
      );

      accountRows = [
        h(
          "div",
          { class: "setting" },
          icon("person"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Профіль учасника"),
            h("small", null, "Увійдіть або зареєструйтесь (локально чи через Hikka), щоб зберігати «Обране» та закріпити свій нікнейм"),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              { type: "button", class: "btn accent", onclick: () => openAuthDialog({ initialTab: "login" }) },
              "Увійти / Реєстрація",
            ),
            h(
              "button",
              { type: "button", class: "btn", onclick: () => startHikkaOAuthRedirect() },
              hikkaIcon("sm"),
              "Hikka",
            ),
          ),
        ),
        h(
          "div",
          { class: "setting" },
          icon("edit"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Нікнейм гостя в етері"),
            h(
              "small",
              null,
              guestCooldown
                ? `Наступна зміна ніку буде доступна через ${guestCooldown} (раз на 4 год, відмінність > 50%).`
                : "Ім'я для чату, черги замовлень і заявок. Змінювати можна раз на 4 год (відмінність > 50%, повторний нік — раз на добу).",
            ),
          ),
          h("div", { class: "setting-control" }, guestNickInput, guestSaveBtn),
        ),
      ];
    }

    // Admin auth card
    let adminCard;
    if (store.session.isAdmin) {
      const isPaused = Boolean(store.radio.broadcastPaused);
      const isBetaBlossom = Boolean(store.session.betaFreeBlossom);
      let broadcastBtn;
      broadcastBtn = h(
        "button",
        {
          type: "button",
          class: `btn ${isPaused ? "accent" : "danger"}`,
          onclick: async () => {
            broadcastBtn.disabled = true;
            try {
              await setBroadcastPausedApi(!isPaused);
            } catch (err) {
              showToast(err.message || "Не вдалося змінити стан етеру", "err");
            } finally {
              if (broadcastBtn.isConnected) broadcastBtn.disabled = false;
            }
          },
        },
        icon(isPaused ? "play" : "pause", "sm"),
        isPaused ? t.radio.resumeBroadcast : t.radio.pauseBroadcast,
      );

      let betaBlossomBtn;
      betaBlossomBtn = h(
        "button",
        {
          type: "button",
          class: `btn ${isBetaBlossom ? "accent" : ""}`,
          onclick: async () => {
            betaBlossomBtn.disabled = true;
            try {
              await setBetaFreeBlossomApi(!isBetaBlossom);
              showToast(
                !isBetaBlossom
                  ? "Бета-доступ до Blossom увімкнено для всіх"
                  : "Бета-доступ до Blossom вимкнено — діють звичайні рівні",
                "ok",
              );
            } catch (err) {
              showToast(err.message || "Не вдалося змінити бета-доступ", "err");
            } finally {
              if (betaBlossomBtn.isConnected) betaBlossomBtn.disabled = false;
            }
          },
        },
        isBetaBlossom ? "Увімкнено (Бета)" : "Вимкнено",
      );

      const resolvedTimer = resolveEffectiveHolidayTimer(new Date(), holidayTimerCfg);
      const timerPresetMeta = getHolidayTimerPresetMeta(resolvedTimer.activePreset);
      const timerStyleMeta = getHolidayTimerStyleMeta(holidayTimerCfg.style);
      let timerSummary;
      if (resolvedTimer.autoActivated) {
        timerSummary = `Автоактивно: ${timerPresetMeta.label} · ${timerStyleMeta.label}`;
      } else if (!resolvedTimer.visible) {
        if (holidayTimerCfg.autoSchedule && resolvedTimer.nextScheduled) {
          const nextMeta = getHolidayTimerPresetMeta(resolvedTimer.nextScheduled.presetId);
          const nextDate = new Date(resolvedTimer.nextScheduled.startsAtMs).toLocaleDateString("uk-UA", {
            day: "2-digit",
            month: "2-digit",
          });
          timerSummary = `Вимкнено · автозапуск ${nextMeta.label} з ${nextDate}`;
        } else {
          timerSummary = "Вимкнено — таймер у шапці приховано для всіх слухачів";
        }
      } else {
        const autoSuffix = holidayTimerCfg.autoSchedule ? ` · авто за ${holidayTimerCfg.autoLeadDays} дн` : "";
        timerSummary = `Активно: ${holidayTimerCfg.targetLabel || timerPresetMeta.label} · ${timerStyleMeta.label}${autoSuffix}`;
      }

      adminCard = h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "setting" },
          icon("shield"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Адміністратор"),
            h("small", null, "Доступна вкладка «Адмінка», парсер AnimeThemes/Hikka, налаштування тунелю та заміна версій YTM"),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              { type: "button", class: "btn accent", onclick: () => navigate("/admin") },
              icon("shield", "sm"),
              "Відкрити адмінку",
            ),
            !signedUser
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "btn danger",
                    onclick: async () => {
                      await adminLogout();
                      showToast("Ви вийшли з режиму адміністратора", "info");
                      render();
                    },
                  },
                  "Вийти",
                )
              : null,
          ),
        ),
        h(
          "div",
          { class: "setting" },
          icon(isPaused ? "pause" : "radio"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Керування етером"),
            h(
              "small",
              null,
              isPaused
                ? "Етер зараз на паузі — черга замовлень відкрита"
                : "Етер активний — можна поставити на паузу, щоб не грав рандом",
            ),
          ),
          h("div", { class: "setting-control" }, broadcastBtn),
        ),
        h(
          "div",
          { class: "setting" },
          icon("star"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Бета-доступ до Blossom"),
            h(
              "small",
              null,
              isBetaBlossom
                ? "Усі функції Blossom (акцентний колір, повний візуалізатор, особистий потік) тимчасово відкриті для всіх."
                : "Вимкнено — функції Blossom доступні відповідно до рівня підписки кожного учасника.",
            ),
          ),
          h("div", { class: "setting-control" }, betaBlossomBtn),
        ),
        h(
          "div",
          { class: "setting" },
          icon("snowflake"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Таймер події"),
            h("small", null, timerSummary),
          ),
          h(
            "div",
            { class: "setting-control" },
            h(
              "button",
              {
                type: "button",
                class: "btn accent",
                onclick: () => navigate("/settings/timer"),
              },
              "Налаштувати",
              icon("chevronRight", "sm"),
            ),
          ),
        ),
      );
    } else {
      const userInput = h("input", {
        type: "text",
        class: "textbox",
        placeholder: "Логін (якщо задано в .env)",
        autocomplete: "username",
      });
      const passInput = h("input", {
        type: "password",
        class: "textbox",
        placeholder: "Пароль або токен адміністратора з .env",
        autocomplete: "current-password",
      });

      const loginForm = h(
        "form",
        {
          class: "inline-row",
          style: { width: "100%", padding: "0 16px 16px" },
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              await adminLogin({
                username: userInput.value.trim(),
                password: passInput.value,
                token: passInput.value,
              });
              showToast("Вхід адміністратора виконано!", "ok");
              render();
            } catch (err) {
              showToast(err.message || "Невірний пароль", "err");
            }
          },
        },
        store.session.requiresUsername ? userInput : null,
        passInput,
        h("button", { type: "submit", class: "btn" }, icon("shield", "sm"), "Увійти як адмін"),
      );

      adminCard = h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "setting" },
          icon("shield"),
          h(
            "div",
            { class: "setting-text" },
            h("strong", null, "Резервний вхід адміністратора"),
            h("small", null, "Вхід по паролю/токену з .env (або вкажіть свій нік у ADMIN_HIKKA_USERNAME / ADMIN_USERNAME)"),
          ),
        ),
        loginForm,
      );
    }

    const swatchButtons = [];
    const customHueValueEl = h("span", { class: "accent-custom-deg num" }, `${activeHue}°`);
    const customColorInput = h("input", {
      type: "color",
      class: "accent-color-input",
      value: oklchHueToHex(activeHue),
      "aria-label": "Обрати довільний акцентний колір",
      title: "Палітра кольорів",
      oninput: (e) => {
        const pickedHue = hexToOklchHue(e.target.value);
        if (!pickedHue) return;
        isAdjustingCustomAccent = true;
        applyAccentHue(pickedHue, { allowCustom: canUseCustomAccent });
        customHueSlider.value = pickedHue;
        customHueValueEl.textContent = `${pickedHue}°`;
        swatchButtons.forEach(({ btn, hue }) => btn.setAttribute("aria-pressed", String(hue === pickedHue)));
      },
      onchange: () => {
        isAdjustingCustomAccent = false;
        render();
      },
    });
    const customHueSlider = h("input", {
      type: "range",
      class: "accent-hue-slider",
      min: "0",
      max: "359",
      value: activeHue,
      "aria-label": "Відтінок акцентного кольору (0–359°)",
      oninput: (e) => {
        const nextHue = String(e.target.value);
        isAdjustingCustomAccent = true;
        applyAccentHue(nextHue, { allowCustom: canUseCustomAccent });
        customHueValueEl.textContent = `${nextHue}°`;
        customColorInput.value = oklchHueToHex(nextHue);
        swatchButtons.forEach(({ btn, hue }) => btn.setAttribute("aria-pressed", String(hue === nextHue)));
      },
      onchange: () => {
        isAdjustingCustomAccent = false;
        render();
      },
    });

    const accentSettingRow = h(
      "div",
      { class: "setting setting-accent" },
      icon("color"),
      h(
        "div",
        { class: "setting-text" },
        h(
          "strong",
          { class: "vs-entry-title" },
          "Акцентний колір",
          h("span", { class: "badge accent vs-premium-badge", title: "Вільний вибір кольору доступний від рівня Blossom Sakura" }, tierIcon("sakura", "sm"), "Sakura+"),
          isCustomHueActive
            ? h("span", { class: "badge accent num" }, `Власний · ${activeHue}°`)
            : null,
        ),
        h(
          "small",
          null,
          canUseCustomAccent
            ? "Оберіть готовий пресет або будь-який власний відтінок — застосовується до інтерфейсу та візуалізатора"
            : "Застосовується до елементів інтерфейсу та градієнта візуалізатора. Вільний вибір кольору доступний із Blossom Sakura.",
        ),
        canUseCustomAccent
          ? h(
              "div",
              { class: "accent-custom-bar" },
              h(
                "label",
                { class: "accent-color-well", title: "Вибрати колір із палітри" },
                customColorInput,
                h("span", { class: "accent-color-well-swatch", "aria-hidden": "true" }),
              ),
              customHueSlider,
              customHueValueEl,
            )
          : h(
              "div",
              { class: "accent-custom-locked" },
              h("span", { class: "badge accent vs-premium-badge" }, tierIcon("sakura", "sm"), "Blossom"),
              h("span", null, "Вільна палітра та повзунок відтінку від рівня Sakura"),
              h(
                "button",
                {
                  type: "button",
                  class: "btn subtle sm",
                  onclick: () => navigate("/premium"),
                },
                "Відкрити Blossom",
                icon("chevronRight", "sm"),
              ),
            ),
      ),
      h(
        "div",
        { class: "setting-control" },
        h(
          "div",
          { class: "swatch-row" },
          ...ACCENT_PRESETS.map((preset) => {
            const btn = h("button", {
              type: "button",
              class: "swatch",
              title: preset.label,
              "aria-label": preset.label,
              "aria-pressed": String(activeHue === preset.hue),
              style: { "--swatch-hue": preset.hue },
              onclick: () => applyAccentHue(preset.hue, { allowCustom: canUseCustomAccent }),
            });
            swatchButtons.push({ btn, hue: preset.hue });
            return btn;
          }),
        ),
      ),
    );

    const anchorDefs = [
      { id: "settings-appearance", label: "Вигляд", iconEl: icon("dark", "sm") },
      { id: "settings-ui", label: "Кнопки", iconEl: icon("more", "sm") },
      { id: "settings-audio", label: "Профіль", iconEl: icon("volumeHigh", "sm") },
      { id: "settings-app", label: "Сповіщення", iconEl: icon("bell", "sm") },
      hikkaWatchlistGroup ? { id: "settings-hikka", label: "Hikka", iconEl: hikkaIcon("sm") } : null,
      signInMethodsGroup ? { id: "settings-signin", label: "Вхід", iconEl: icon("lock", "sm") } : null,
      statsGroup ? { id: "settings-stats", label: "Статистика", iconEl: icon("trophy", "sm") } : null,
      serverGroup ? { id: "settings-server", label: "Сервер", iconEl: icon("globe", "sm") } : null,
      { id: "settings-diagnostics", label: "Діагностика", iconEl: icon("settings", "sm") },
      { id: "settings-admin", label: "Адмін", iconEl: icon("shield", "sm") },
    ].filter(Boolean);

    if (!anchorDefs.some((a) => a.id === activeAnchorId)) {
      activeAnchorId = anchorDefs[0]?.id || "settings-appearance";
    }

    const anchorLinkMap = new Map();
    const syncActiveAnchor = (nextId, { scrollPill = false } = {}) => {
      if (!nextId || !anchorLinkMap.has(nextId)) return;
      activeAnchorId = nextId;
      anchorLinkMap.forEach((linkEl, id) => {
        const active = id === nextId;
        linkEl.classList.toggle("is-active", active);
        linkEl.setAttribute("aria-current", active ? "true" : "false");
        if (active && scrollPill) {
          linkEl.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      });
    };

    const scrollToSection = (id, { updateHash = true } = {}) => {
      const target = container.querySelector(`#${id}`);
      if (!target) return;
      syncActiveAnchor(id, { scrollPill: true });
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      if (updateHash && window.location.hash !== `#${id}`) {
        try {
          window.history.replaceState(null, "", `#${id}`);
        } catch {}
      }
    };

    const anchorTrack = h(
      "div",
      { class: "settings-anchor-track" },
      ...anchorDefs.map((item) => {
        const link = h(
          "a",
          {
            href: `#${item.id}`,
            class: `settings-anchor-link${item.id === activeAnchorId ? " is-active" : ""}`,
            "aria-current": item.id === activeAnchorId ? "true" : "false",
            onclick: (e) => {
              e.preventDefault();
              scrollToSection(item.id);
            },
          },
          item.iconEl,
          h("span", null, item.label),
        );
        anchorLinkMap.set(item.id, link);
        return link;
      }),
    );

    const prevArrowBtn = h(
      "button",
      {
        type: "button",
        class: "settings-anchor-arrow",
        "aria-label": "Прокрутити розділи вліво",
        title: "Вліво",
        onclick: () => {
          anchorTrack.scrollBy({ left: -Math.max(180, Math.round(anchorTrack.clientWidth * 0.6)), behavior: "smooth" });
        },
      },
      icon("chevronRight", "sm"),
    );
    const nextArrowBtn = h(
      "button",
      {
        type: "button",
        class: "settings-anchor-arrow",
        "aria-label": "Прокрутити розділи вправо",
        title: "Вправо",
        onclick: () => {
          anchorTrack.scrollBy({ left: Math.max(180, Math.round(anchorTrack.clientWidth * 0.6)), behavior: "smooth" });
        },
      },
      icon("chevronRight", "sm"),
    );
    const fadeLeft = h("div", { class: "settings-anchor-fade is-left" }, prevArrowBtn);
    const fadeRight = h("div", { class: "settings-anchor-fade is-right" }, nextArrowBtn);

    const syncAnchorScrollFades = () => {
      const canScroll = anchorTrack.scrollWidth > anchorTrack.clientWidth + 2;
      const showLeft = canScroll && anchorTrack.scrollLeft > 2;
      const showRight = canScroll && anchorTrack.scrollLeft + anchorTrack.clientWidth < anchorTrack.scrollWidth - 2;
      fadeLeft.classList.toggle("is-visible", showLeft);
      fadeRight.classList.toggle("is-visible", showRight);
      prevArrowBtn.tabIndex = showLeft ? 0 : -1;
      nextArrowBtn.tabIndex = showRight ? 0 : -1;
    };

    anchorTrack.addEventListener("scroll", syncAnchorScrollFades, { passive: true });
    anchorTrack.addEventListener(
      "wheel",
      (e) => {
        if (anchorTrack.scrollWidth <= anchorTrack.clientWidth + 2) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          anchorTrack.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );

    const anchorNav = h(
      "nav",
      { class: "settings-anchor-nav", "aria-label": "Швидкий перехід до розділів налаштувань" },
      anchorTrack,
      fadeLeft,
      fadeRight,
    );

    const prevAnchorScrollLeft = container.querySelector(".settings-anchor-track")?.scrollLeft || 0;
    disconnectAnchorObserver();
    if (typeof ResizeObserver === "function") {
      anchorResizeObserver = new ResizeObserver(syncAnchorScrollFades);
      anchorResizeObserver.observe(anchorTrack);
    }

    container.replaceChildren(
      h(
        "header",
        { class: "page-head settings-page-head" },
        h(
          "div",
          { class: "grow" },
          h("h1", null, t.nav.settings),
          h("p", null, "Персоналізація Fluent UI, профіль слухача, способи входу та адміністрування"),
        ),
      ),
      anchorNav,
      h(
        "div",
        { class: "settings-stack" },
        h(
          "section",
          { id: "settings-appearance", class: "settings-group" },
          h("h2", null, "Зовнішній вигляд"),
          h(
            "div",
            { class: "card" },
            h(
              "div",
              { class: "setting" },
              icon("dark"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Тема оформлення"),
                h("small", null, `Системна (${systemHint}), світла або темна тема Windows 11`),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Тема оформлення" },
                  ...[
                    { id: "system", label: "Системна" },
                    { id: "light", label: "Світла" },
                    { id: "dark", label: "Темна" },
                  ].map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(scheme === opt.id),
                        onclick: () => applyColorScheme(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            accentSettingRow,
            h(
              "div",
              { class: "setting" },
              icon("globe"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Оригінальна назва тайтлів"),
                h(
                  "small",
                  null,
                  "Оберіть, яку назву (окрім української) відображати на картках та використовувати для сортування за оригіналом",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Оригінальна назва тайтлів" },
                  ...[
                    { id: "en", label: "Англійська" },
                    { id: "ja", label: "Японська (Romaji)" },
                  ].map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(animeTitleLang === opt.id),
                        onclick: () => applyAnimeTitleLang(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              icon("playerLayout"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Вигляд плеєра"),
                h("small", null, "Плаваючий блок або закріплена панель на всю нижню частину сторінки до бічної панелі"),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Вигляд плеєра" },
                  ...[
                    { id: "floating", label: "Плаваючий" },
                    { id: "docked", label: "На всю ширину" },
                  ].map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(playerLayout === opt.id),
                        onclick: () => applyPlayerLayout(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              icon("settings"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Режим продуктивності"),
                h(
                  "small",
                  null,
                  "«Авто» підлаштовує розмиття під можливості пристрою. «Економія» вимикає розмиття й обмежує візуалізатор до 30 кадрів/с.",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Режим продуктивності" },
                  ...[
                    { id: "auto", label: "Авто" },
                    { id: "standard", label: "Стандарт" },
                    { id: "lite", label: "Економія" },
                  ].map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(perfMode === opt.id),
                        onclick: () => applyPerfMode(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: "setting setting-holiday", style: { alignItems: "flex-start" } },
              icon("snowflake"),
              h(
                "div",
                { class: "setting-text" },
                h(
                  "strong",
                  { class: "vs-entry-title" },
                  "Святкове оформлення",
                  h("span", { class: "badge accent holiday-season-badge" }, tierIcon("winter", "sm"), "Зима"),
                ),
                h(
                  "small",
                  null,
                  "Гірлянда в шапці, таймер до Нового року, зимова сцена плеєра, пелюстки сакури зі снігом та святкові акценти.",
                ),
                holidayMode === "on"
                  ? h(
                      "div",
                      { class: "holiday-garland-picker" },
                      h("span", { class: "holiday-garland-picker-label" }, "Стиль гірлянди:"),
                      h(
                        "div",
                        { class: "segmented", role: "radiogroup", "aria-label": "Стиль святкової гірлянди" },
                        ...HOLIDAY_GARLANDS.map((g) =>
                          h(
                            "button",
                            {
                              type: "button",
                              role: "radio",
                              "aria-checked": String(holidayGarland === g.id),
                              onclick: () => applyHolidayGarland(g.id),
                            },
                            g.label,
                          ),
                        ),
                      ),
                    )
                  : null,
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Святкове оформлення" },
                  ...[
                    { id: "on", label: "Увімкнено" },
                    { id: "off", label: "Вимкнено" },
                  ].map((opt) =>
                    h(
                      "button",
                      {
                        type: "button",
                        role: "radio",
                        "aria-checked": String(holidayMode === opt.id),
                        onclick: () => applyHolidayMode(opt.id),
                      },
                      opt.label,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "div",
              { class: `setting vs-entry-setting${canCustomizeVisualizer ? " is-unlocked" : " is-locked"}` },
              icon("live"),
              h(
                "div",
                { class: "setting-text" },
                h(
                  "strong",
                  { class: "vs-entry-title" },
                  t.visualizer.title,
                  h("span", { class: "badge accent vs-premium-badge" }, tierIcon("sakura", "sm"), tierIcon("peony", "sm"), "Blossom"),
                ),
                h(
                  "small",
                  null,
                  canCustomizeVisualizer
                    ? `Активно: ${vizSummary} (${Math.round(vizCfg.intensity * 100)}%) — 3 сезонні · розташування й 3 стилі (Sakura) · усі ${VISUALIZER_STYLES.length} стилів (Peony)`
                    : `3 сезонні стилі доступні безкоштовно. Ще ${VISUALIZER_PLACEMENTS.length} розташувань і ${VISUALIZER_STYLES.length - 3} стилів — із Blossom (Sakura/Peony).`,
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                      "button",
                      {
                        type: "button",
                        class: "btn accent",
                        onclick: () => navigate("/settings/visualizer"),
                      },
                      "Налаштувати",
                      icon("chevronRight", "sm"),
                    ),
              ),
            ),
          ),
        ),
        createUiPrefsSettingsSection(),
        h(
          "section",
          { id: "settings-audio", class: "settings-group" },
          h("h2", null, "Профіль"),
          h(
            "div",
            { class: "card" },
            accountRows,
            signedUser ? h(
              "div",
              { class: "setting" },
              tierIcon("sakura", "sm"),
              h(
                "div",
                { class: "setting-text" },
                h("label", { for: "vote-mode" }, h("strong", null, "Голос для замовлень і підтримки треків")),
                h("small", null, "У режимі «Спочатку преміум» кожен голос автоматично витрачає 1 пелюстку (+99). Коли пелюстки закінчаться, голос буде звичайним."),
              ),
              h("div", { class: "setting-control" },
                h("select", {
                  id: "vote-mode",
                  class: "select",
                  onchange: (event) => {
                    const select = event.currentTarget;
                    try {
                      saveVoteMode(signedUser.id, select.value);
                    } catch {
                      select.value = getVoteMode(signedUser.id);
                      showToast("Не вдалося зберегти вибір голосу", "err");
                    }
                  },
                },
                h("option", { value: "ask", selected: voteMode === "ask" }, "Завжди питати"),
                h("option", { value: "regular", selected: voteMode === "regular" }, "Завжди звичайний"),
                h("option", { value: "blossom", selected: voteMode === "blossom" }, "Спочатку преміум"),
                ),
              ),
            ) : null,
            h(
              "div",
              { class: "setting" },
              icon("vol-high"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Гучність за замовчуванням"),
                volLabel,
              ),
              h("div", { class: "setting-control" }, volSlider),
            ),
          ),
        ),
        h(
          "section",
          { id: "settings-app", class: "settings-group" },
          h("h2", null, "Застосунок (PWA), сповіщення та міні-плеєр"),
          h(
            "div",
            { class: "card" },
            h(
              "div",
              { class: "setting" },
              icon("bell"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Спливаючі сповіщення на сайті"),
                h(
                  "small",
                  null,
                  "Показувати спливаючі підказки про вихід замовлення в етер, присвяти, згадки в чаті та підписки. Якщо вимкнути, вони просто тихо зберігатимуться у дзвіночку.",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "button",
                  {
                    type: "button",
                    role: "switch",
                    "aria-checked": String(isInAppNotificationToastsEnabled()),
                    "aria-label": "Спливаючі сповіщення на сайті",
                    class: "toggle-switch",
                    onclick: () => {
                      const next = !isInAppNotificationToastsEnabled();
                      setInAppNotificationToastsEnabled(next);
                      showToast(next ? "Спливаючі сповіщення увімкнено" : "Спливаючі сповіщення вимкнено", "info");
                    },
                  },
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              icon("globe"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Браузерні сповіщення"),
                h(
                  "small",
                  null,
                  !isBrowserNotificationsSupported()
                    ? "Ваш браузер не підтримує системні сповіщення."
                    : getBrowserNotificationPermission() === "denied"
                    ? "Дозвіл заблоковано в налаштуваннях браузера."
                    : "Сповіщення про вихід вашого замовлення в етер, присвяти, згадки в чаті та підписки, коли вкладка згорнута.",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                isBrowserNotificationsEnabled()
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "btn sm",
                        title: "Надіслати тестове системне сповіщення браузера",
                        onclick: async () => {
                          const ok = await sendTestBrowserNotification();
                          if (ok) {
                            showToast("Тестове сповіщення надіслано. Якщо його немає — перевірте дозволи браузера у Windows.", "info", 5000);
                          } else {
                            showToast("Не вдалося показати сповіщення браузера", "err");
                          }
                        },
                      },
                      "Перевірити",
                    )
                  : null,
                h("button", {
                  type: "button",
                  role: "switch",
                  "aria-checked": String(isBrowserNotificationsEnabled()),
                  "aria-label": "Браузерні сповіщення",
                  class: "toggle-switch",
                  disabled: !isBrowserNotificationsSupported() || getBrowserNotificationPermission() === "denied",
                  onclick: async () => {
                    if (isBrowserNotificationsEnabled()) {
                      setBrowserNotificationsEnabled(false);
                      showToast("Браузерні сповіщення вимкнено", "info");
                    } else {
                      const res = await requestBrowserNotificationPermission();
                      if (res === "granted") {
                        showToast("Браузерні сповіщення увімкнено!", "ok");
                      } else {
                        showToast("Дозвіл на сповіщення не надано", "err");
                      }
                    }
                    render();
                  },
                }),
              ),
            ),
            (() => {
              const tgLinked = Boolean(signedUser?.hasTelegram);
              const tgEnabled = isTelegramNotificationsEnabled();
              const tgBotAvailable = Boolean(store.session.telegramBotEnabled);
              const tgHandle = signedUser?.telegramUsername ? `@${signedUser.telegramUsername}` : null;

              let tgControl = null;
              let tgHint = "";
              if (!signedUser) {
                tgHint = "Увійдіть у профіль, щоб прив'язати Telegram і отримувати сповіщення від бота.";
                tgControl = h(
                  "button",
                  { type: "button", class: "btn sm", onclick: () => openAuthDialog() },
                  "Увійти",
                );
              } else if (tgLinked) {
                tgHint = `Прив'язано${tgHandle ? ` ${tgHandle}` : ""}. Отримуйте сповіщення від бота, навіть коли сайт закрито.`;
                tgControl = h(
                  "div",
                  { class: "tg-setting-actions" },
                  tgEnabled
                    ? h(
                        "button",
                        {
                          type: "button",
                          class: "btn sm",
                          disabled: tgTestBusy,
                          title: "Надіслати тестове сповіщення у Telegram",
                          onclick: async () => {
                            tgTestBusy = true;
                            render();
                            try {
                              await sendTestTelegramNotification();
                              showToast("Тестове сповіщення надіслано у Telegram!", "ok");
                            } catch (err) {
                              showToast(err?.message || "Не вдалося надіслати тестове повідомлення", "err");
                            } finally {
                              tgTestBusy = false;
                              render();
                            }
                          },
                        },
                        tgTestBusy ? "Надсилання…" : "Перевірити",
                      )
                    : null,
                  h(
                    "button",
                    {
                      type: "button",
                      class: "btn danger sm",
                      onclick: async () => {
                        const ok = await openConfirmDialog({
                          title: "Відв'язати Telegram",
                          message: `Відв'язати Telegram${tgHandle ? ` (${tgHandle})` : ""} від вашого профілю? Бот перестане надсилати сповіщення.`,
                          confirmLabel: "Відв'язати",
                          danger: true,
                        });
                        if (!ok) return;
                        try {
                          await unlinkTelegram();
                          pendingTgLink = null;
                          stopTgPoll();
                          showToast("Telegram відв'язано від профілю", "info");
                          render();
                        } catch (err) {
                          showToast(err?.message || "Не вдалося відв'язати Telegram", "err");
                        }
                      },
                    },
                    "Відв'язати",
                  ),
                  h("button", {
                    type: "button",
                    role: "switch",
                    "aria-checked": String(tgEnabled),
                    "aria-label": "Telegram-сповіщення",
                    class: "toggle-switch",
                    onclick: () => {
                      const next = !tgEnabled;
                      setTelegramNotificationsEnabled(next);
                      showToast(next ? "Telegram-сповіщення увімкнено" : "Telegram-сповіщення вимкнено", "info");
                    },
                  }),
                );
              } else if (!tgBotAvailable) {
                tgHint = "Telegram-бота поки не налаштовано на сервері.";
              } else {
                tgHint = "Прив'яжіть свій Telegram до бота sakuradio. — отримуйте сповіщення напряму в месенджер.";
                tgControl = h(
                  "button",
                  {
                    type: "button",
                    class: "btn accent sm",
                    disabled: tgLinkBusy,
                    onclick: async () => {
                      tgLinkBusy = true;
                      render();
                      try {
                        const res = await createTelegramLink();
                        pendingTgLink = res;
                        startTgPoll();
                        if (res?.linkUrl) {
                          try {
                            window.open(res.linkUrl, "_blank", "noopener,noreferrer");
                          } catch {}
                        }
                      } catch (err) {
                        showToast(err?.message || "Не вдалося створити посилання прив'язки", "err");
                      } finally {
                        tgLinkBusy = false;
                        render();
                      }
                    },
                  },
                  icon("send", "sm"),
                  tgLinkBusy ? "Створення…" : pendingTgLink ? "Нове посилання" : "Прив'язати Telegram",
                );
              }

              const tgPendingCard =
                signedUser && !tgLinked && pendingTgLink
                  ? h(
                      "div",
                      { class: "tg-link-box" },
                      h(
                        "div",
                        { class: "tg-link-box-text" },
                        h("strong", null, "Підтвердьте прив'язку в боті Telegram"),
                        h(
                          "small",
                          null,
                          pendingTgLink.botUsername
                            ? `Відкрийте @${pendingTgLink.botUsername} і натисніть Start — акаунт прив'яжеться автоматично.`
                            : "Надішліть боту команду нижче — акаунт прив'яжеться автоматично.",
                        ),
                      ),
                      h(
                        "div",
                        { class: "tg-link-box-actions" },
                        pendingTgLink.linkUrl
                          ? h(
                              "a",
                              {
                                href: pendingTgLink.linkUrl,
                                target: "_blank",
                                rel: "noopener noreferrer",
                                class: "btn accent sm",
                              },
                              icon("send", "sm"),
                              "Відкрити бота",
                            )
                          : null,
                        pendingTgLink.startCommand
                          ? h(
                              "button",
                              {
                                type: "button",
                                class: "btn sm",
                                onclick: async () => {
                                  try {
                                    await navigator.clipboard.writeText(pendingTgLink.startCommand);
                                    showToast("Команду скопійовано", "ok");
                                  } catch {
                                    showToast(pendingTgLink.startCommand, "info", 5000);
                                  }
                                },
                              },
                              icon("copy", "sm"),
                              "Копіювати команду",
                            )
                          : null,
                        h(
                          "button",
                          {
                            type: "button",
                            class: "btn subtle sm",
                            onclick: () => checkTgLinkStatus({ silent: false }),
                          },
                          "Перевірити",
                        ),
                        h(
                          "button",
                          {
                            type: "button",
                            class: "btn subtle sm",
                            onclick: () => {
                              pendingTgLink = null;
                              stopTgPoll();
                              render();
                            },
                          },
                          "Скасувати",
                        ),
                      ),
                    )
                  : null;

              const chPrefs = getNotificationChannelPrefs();
              const localMasterOn = isInAppNotificationToastsEnabled();
              const browserSupported = isBrowserNotificationsSupported();
              const browserPerm = getBrowserNotificationPermission();
              const browserMasterOn = isBrowserNotificationsEnabled();
              const browserAvailable = browserSupported && browserPerm !== "denied";
              const tgAvailable = Boolean(signedUser && tgLinked);
              const tgMasterOn = tgAvailable && isTelegramNotificationsEnabled(chPrefs);

              const grouped = [];
              for (const opt of NOTIFICATION_KIND_OPTIONS) {
                let grp = grouped.find((g) => g.title === opt.group);
                if (!grp) {
                  grp = { title: opt.group, items: [] };
                  grouped.push(grp);
                }
                grp.items.push(opt);
              }

              const matrixHead = h(
                "div",
                { class: "notif-matrix-head", "aria-hidden": "true" },
                h("span", { class: "notif-matrix-head-label" }, "Тип сповіщення"),
                h(
                  "div",
                  { class: "notif-matrix-head-cols" },
                  h(
                    "span",
                    { class: `notif-col-label${localMasterOn ? "" : " is-muted"}` },
                    icon("bell", "sm"),
                    h("span", null, "Локальні"),
                  ),
                  h(
                    "span",
                    { class: `notif-col-label${browserMasterOn ? "" : " is-muted"}` },
                    icon("globe", "sm"),
                    h("span", null, "Браузер"),
                  ),
                  h(
                    "span",
                    { class: `notif-col-label${tgMasterOn ? "" : " is-muted"}` },
                    icon("send", "sm"),
                    h("span", null, "Telegram"),
                  ),
                ),
              );

              return [
                h(
                  "div",
                  { class: "setting setting-tg-row" },
                  icon("send"),
                  h(
                    "div",
                    { class: "setting-text" },
                    h(
                      "strong",
                      { class: "tg-setting-title" },
                      "Telegram-сповіщення",
                      tgLinked
                        ? h("span", { class: "badge success tg-link-badge" }, tgHandle || "Підключено")
                        : null,
                    ),
                    h("small", null, tgHint),
                  ),
                  tgControl ? h("div", { class: "setting-control" }, tgControl) : null,
                ),
                tgPendingCard,
                h(
                  "div",
                  { class: "notif-kinds-section" },
                  matrixHead,
                  ...grouped.map((grp) =>
                    h(
                      "div",
                      { class: "notif-kinds-group" },
                      h("div", { class: "notif-kinds-group-title" }, grp.title),
                      ...grp.items.map((opt) => {
                        const rowCfg = chPrefs.channels?.[opt.id] || { local: true, browser: true, telegram: true };
                        const localOn = rowCfg.local !== false;
                        const browserOn = rowCfg.browser !== false;
                        const tgOn = rowCfg.telegram !== false;
                        return h(
                          "div",
                          { class: "notif-kind-row" },
                          h(
                            "div",
                            { class: "notif-kind-text" },
                            h("strong", null, opt.label),
                            h("small", null, opt.desc),
                          ),
                          h(
                            "div",
                            { class: "notif-kind-toggles" },
                            h(
                              "div",
                              { class: `notif-col-toggle${localMasterOn ? "" : " is-muted"}` },
                              h("span", { class: "notif-mobile-col-label" }, "Локальні"),
                              h("button", {
                                type: "button",
                                role: "switch",
                                "aria-checked": String(localOn),
                                "aria-label": `${opt.label} — локальні`,
                                class: "toggle-switch",
                                onclick: () => setNotificationKindChannelEnabled(opt.id, "local", !localOn),
                              }),
                            ),
                            h(
                              "div",
                              { class: `notif-col-toggle${browserMasterOn ? "" : " is-muted"}` },
                              h("span", { class: "notif-mobile-col-label" }, "Браузер"),
                              h("button", {
                                type: "button",
                                role: "switch",
                                "aria-checked": String(browserOn),
                                "aria-label": `${opt.label} — браузер`,
                                class: "toggle-switch",
                                disabled: !browserAvailable,
                                title: !browserSupported
                                  ? "Браузер не підтримує сповіщення"
                                  : browserPerm === "denied"
                                  ? "Дозвіл заблоковано в налаштуваннях браузера"
                                  : browserMasterOn
                                  ? "Сповіщення в браузері"
                                  : "Увімкніть «Браузерні сповіщення» вище",
                                onclick: () => setNotificationKindChannelEnabled(opt.id, "browser", !browserOn),
                              }),
                            ),
                            h(
                              "div",
                              { class: `notif-col-toggle${tgMasterOn ? "" : " is-muted"}` },
                              h("span", { class: "notif-mobile-col-label" }, "Telegram"),
                              h("button", {
                                type: "button",
                                role: "switch",
                                "aria-checked": String(tgOn),
                                "aria-label": `${opt.label} — Telegram`,
                                class: "toggle-switch",
                                disabled: !tgAvailable,
                                title: !signedUser
                                  ? "Увійдіть у профіль"
                                  : !tgLinked
                                  ? "Прив'яжіть Telegram вище"
                                  : tgMasterOn
                                  ? "Сповіщення в Telegram"
                                  : "Увімкніть «Telegram-сповіщення» вище",
                                onclick: () => setNotificationKindChannelEnabled(opt.id, "telegram", !tgOn),
                              }),
                            ),
                          ),
                        );
                      }),
                    ),
                  ),
                ),
              ];
            })(),
            h(
              "div",
              { class: "setting" },
              icon("install"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Встановити sakuradio. як застосунок (PWA)"),
                h(
                  "small",
                  null,
                  isPwaInstalled()
                    ? "Застосунок вже встановлено — працюють медіаклавіші та екран блокування (Media Session)."
                    : canInstallPwa()
                    ? "Окреме вікно без адресної панелі, обкладинки на екрані блокування та керування з навушників."
                    : "Використовуйте меню браузера («Встановити додаток» / «На екран «Домой»») або дочекайтеся кнопки встановлення.",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "button",
                  {
                    type: "button",
                    class: `btn${canInstallPwa() ? " accent" : ""}`,
                    disabled: isPwaInstalled() || !canInstallPwa(),
                    onclick: async () => {
                      const outcome = await promptPwaInstall();
                      if (outcome === "accepted") showToast("sakuradio. встановлено!", "ok");
                      render();
                    },
                  },
                  isPwaInstalled() ? "Встановлено ✓" : "Встановити",
                ),
              ),
            ),
            h(
              "div",
              { class: "setting" },
              icon("emojiAdd"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Живі реакції поверх плеєра"),
                h("small", null, "Показувати м'який фонтан емоджі над плеєром, коли слухачі реагують на трек в етері."),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "button",
                  {
                    type: "button",
                    class: `btn${isLiveReactionsVisible() ? " accent" : ""}`,
                    onclick: () => {
                      const next = !isLiveReactionsVisible();
                      setLiveReactionsVisible(next);
                      showToast(next ? "Живі реакції поверх плеєра увімкнено" : "Живі реакції поверх плеєра вимкнено", "info");
                    },
                  },
                  isLiveReactionsVisible() ? "Увімкнено" : "Вимкнено",
                ),
              ),
            ),
            isDocumentPiPSupported()
              ? h(
                  "div",
                  { class: "setting" },
                  icon("pip"),
                  h(
                    "div",
                    { class: "setting-text" },
                    h("strong", null, "Плаваюче міні-вікно плеєра"),
                    h("small", null, "Відкріпіть компактний плеєр поверх усіх вікон та ігор (Document Picture-in-Picture)."),
                  ),
                  h(
                    "div",
                    { class: "setting-control" },
                    h(
                      "button",
                      {
                        type: "button",
                        class: `btn${isPiPOpen() ? " accent" : ""}`,
                        onclick: async () => {
                          await togglePiPPlayer();
                          render();
                        },
                      },
                      isPiPOpen() ? "Закрити вікно" : "Відкрити",
                    ),
                  ),
                )
              : null,
          ),
        ),
        hikkaWatchlistGroup,
        signInMethodsGroup,
        statsGroup,
        serverGroup,
        createDiagnosticsPanel(),
        h("section", { id: "settings-admin", class: "settings-group" }, h("h2", null, "Адміністрування"), adminCard),
      ),
    );

    if (typeof IntersectionObserver !== "undefined") {
      const frameEl = document.getElementById("frame");
      anchorObserver = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          if (visible.length && visible[0].target.id) {
            syncActiveAnchor(visible[0].target.id);
          }
        },
        {
          root: frameEl || null,
          rootMargin: "-14% 0px -70% 0px",
          threshold: 0,
        },
      );
      for (const item of anchorDefs) {
        const sec = container.querySelector(`#${item.id}`);
        if (sec) anchorObserver.observe(sec);
      }
    }

    if (!handledInitialHash) {
      handledInitialHash = true;
      const hashId = window.location.hash ? window.location.hash.slice(1) : "";
      if (hashId && anchorLinkMap.has(hashId)) {
        requestAnimationFrame(() => scrollToSection(hashId, { updateHash: false }));
      }
    }
    requestAnimationFrame(() => {
      if (prevAnchorScrollLeft > 0) anchorTrack.scrollLeft = prevAnchorScrollLeft;
      syncAnchorScrollFades();
    });
  };

  const unsubs = [
    subscribe("session", () => {
      pendingNickSource = null;
      lastBroadcastPaused = Boolean(store.radio.broadcastPaused);
      if (store.session.user?.hasTelegram || !store.session.user) {
        pendingTgLink = null;
        stopTgPoll();
      }
      render();
    }),
    subscribe("radio", () => {
      const nextPaused = Boolean(store.radio.broadcastPaused);
      if (store.session.isAdmin && nextPaused !== lastBroadcastPaused) {
        lastBroadcastPaused = nextPaused;
        render();
      }
    }),
    subscribe("nick", render),
    subscribe("guest", render),
    onThemeChange((info) => {
      if (isAdjustingCustomAccent && info?.changed === "hue") return;
      render();
    }),
    onVisualizerChange(render),
    onPwaStateChange(render),
    onPiPStateChange(render),
    subscribe("liveReactionsPref", render),
    subscribe("notifications", render),
    subscribe("uiPrefs", render),
  ];
  render();
  return () => {
    stopTgPoll();
    disconnectAnchorObserver();
    unsubs.forEach((fn) => fn());
  };
}
