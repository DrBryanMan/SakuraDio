/** Settings view (/settings): Appearance, Nickname Source (Hikka vs Custom), Local Login/Password, Hikka Link, Volume, Admin-only Tunnel URL. */

import { h, icon, syncSliderFill } from "../core/dom.js";
import { t } from "../i18n/uk.js";
import { getServerNowMs, hasPremiumAccess, store, subscribe } from "../core/store.js";
import { getApiBaseUrl, mediaUrl, setCustomServerUrl } from "../core/config.js";
import {
  adminLogin,
  adminLogout,
  apiRequest,
  fetchCatalog,
  fetchSession,
  setBroadcastPausedApi,
  updateGuestNick,
} from "../core/api.js";
import { formatGuestCooldownRemaining } from "../core/chat-logic.js";
import {
  ACCENT_PRESETS,
  applyAccentHue,
  applyAnimeTitleLang,
  applyColorScheme,
  applyPerfMode,
  applyPlayerLayout,
  getAccentHue,
  getAnimeTitleLang,
  getColorScheme,
  getPerfMode,
  getPlayerLayout,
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
import { navigate } from "../core/router.js";
import { openConfirmDialog } from "../components/dialog.js";
import { openAuthDialog, startHikkaOAuthRedirect } from "../components/auth-dialog.js";
import { hikkaIcon } from "../components/hikka-icon.js";
import { showToast } from "../components/toast.js";

export function mountSettingsView(container) {
  let pendingNickSource = null;
  let lastBroadcastPaused = Boolean(store.radio.broadcastPaused);

  const render = () => {
    const scheme = getColorScheme();
    const activeHue = getAccentHue();
    const playerLayout = getPlayerLayout();
    const perfMode = getPerfMode();
    const animeTitleLang = getAnimeTitleLang();
    const canCustomizeVisualizer = hasPremiumAccess();
    const vizCfg = getVisualizerConfig();
    const vizSummary = formatVisualizerComboLabel(vizCfg.placement, vizCfg.style);
    const signedUser = store.session.user;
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
            showToast("Підключено до сервера SakuraDio!", "ok");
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
        { class: "settings-group" },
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
        { class: "settings-group" },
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
              : "Прив'яжіть свій акаунт Hikka для входу в один клік, синхронізації аватара та вибору ніку з Hikka",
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
                { type: "button", class: "btn accent", onclick: () => startHikkaOAuthRedirect() },
                hikkaIcon("sm"),
                "Прив'язати акаунт Hikka",
              ),
        ),
      );

      signInMethodsGroup = h(
        "section",
        { class: "settings-group" },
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
      h(
        "div",
        { class: "settings-stack" },
        h(
          "section",
          { class: "settings-group" },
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
            h(
              "div",
              { class: "setting" },
              icon("color"),
              h(
                "div",
                { class: "setting-text" },
                h("strong", null, "Акцентний колір"),
                h("small", null, "Застосовується до елементів інтерфейсу та градієнта візуалізатора"),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "swatch-row" },
                  ...ACCENT_PRESETS.map((preset) =>
                    h("button", {
                      type: "button",
                      class: "swatch",
                      title: preset.label,
                      "aria-label": preset.label,
                      "aria-pressed": String(activeHue === preset.hue),
                      style: { "--swatch-hue": preset.hue },
                      onclick: () => applyAccentHue(preset.hue),
                    }),
                  ),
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
                  "«Економія» вимикає всі блюри та обмежує візуалізатор до 30 FPS — рекомендовано для слабких ПК і ноутбуків.",
                ),
              ),
              h(
                "div",
                { class: "setting-control" },
                h(
                  "div",
                  { class: "segmented", role: "radiogroup", "aria-label": "Режим продуктивності" },
                  ...[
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
              { class: `setting vs-entry-setting${canCustomizeVisualizer ? " is-unlocked" : " is-locked"}` },
              icon("live"),
              h(
                "div",
                { class: "setting-text" },
                h(
                  "strong",
                  { class: "vs-entry-title" },
                  t.visualizer.title,
                  h("span", { class: "badge accent vs-premium-badge" }, icon("star", "sm"), t.visualizer.premiumBadge),
                ),
                h(
                  "small",
                  null,
                  canCustomizeVisualizer
                    ? `Активно: ${vizSummary} (${Math.round(vizCfg.intensity * 100)}%) — конструктор із ${VISUALIZER_PLACEMENTS.length} розташувань та ${VISUALIZER_STYLES.length} стилів`
                    : `Спробуйте ${VISUALIZER_PLACEMENTS.length} розташувань та ${VISUALIZER_STYLES.length} стилів. Збереження доступне з Premium.`,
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
        h(
          "section",
          { class: "settings-group" },
          h("h2", null, "Слухач та звук"),
          h(
            "div",
            { class: "card" },
            accountRows,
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
        signInMethodsGroup,
        statsGroup,
        serverGroup,
        h("section", { class: "settings-group" }, h("h2", null, "Адміністрування"), adminCard),
      ),
    );
  };

  const unsubs = [
    subscribe("session", () => {
      pendingNickSource = null;
      lastBroadcastPaused = Boolean(store.radio.broadcastPaused);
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
    onThemeChange(render),
    onVisualizerChange(render),
  ];
  render();
  return () => {
    unsubs.forEach((fn) => fn());
  };
}
