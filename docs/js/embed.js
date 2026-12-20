/** sakuradio. Lightweight Embed Widget Controller (compact, card, full, badge). */

const VALID_STYLES = new Set(["compact", "card", "full", "badge", "poster", "vinyl", "banner", "ticker"]);
const OBS_OVERLAY_STYLES = new Set(["badge", "vinyl"]);
const LS_VOL_KEY = "sakuradio:embed-volume";

const ICON_PLAY = '<svg viewBox="0 0 20 20"><path d="M17.22 8.68a1.5 1.5 0 0 1 0 2.63l-10 5.5A1.5 1.5 0 0 1 5 15.5v-11A1.5 1.5 0 0 1 7.22 3.2z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 20 20"><path d="M5 2a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h2a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm8 0a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h2a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z"/></svg>';
const ICON_VOL_HIGH = '<svg viewBox="0 0 20 20"><path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m8.14-1.97a.5.5 0 0 1 .7.04 8 8 0 0 1 0 10.66.5.5 0 0 1-.74-.66 7 7 0 0 0 0-9.34.5.5 0 0 1 .04-.7m-1.18 8.3a.5.5 0 0 1-.18-.68 4.5 4.5 0 0 0 0-4.5.5.5 0 1 1 .86-.5 5.5 5.5 0 0 1 0 5.5.5.5 0 0 1-.68.18"/></svg>';
const ICON_VOL_LOW = '<svg viewBox="0 0 20 20"><path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m6.96 6.33a.5.5 0 0 1-.18-.68 4.5 4.5 0 0 0 0-4.5.5.5 0 1 1 .86-.5 5.5 5.5 0 0 1 0 5.5.5.5 0 0 1-.68.18"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 20 20"><path d="M12 3a1 1 0 0 0-1.68-.73l-3.88 3.6A.5.5 0 0 1 6.1 6H3.5C2.67 6 2 6.67 2 7.5v5c0 .83.67 1.5 1.5 1.5h2.6a.5.5 0 0 1 .34.13l3.88 3.6a1 1 0 0 0 1.68-.74zM7.12 6.6 11 3v14l-3.88-3.6A1.5 1.5 0 0 0 6.1 13H3.5a.5.5 0 0 1-.5-.5v-5c0-.28.22-.5.5-.5h2.6c.38 0 .75-.14 1.02-.4m6.02 1.05c.2-.2.51-.2.71 0l1.65 1.64 1.64-1.64a.5.5 0 1 1 .71.7L16.2 10l1.65 1.65a.5.5 0 1 1-.7.7l-1.65-1.64-1.65 1.64a.5.5 0 1 1-.7-.7L14.78 10l-1.65-1.65a.5.5 0 0 1 0-.7"/></svg>';

function parseParams() {
  const sp = new URLSearchParams(window.location.search);
  const rawStyle = (sp.get("style") || "card").toLowerCase();
  const style = VALID_STYLES.has(rawStyle) ? rawStyle : "card";

  const rawTheme = (sp.get("theme") || "dark").toLowerCase();
  const isAutoTheme = rawTheme === "auto";
  let theme = rawTheme;
  if (isAutoTheme) {
    theme = window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } else if (theme !== "light") {
    theme = "dark";
  }

  const hueNum = Number(sp.get("hue"));
  const hue = Number.isFinite(hueNum) ? ((Math.round(hueNum) % 360) + 360) % 360 : 355;
  const transparent = sp.get("transparent") === "1" || sp.get("transparent") === "true";

  const rawControls = sp.get("controls");
  const showControls =
    rawControls === null ? !OBS_OVERLAY_STYLES.has(style) : rawControls !== "0" && rawControls !== "false";

  const radiusNum = Number(sp.get("radius"));
  const radius = Number.isFinite(radiusNum) && radiusNum >= 0 && radiusNum <= 40 ? radiusNum : null;

  const serverOverride = (sp.get("server") || "").trim().replace(/\/+$/, "");

  return { style, theme, isAutoTheme, hue, transparent, showControls, radius, serverOverride };
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function listenersLabel(count) {
  const n = Math.max(0, Number(count) || 0);
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} слухачів`;
  if (mod10 === 1) return `${n} слухач`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} слухачі`;
  return `${n} слухачів`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resolveApiUrl(base, path) {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  const clean = path.startsWith("/") ? path : `/${path}`;
  return base ? `${base}${clean}` : clean;
}

async function detectApiBase(serverOverride) {
  if (serverOverride) return serverOverride;
  try {
    const res = await fetch("./config.json", { cache: "no-store" });
    if (res.ok) {
      const cfg = await res.json();
      if (cfg && typeof cfg.apiBaseUrl === "string" && cfg.apiBaseUrl.trim()) {
        return cfg.apiBaseUrl.trim().replace(/\/+$/, "");
      }
    }
  } catch {}
  return "";
}

function buildWsUrl(apiBase) {
  const origin = apiBase || window.location.origin;
  const url = new URL(origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws`;
  url.searchParams.set("clientId", `emb_${Math.random().toString(36).slice(2, 12)}`);
  return url.toString();
}

function loadSavedVolume() {
  try {
    const raw = Number(localStorage.getItem(LS_VOL_KEY));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  } catch {}
  return 0.75;
}

class EmbedApp {
  constructor(params, apiBase) {
    this.params = params;
    this.apiBase = apiBase;
    this.siteUrl = apiBase || window.location.origin;
    this.root = document.getElementById("embed-root");

    this.state = {
      current: null,
      upcoming: null,
      queue: [],
      listenersCount: 0,
      broadcastPaused: false,
      serverOffsetMs: 0,
      connected: false,
    };

    this.playing = false;
    this.volume = loadSavedVolume();
    this.muted = this.volume <= 0.001;
    this.activeTrackKey = "";
    this.lastRenderKey = "";
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.crossOrigin = "anonymous";
    this.audio.volume = this.volume;

    this.ws = null;
    this.wsTimer = null;
    this.pollTimer = null;

    this.applyAppearance();
    this.render();
    this.startProgressLoop();
    this.fetchSnapshot();
    this.connectWs();
  }

  applyAppearance() {
    const body = document.body;
    let isStandalone = false;
    try {
      isStandalone = window.self === window.top;
    } catch {
      isStandalone = false;
    }
    body.dataset.standalone = isStandalone ? "1" : "0";
    body.dataset.theme = this.params.theme;
    body.dataset.transparent = this.params.transparent ? "1" : "0";
    body.style.setProperty("--w-hue", String(this.params.hue));
    if (this.params.radius !== null) {
      body.style.setProperty("--w-radius", `${this.params.radius}px`);
    }
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute("content", this.params.theme);

    if (this.params.isAutoTheme && window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      mq.addEventListener?.("change", (ev) => {
        const nextTheme = ev.matches ? "light" : "dark";
        document.body.dataset.theme = nextTheme;
        if (meta) meta.setAttribute("content", nextTheme);
      });
    }
  }

  getServerNowMs() {
    return Date.now() + this.state.serverOffsetMs;
  }

  getElapsedSec() {
    const cur = this.state.current;
    if (!cur || !cur.startedAt) return 0;
    const elapsed = (this.getServerNowMs() - Number(cur.startedAt)) / 1000;
    const dur = Number(cur.duration) || 0;
    return dur > 0 ? Math.min(dur, Math.max(0, elapsed)) : Math.max(0, elapsed);
  }

  applyState(payload) {
    if (!payload || typeof payload !== "object") return;
    if (payload.serverTime) {
      this.state.serverOffsetMs = Number(payload.serverTime) - Date.now();
    }
    this.state.current = payload.current || null;
    this.state.upcoming = payload.upcoming || null;
    this.state.queue = Array.isArray(payload.queue) ? payload.queue : [];
    this.state.listenersCount = Number(payload.listenersCount || 0);
    this.state.broadcastPaused = Boolean(payload.broadcastPaused);
    this.state.connected = true;

    this.render();
    this.syncAudio();
  }

  async fetchSnapshot() {
    try {
      const res = await fetch(resolveApiUrl(this.apiBase, "/api/now-playing"), { cache: "no-store" });
      if (res.ok) {
        this.applyState(await res.json());
      }
    } catch {}
  }

  startFallbackPolling() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => this.fetchSnapshot(), 5000);
  }

  stopFallbackPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  connectWs() {
    if (this.wsTimer) {
      clearTimeout(this.wsTimer);
      this.wsTimer = null;
    }
    try {
      const ws = new WebSocket(buildWsUrl(this.apiBase));
      this.ws = ws;
      ws.onopen = () => {
        this.stopFallbackPolling();
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg && msg.type === "state") {
            this.applyState(msg);
          }
        } catch {}
      };
      ws.onerror = () => {
        this.startFallbackPolling();
      };
      ws.onclose = () => {
        this.startFallbackPolling();
        this.wsTimer = setTimeout(() => this.connectWs(), 4000);
      };
    } catch {
      this.startFallbackPolling();
    }
  }

  togglePlay() {
    this.playing = !this.playing;
    if (!this.playing) {
      this.audio.pause();
      this.activeTrackKey = "";
    } else {
      this.syncAudio(true);
    }
    this.render();
  }

  getVolumePct() {
    return this.muted ? 0 : Math.round(this.volume * 100);
  }

  getVolumeMeta() {
    if (this.muted || this.volume <= 0.001) {
      return { key: "mute", svg: ICON_MUTE, label: "Увімкнути звук" };
    }
    if (this.volume < 0.5) {
      return { key: "low", svg: ICON_VOL_LOW, label: "Вимкнути звук" };
    }
    return { key: "high", svg: ICON_VOL_HIGH, label: "Вимкнути звук" };
  }

  syncVolumeUI() {
    const pct = this.getVolumePct();
    const volInput = this.root.querySelector('[data-action="volume"]');
    if (volInput) {
      volInput.style.setProperty("--vol-pct", `${pct}%`);
      if (Number(volInput.value) !== pct) volInput.value = String(pct);
    }
    const muteBtn = this.root.querySelector('[data-action="mute"]');
    if (muteBtn) {
      const meta = this.getVolumeMeta();
      if (muteBtn.dataset.iconKey !== meta.key) {
        muteBtn.dataset.iconKey = meta.key;
        muteBtn.innerHTML = meta.svg;
      }
      if (muteBtn.title !== meta.label) {
        muteBtn.setAttribute("aria-label", meta.label);
        muteBtn.title = meta.label;
      }
    }
  }

  toggleMute() {
    if (this.muted && this.volume <= 0.001) {
      this.volume = 0.75;
      this.muted = false;
      try {
        localStorage.setItem(LS_VOL_KEY, String(this.volume));
      } catch {}
    } else {
      this.muted = !this.muted;
    }
    this.audio.volume = this.muted ? 0 : this.volume;
    this.syncVolumeUI();
    this.render();
  }

  setVolume(val) {
    const clamped = Math.min(1, Math.max(0, Number(val) || 0));
    this.volume = clamped;
    this.muted = clamped <= 0.001;
    this.audio.volume = this.muted ? 0 : this.volume;
    try {
      localStorage.setItem(LS_VOL_KEY, String(clamped));
    } catch {}
    this.syncVolumeUI();
  }

  syncAudio(forceReload = false) {
    if (!this.playing) return;
    const cur = this.state.current;
    if (!cur || !cur.id || this.state.broadcastPaused) {
      this.audio.pause();
      this.activeTrackKey = "";
      return;
    }
    const key = `${cur.id}:${cur.startedAt || 0}`;
    if (!forceReload && key === this.activeTrackKey && !this.audio.paused) {
      return;
    }
    this.activeTrackKey = key;
    const src = resolveApiUrl(this.apiBase, `/audio/track/${encodeURIComponent(cur.id)}`);
    this.audio.src = src;
    this.audio.volume = this.muted ? 0 : this.volume;

    const seekAndPlay = () => {
      const target = this.getElapsedSec();
      if (target > 1 && Number.isFinite(this.audio.duration) && target < this.audio.duration - 1) {
        try {
          this.audio.currentTime = target;
        } catch {}
      }
      this.audio.play().catch(() => {});
    };

    if (this.audio.readyState >= 1) {
      seekAndPlay();
    } else {
      this.audio.addEventListener("loadedmetadata", seekAndPlay, { once: true });
      this.audio.load();
    }
  }

  startProgressLoop() {
    setInterval(() => {
      const cur = this.state.current;
      const bar = this.root.querySelector(".w-progress-fill");
      const timeEl = this.root.querySelector("[data-time-cur]");
      if (!cur || !cur.duration) {
        if (bar) bar.style.width = "0%";
        if (timeEl) timeEl.textContent = "0:00";
        return;
      }
      const elapsed = this.getElapsedSec();
      const pct = Math.min(100, (elapsed / Number(cur.duration)) * 100);
      if (bar) bar.style.width = `${pct.toFixed(1)}%`;
      if (timeEl) timeEl.textContent = fmtDuration(elapsed);
    }, 500);
  }

  posterHtml(cur) {
    const rawPoster = cur?.animePoster;
    if (rawPoster) {
      const url = resolveApiUrl(this.apiBase, rawPoster);
      return `<div class="w-poster"><img src="${escapeHtml(url)}" alt="" loading="lazy" /></div>`;
    }
    return `<div class="w-poster" aria-hidden="true">桜</div>`;
  }

  render(force = false) {
    const cur = this.state.current;
    const paused = this.state.broadcastPaused || !cur;
    const nextKey = (this.state.queue || [])
      .slice(0, 2)
      .map((i) => `${i.id}:${i.votesCount || 0}`)
      .join(",");
    const renderKey = [
      cur?.id || "",
      cur?.title || "",
      cur?.artistDisplay || "",
      cur?.animeTitle || "",
      cur?.animePoster || "",
      cur?.requestedBy || "",
      this.state.upcoming?.id || "",
      this.state.listenersCount,
      paused ? "1" : "0",
      this.playing ? "1" : "0",
      this.muted ? "1" : "0",
      nextKey,
    ].join("|");
    if (!force && renderKey === this.lastRenderKey) return;
    this.lastRenderKey = renderKey;
    const title = cur?.title || (this.state.broadcastPaused ? "Етер на паузі" : "Очікування етеру…");
    const artist = cur?.artistDisplay || "sakuradio.";
    const anime = cur?.animeTitle || "";
    const themeTag = cur?.themeType ? ` • ${cur.themeType}` : "";
    const subLine = anime ? `${artist} • ${anime}` : artist;
    const listeners = listenersLabel(this.state.listenersCount);
    const playIcon = this.playing ? ICON_PAUSE : ICON_PLAY;
    const playAria = this.playing ? "Пауза" : "Слухати етер";
    const volMeta = this.getVolumeMeta();
    const volPct = this.getVolumePct();
    const dur = cur?.duration ? fmtDuration(cur.duration) : "0:00";
    const elapsed = cur?.duration ? fmtDuration(this.getElapsedSec()) : "0:00";
    const pct = cur?.duration ? Math.min(100, (this.getElapsedSec() / Number(cur.duration)) * 100).toFixed(1) : "0";
    const statusText = paused ? "ПАУЗА" : "LIVE";
    const styleClass = this.params.style === "poster" ? "w-poster-card" : `w-${this.params.style}`;
    const boxClasses = `w-box ${styleClass}${this.playing ? " is-playing" : ""}${paused ? " is-paused" : ""}${this.params.showControls ? " has-controls" : ""}`;

    let html = "";

    if (this.params.style === "compact") {
      html = `
        <div class="${boxClasses}">
          <div class="w-compact-main">
            ${this.posterHtml(cur)}
            <div class="w-compact-info">
              <div class="w-compact-top">
                <span class="w-pill"><span class="w-dot"></span>${statusText}</span>
                <span class="w-meta-sub w-truncate">sakuradio. • ${escapeHtml(listeners)}</span>
              </div>
              <div class="w-compact-title w-truncate" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
              <div class="w-compact-sub w-truncate" title="${escapeHtml(subLine)}">${escapeHtml(subLine)}</div>
            </div>
            ${
              this.params.showControls
                ? `<button type="button" class="w-play-btn" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                : `<div class="w-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
            }
          </div>
          <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    } else if (this.params.style === "badge") {
      html = `
        <div class="${boxClasses}">
          ${this.posterHtml(cur)}
          <div class="w-badge-info">
            <div class="w-badge-title w-truncate">${escapeHtml(title)}${cur?.artistDisplay ? ` — ${escapeHtml(artist)}` : ""}</div>
            <div class="w-badge-sub w-truncate">sakuradio.${anime ? ` • ${escapeHtml(anime)}` : ""}</div>
          </div>
          ${
            this.params.showControls
              ? `<button type="button" class="w-play-btn" data-action="play" aria-label="${playAria}">${playIcon}</button>`
              : `<div class="w-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
          }
        </div>
      `;
    } else if (this.params.style === "full") {
      const nextItems = (this.state.queue || []).slice(0, 2);
      const queueRows = nextItems.length
        ? nextItems
            .map(
              (item) => `
              <div class="w-queue-row">
                <div class="w-queue-row-text w-truncate">
                  <span class="w-queue-row-title">${escapeHtml(item.title)}</span>
                  <span class="w-queue-row-artist"> • ${escapeHtml(item.artistDisplay || "")}</span>
                </div>
                <span class="w-queue-votes">▲ ${Number(item.votesCount || 1)}</span>
              </div>`,
            )
            .join("")
        : this.state.upcoming
          ? `<div class="w-queue-row">
               <div class="w-queue-row-text w-truncate">
                 <span class="w-queue-row-title">${escapeHtml(this.state.upcoming.title || "")}</span>
                 <span class="w-queue-row-artist"> • ${escapeHtml(this.state.upcoming.artistDisplay || "")}</span>
               </div>
               <span class="w-meta-sub">Авто</span>
             </div>`
          : `<div class="w-meta-sub">Черга порожня — грає автоетер</div>`;

      html = `
        <div class="${boxClasses}">
          <div class="w-glow"></div>
          <div class="w-full-top">
            ${this.posterHtml(cur)}
            <div class="w-card-info">
              <div class="w-compact-top">
                <span class="w-pill"><span class="w-dot"></span>${statusText}</span>
                ${
                  cur?.requestedBy
                    ? `<span class="w-meta-sub w-truncate">Замовив ${escapeHtml(cur.requestedBy)}</span>`
                    : `<span class="w-meta-sub w-truncate">sakuradio.</span>`
                }
              </div>
              <div class="w-card-title w-truncate">${escapeHtml(title)}</div>
              <div class="w-card-anime w-truncate">${escapeHtml(subLine)}${escapeHtml(themeTag)}</div>
            </div>
            ${
              this.params.showControls
                ? `<button type="button" class="w-play-btn" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                : ""
            }
          </div>
          <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
          <div class="w-queue-section">
            <div class="w-queue-label">Далі в етері</div>
            <div class="w-queue-list">${queueRows}</div>
          </div>
          <div class="w-full-foot">
            <span class="w-meta-sub">${escapeHtml(listeners)} онлайн</span>
            <a class="w-brand-link" href="${escapeHtml(this.siteUrl)}" target="_blank" rel="noopener noreferrer">Замовити трек ↗</a>
          </div>
        </div>
      `;
    } else if (this.params.style === "poster") {
      const rawPoster = cur?.animePoster ? resolveApiUrl(this.apiBase, cur.animePoster) : "";
      const coverMedia = rawPoster
        ? `<img src="${escapeHtml(rawPoster)}" alt="" loading="lazy" />`
        : `<span class="w-poster-fallback" aria-hidden="true">桜</span>`;
      html = `
        <div class="${boxClasses}">
          <div class="w-poster-hero">
            ${coverMedia}
            <div class="w-poster-scrim"></div>
            <span class="w-poster-live"><span class="w-dot"></span>${statusText} • ${Number(this.state.listenersCount || 0)}</span>
            ${
              this.params.showControls
                ? `<button type="button" class="w-play-btn w-poster-play" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                : ""
            }
          </div>
          <div class="w-poster-body">
            <div class="w-poster-title w-truncate" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
            <div class="w-poster-sub w-truncate" title="${escapeHtml(subLine)}">${escapeHtml(subLine)}</div>
            <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
            <div class="w-poster-foot">
              <span class="w-mono" data-time-cur>${elapsed}</span>
              <a class="w-brand-link" href="${escapeHtml(this.siteUrl)}" target="_blank" rel="noopener noreferrer">sakuradio. ↗</a>
            </div>
          </div>
        </div>
      `;
    } else if (this.params.style === "vinyl") {
      const rawPoster = cur?.animePoster ? resolveApiUrl(this.apiBase, cur.animePoster) : "";
      const labelInner = rawPoster
        ? `<img src="${escapeHtml(rawPoster)}" alt="" loading="lazy" />`
        : `<span aria-hidden="true">桜</span>`;
      html = `
        <div class="${boxClasses}">
          <div class="w-vinyl-disc" aria-hidden="true">
            <div class="w-vinyl-label">${labelInner}</div>
            <div class="w-vinyl-hole"></div>
          </div>
          <div class="w-vinyl-plate">
            <div class="w-vinyl-top">
              <span class="w-pill"><span class="w-dot"></span>${paused ? "ПАУЗА" : "NOW PLAYING"}</span>
              ${
                this.params.showControls
                  ? `<button type="button" class="w-play-btn w-vinyl-play" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                  : `<div class="w-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
              }
            </div>
            <div class="w-vinyl-title w-truncate" title="${escapeHtml(title)}">${escapeHtml(title)}${cur?.artistDisplay ? ` — ${escapeHtml(artist)}` : ""}</div>
            <div class="w-vinyl-sub w-truncate">${escapeHtml(anime || "sakuradio.")}${anime ? " • sakuradio." : ""}</div>
            <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
          </div>
        </div>
      `;
    } else if (this.params.style === "banner") {
      const nextOne = (this.state.queue && this.state.queue[0]) || this.state.upcoming;
      const nextBox = nextOne
        ? `<div class="w-banner-next">
             <span class="w-banner-next-label">Далі в етері</span>
             <span class="w-banner-next-title w-truncate">${escapeHtml(nextOne.title || "")}</span>
             <span class="w-banner-next-sub w-truncate">${escapeHtml(nextOne.artistDisplay || "")}${nextOne.votesCount ? ` • ▲ ${Number(nextOne.votesCount)}` : ""}</span>
           </div>`
        : "";
      html = `
        <div class="${boxClasses}">
          <div class="w-banner-glow"></div>
          <div class="w-banner-main">
            ${this.posterHtml(cur)}
            <div class="w-banner-info">
              <div class="w-compact-top">
                <span class="w-pill"><span class="w-dot"></span>${paused ? "ПАУЗА" : "SAKURADIO LIVE"}</span>
                <span class="w-meta-sub w-truncate">${escapeHtml(listeners)} онлайн</span>
              </div>
              <div class="w-banner-title w-truncate" title="${escapeHtml(title)}">${escapeHtml(title)}${cur?.artistDisplay ? ` — ${escapeHtml(artist)}` : ""}</div>
              <div class="w-banner-sub w-truncate">${escapeHtml(anime || "Аніме онлайн-радіо")}${escapeHtml(themeTag)}${cur?.requestedBy ? ` • Замовив ${escapeHtml(cur.requestedBy)}` : ""}</div>
            </div>
            ${nextBox}
            <div class="w-banner-actions">
              ${
                this.params.showControls
                  ? `<button type="button" class="w-play-btn" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                  : `<div class="w-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
              }
              <a class="w-banner-cta" href="${escapeHtml(this.siteUrl)}" target="_blank" rel="noopener noreferrer">Відкрити ↗</a>
            </div>
          </div>
          <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    } else if (this.params.style === "ticker") {
      const nextOne = (this.state.queue && this.state.queue[0]) || this.state.upcoming;
      html = `
        <div class="${boxClasses}">
          ${
            this.params.showControls
              ? `<button type="button" class="w-play-btn w-ticker-play" data-action="play" aria-label="${playAria}">${playIcon}</button>`
              : ""
          }
          <span class="w-pill"><span class="w-dot"></span>${statusText}</span>
          <div class="w-ticker-text w-truncate">
            <strong class="w-ticker-title">${escapeHtml(cur?.artistDisplay ? `${artist} — ${title}` : title)}</strong>
            ${anime ? `<span class="w-ticker-sep">•</span><span class="w-ticker-anime">${escapeHtml(anime)}${escapeHtml(themeTag)}</span>` : ""}
            ${nextOne?.title ? `<span class="w-ticker-sep w-ticker-next-part">|</span><span class="w-ticker-next w-ticker-next-part">Далі: ${escapeHtml(nextOne.title)}</span>` : ""}
          </div>
          <div class="w-eq" aria-hidden="true"><span></span><span></span><span></span></div>
          <a class="w-brand-link" href="${escapeHtml(this.siteUrl)}" target="_blank" rel="noopener noreferrer">sakuradio. ↗</a>
        </div>
      `;
    } else {
      // card (default)
      html = `
        <div class="${boxClasses}">
          <div class="w-glow"></div>
          <div class="w-card-head">
            <div class="w-card-head-left">
              <span class="w-pill"><span class="w-dot"></span>${paused ? "ПАУЗА" : "У ЕТЕРІ"}</span>
              <span class="w-meta-sub w-truncate">${escapeHtml(listeners)}</span>
            </div>
            <a class="w-brand-link" href="${escapeHtml(this.siteUrl)}" target="_blank" rel="noopener noreferrer">sakuradio. ↗</a>
          </div>
          <div class="w-card-body">
            ${this.posterHtml(cur)}
            <div class="w-card-info">
              <div class="w-card-title w-truncate" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
              <div class="w-card-artist w-truncate" title="${escapeHtml(artist)}">${escapeHtml(artist)}</div>
              <div class="w-card-anime w-truncate">${escapeHtml(anime || "Аніме онлайн-радіо")}${escapeHtml(themeTag)}</div>
            </div>
            ${
              this.params.showControls
                ? `<button type="button" class="w-play-btn" data-action="play" aria-label="${playAria}">${playIcon}</button>`
                : `<div class="w-eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`
            }
          </div>
          <div class="w-card-foot">
            <div class="w-progress"><div class="w-progress-fill" style="width:${pct}%"></div></div>
            <div class="w-card-time">
              <span data-time-cur>${elapsed}</span>
              ${
                this.params.showControls
                  ? `<div class="w-vol-wrap">
                       <button type="button" class="w-mute-btn" data-action="mute" data-icon-key="${volMeta.key}" aria-label="${volMeta.label}" title="${volMeta.label}">${volMeta.svg}</button>
                       <input type="range" class="w-vol-slider" data-action="volume" min="0" max="100" value="${volPct}" style="--vol-pct:${volPct}%" aria-label="Гучність" />
                     </div>`
                  : ""
              }
              <span>${dur}</span>
            </div>
          </div>
        </div>
      `;
    }

    this.root.innerHTML = html;

    const playBtn = this.root.querySelector('[data-action="play"]');
    if (playBtn) playBtn.addEventListener("click", () => this.togglePlay());

    const muteBtn = this.root.querySelector('[data-action="mute"]');
    if (muteBtn) muteBtn.addEventListener("click", () => this.toggleMute());

    const volInput = this.root.querySelector('[data-action="volume"]');
    if (volInput) {
      volInput.addEventListener("input", (e) => {
        this.setVolume(Number(e.target.value) / 100);
      });
    }
    this.syncVolumeUI();
  }
}

(async function boot() {
  const params = parseParams();
  const apiBase = await detectApiBase(params.serverOverride);
  new EmbedApp(params, apiBase);
})();
