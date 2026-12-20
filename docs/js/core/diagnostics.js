import { recordDiagnostic } from "./diagnostic-log.js";

const preference = "sakuradio:diagnostics-off";
let enabled = false;
let worker, observer, interval;
let page = "Запуск";
let actionTime = 0;
let action = "Запуск";
let lastBeat = 0;
let visibleSince = 0;
let lastLongTask = -Infinity;
const samples = new Map();
const pages = new Set(["catalog", "artists", "playlists", "chat", "requests", "users", "admin",
  "settings", "profile", "premium", "share", "partners", "artist", "auth"]);

export function diagnosticPage(path) {
  const section = String(path).split(/[?#]/)[0].split("/")[1];
  if (section === "u") return "profile";
  return pages.has(section) ? section : "radio";
}

export function noteAction(label) {
  // Only pass fixed operation labels. Never record DOM text, URLs or API data.
  action = label;
  actionTime = performance.now();
  if (worker && !document.hidden) worker.postMessage(context());
}

function context() {
  const data = document.documentElement.dataset;
  const mode = data.perf === "lite" ? "Економія" : data.blur === "reduced" ? "Менше розмиття" : "Стандарт";
  return { page, mode, action: performance.now() - actionTime < 15000 ? action : "Без недавніх дій" };
}

export function noteRoute(path) {
  page = diagnosticPage(path);
  noteAction("Відкриття сторінки");
}

function captureAction(event) {
  const el = event.target;
  if (!el?.closest) return;
  if (el.closest(".nav-mobile-more-btn, .nav-toggle")) noteAction("Меню навігації");
  else if (el.closest(".nav, .mobile-more-sheet")) noteAction("Перехід із меню");
  else if (el.closest('[role="tab"]')) noteAction("Зміна вкладки");
  else if (el.closest("button, a")) noteAction("Натискання кнопки або посилання");
}

function heartbeat() {
  if (!enabled || document.hidden) return;
  const now = performance.now();
  const delay = now - lastBeat - 1000;
  if (delay >= 1500) recordDiagnostic({ ...context(), kind: "Затримка інтерфейсу", ms: Math.round(delay) });
  lastBeat = now;
  worker?.postMessage(context());
}

function syncVisibility() {
  clearInterval(interval);
  worker?.postMessage(null);
  visibleSince = lastBeat = performance.now();
  if (!document.hidden && enabled) {
    heartbeat();
    interval = setInterval(heartbeat, 1000);
  }
}

function onLongTasks(list) {
  if (!enabled || document.hidden) return;
  for (const entry of list.getEntries()) {
    if (entry.duration < 200 || entry.startTime < visibleSince) continue;
    if (entry.duration < 1000 && entry.startTime - lastLongTask < 3000) continue;
    lastLongTask = entry.startTime;
    recordDiagnostic({ ...context(), kind: "Довга операція", ms: Math.round(entry.duration) });
  }
}

export function startDiagnostics() {
  if (enabled || typeof window === "undefined") return;
  try { if (localStorage.getItem(preference) === "1") return; } catch {}
  enabled = true;
  try {
    worker = new Worker(new URL("./stall-worker.js", import.meta.url), { type: "module" });
    const active = worker;
    active.onerror = () => {
      active.terminate();
      if (worker === active) worker = null;
    };
  } catch {}
  try {
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      observer = new PerformanceObserver(onLongTasks);
      observer.observe({ type: "longtask" });
    }
  } catch {}
  document.addEventListener("click", captureAction, true);
  document.addEventListener("visibilitychange", syncVisibility);
  syncVisibility();
}

export function setDiagnostics(on) {
  try { localStorage.setItem(preference, on ? "0" : "1"); } catch {}
  if (on) return startDiagnostics();
  enabled = false;
  clearInterval(interval);
  worker?.terminate();
  worker = null;
  observer?.disconnect();
  observer = null;
  document.removeEventListener("click", captureAction, true);
  document.removeEventListener("visibilitychange", syncVisibility);
  samples.clear();
}

export const diagnosticsEnabled = () => enabled;

// CPU time for canvas commands, not GPU completion time. No per-frame storage I/O.
export function sampleDraw(name, start) {
  if (!enabled) return;
  let s = samples.get(name);
  if (!s) {
    s = { count: 0, total: 0, peak: 0 };
    samples.set(name, s);
  }
  const elapsed = performance.now() - start;
  s.count++;
  s.total += elapsed;
  s.peak = Math.max(s.peak, elapsed);
}

export function drawReport() {
  return Array.from(samples, ([name, s]) =>
    `${name} · ${s.count} кадрів · середнє ${(s.total / s.count).toFixed(2)} мс · максимум ${s.peak.toFixed(2)} мс`);
}

export function diagnosticsStatus() {
  if (!enabled) return "Вимкнено";
  return [worker && "Контроль відповіді", observer && "Довгі операції", "Затримки інтерфейсу"].filter(Boolean).join(" · ");
}
