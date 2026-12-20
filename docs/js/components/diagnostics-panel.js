import { h } from "../core/dom.js";
import { clearDiagnostics, readDiagnostics } from "../core/diagnostic-log.js";
import { diagnosticsEnabled, diagnosticsStatus, drawReport, setDiagnostics } from "../core/diagnostics.js";
import { showToast } from "./toast.js";

export function createDiagnosticsPanel() {
  const output = h("textarea", {
    class: "textbox diagnostics-report", rows: 6, readonly: true, spellcheck: "false",
    "aria-label": "Звіт про продуктивність",
  });
  const status = h("small", { class: "muted" });
  const toggle = h("button", {
    class: "btn sm", type: "button",
    onclick: () => {
      setDiagnostics(!diagnosticsEnabled());
      refresh();
    },
  });
  async function refresh() {
    toggle.textContent = diagnosticsEnabled() ? "Вимкнути запис" : "Увімкнути запис";
    status.textContent = diagnosticsStatus();
    let history;
    try {
      const events = await readDiagnostics();
      history = events.reverse().map((e) =>
        [new Date(e.time).toLocaleString("uk-UA"), e.page, e.mode, e.action, e.kind, e.ms && `${e.ms} мс`]
          .filter(Boolean).join(" · "));
      if (!history.length) history.push("Затримок не зафіксовано.");
    } catch {
      history = ["Локальне сховище недоступне. Журнал не зберігається."];
    }
    output.value = ["sakuradio.", ...drawReport(), ...history].join("\n");
  }
  refresh();
  return h("section", { id: "settings-diagnostics", class: "settings-group" },
    h("h2", null, "Діагностика"),
    h("div", { class: "card diagnostics-panel" },
      h("strong", null, "Зависання та продуктивність"),
      h("p", { class: "muted" },
        "Останні 40 подій зберігаються лише в цьому браузері. Після зависання відкрийте звіт знову. ",
        "Остання дія допомагає знайти причину затримки. Час малювання кадрів показано за поточний сеанс."),
      status, output,
      h("div", { class: "diagnostics-actions" },
        h("button", { type: "button", class: "btn sm accent", onclick: async () => {
          try {
            await navigator.clipboard.writeText(output.value);
            showToast("Звіт скопійовано", "ok");
          } catch {
            output.focus();
            output.select();
            showToast("Скопіюйте виділений текст вручну", "info");
          }
        } }, "Копіювати звіт"),
        h("button", { type: "button", class: "btn sm", onclick: refresh }, "Оновити"),
        toggle,
        h("button", { type: "button", class: "btn sm", onclick: async () => {
          try {
            await clearDiagnostics();
            await refresh();
          } catch { showToast("Не вдалося очистити журнал", "err"); }
        } }, "Очистити журнал"),
      ),
    ),
  );
}
