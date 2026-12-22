import { h } from "../core/dom.js";
import { apiRequest } from "../core/api.js";
import { showToast } from "../components/toast.js";

const path = "/api/admin/imports";
const states = {
  playing: "В етері", paused: "На паузі", idle: "Очікування", queued: "У черзі",
  running: "Триває", cancelled: "Скасовано", done: "Завершено",
  open: "Запити призупинено", probe: "Очікує перевірки", unknown: "Ще немає даних",
  degraded: "Є помилки", ok: "Працює",
};
const actions = { pause: "Пауза", resume: "Продовжити", cancel: "Скасувати", retry: "Повторити невдалі" };
const btn = (text, onclick) => h("button", { type: "button", class: "btn", onclick }, text);
const ms = n => n == null ? "—" : n + " мс";

// Poll an existing background import job (optionally requesting only incremental result deltas).
export async function pollImportJob(
  jobId,
  stop = () => false,
  onProgress = () => {},
  { incremental = false } = {},
) {
  let offset = 0;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 600));
    const qs = incremental ? `?offset=${offset}` : "";
    const current = await apiRequest(`${path}/${jobId}${qs}`);
    if (incremental && Array.isArray(current?.results)) {
      const base = Number(current.resultsOffset ?? offset);
      offset = base + current.results.length;
    }
    onProgress(current);
    if (["done", "cancelled"].includes(current.state)) return current;
    if (stop()) {
      await apiRequest(`${path}/${jobId}/cancel`, { method: "POST" });
      const finalQs = incremental ? `?offset=${offset}` : "";
      const finalState = await apiRequest(`${path}/${jobId}${finalQs}`);
      if (incremental) onProgress(finalState);
      return finalState;
    }
  }
}

// Submit the entire selection before polling. Navigating away cannot interrupt the job.
export async function submitImport(body, stop = () => false, onProgress = () => {}, onQueued = () => {}) {
  const job = await apiRequest(path, { method: "POST", body });
  onQueued(job);
  showToast("Імпорт у фоні. Керування у вкладці «Сервер»", "info");
  return pollImportJob(job.id, stop, onProgress);
}

export function createServerPanel() {
  const el = h("div", { class: "server-panel" });
  const info = h("div", { class: "server-metrics" });
  const sources = h("div", { class: "server-metrics" });
  const jobs = h("div", { class: "server-jobs" });
  const errors = h("div", { role: "status" });
  let timer, stopped = false, loading = false;
  const card = (title, ...body) => h("section", { class: "card server-card" }, h("h3", null, title), ...body);
  const metric = (label, value, detail = "") => h("div", { class: "server-value" },
    h("span", { class: "muted" }, label), h("strong", null, String(value)),
    detail ? h("small", { class: "muted" }, detail) : null);
  const action = async (job, name) => {
    try {
      await apiRequest(path + "/" + job.id + "/" + name, { method: "POST" });
      await refresh();
    } catch (err) { showToast(err.message, "err"); }
  };
  function jobRow(job) {
    const names = ["running", "queued"].includes(job.state) ? ["pause", "cancel"]
      : job.state === "paused" ? ["resume", "cancel"] : job.failed ? ["retry"] : [];
    const row = h("div", { class: "server-job" },
      h("strong", null, (job.kind === "mal" ? "MAL" : "AnimeThemes") + " · " + job.id.slice(0, 8)),
      h("span", null, states[job.state] + " · " + job.done + "/" + job.total),
      h("progress", { value: job.done, max: job.total, "aria-label": "Імпорт" }),
      ...names.map(name => btn(actions[name], () => action(job, name))));
    if (job.failed) row.append(btn("Помилки (" + job.failed + ")", async () => {
      try {
        const data = await apiRequest(path + "/" + job.id);
        errors.replaceChildren(...data.errors.map(e => h("p", null, e.title + " — " + e.error)));
      } catch (err) { showToast(err.message, "err"); }
    }));
    return row;
  }
  async function refresh() {
    if (loading || stopped) return;
    clearTimeout(timer);
    loading = true;
    let interval = 15000;
    try {
      const [s, list] = await Promise.all([apiRequest("/api/admin/status"), apiRequest(path)]);
      if (stopped) return;
      info.replaceChildren(
        metric("Етер", states[s.broadcast], "Слухачів " + s.listeners),
        metric("Час роботи", Math.floor(s.uptime / 3600) + " год " + Math.floor(s.uptime / 60) % 60 + " хв"),
        metric("SQLite", ms(s.dbMs)), metric("Використано диска", s.diskPercent + "%"),
        metric("FFmpeg", s.ffmpeg ? "Доступний" : "Відсутній"),
        metric("Остання копія", s.lastBackup ? new Date(s.lastBackup).toLocaleString("uk-UA") : "Немає"),
        metric("Пам’ять процесу", s.memoryMb == null ? "—" : s.memoryMb + " МБ"),
        metric("Повторні підключення", s.reconnects, "За останню хвилину"),
        metric("Замовлення", ms(s.timings.orders), "Середній час"),
        metric("Зміна треку", ms(s.timings.changes), "Середній час"),
        metric("Невдалі джерела", s.failedSources), metric("Підключення WS", s.connections),
        metric("Розбіжності балансу", s.balanceMismatches), metric("Активні імпорти", s.activeJobs));
      sources.replaceChildren(...Object.entries(s.sources).map(([name, v]) =>
        metric(name, states[v.state], v.samples ? ms(v.ms) + " · помилок " + v.failed + "/" + v.samples : "")));
      jobs.replaceChildren(...(list.length ? list.map(jobRow) : [h("p", { class: "muted" }, "Імпортів ще немає")]));
      if (s.activeJobs) interval = 3000;
    } catch (err) { errors.textContent = err.message; }
    finally {
      loading = false;
      if (!stopped) timer = setTimeout(refresh, interval);
    }
  }
  el.append(h("div", { class: "inline-row" }, h("h2", null, "Стан сервера"), btn("Оновити", refresh)),
    card("Етер і сервер", info), card("Зовнішні сервіси", sources), card("Фоновий імпорт", jobs, errors));
  refresh();
  return { el, refresh, destroy() { stopped = true; clearTimeout(timer); } };
}
