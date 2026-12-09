/** Runtime configuration for local FastAPI, tunneled server, and GitHub Pages hosting. */

const LS_SERVER_URL = "sakuradio:server-url";
const LS_CLIENT_ID = "sakuradio:client-id";
const LS_NICK = "sakuradio:nick";
const SS_BEARER = "sakuradio:admin-bearer";

let resolvedApiBase = "";

function normalizeBaseUrl(raw) {
  if (!raw) return "";
  let s = String(raw).trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) {
    s = `https://${s}`;
  }
  return s.replace(/\/+$/, "");
}

export async function initConfig() {
  // 1. Query param ?server=https://... (convenient for sharing tunnel links on GitHub Pages)
  const params = new URLSearchParams(window.location.search);
  const queryServer = params.get("server") || params.get("api");
  if (queryServer) {
    const clean = normalizeBaseUrl(queryServer);
    if (clean) {
      setCustomServerUrl(clean);
      resolvedApiBase = clean;
      return resolvedApiBase;
    }
  }

  // 2. User override saved in localStorage
  try {
    const saved = normalizeBaseUrl(localStorage.getItem(LS_SERVER_URL));
    if (saved) {
      resolvedApiBase = saved;
      return resolvedApiBase;
    }
  } catch {}

  // 3. Static config.json alongside index.html
  try {
    const appBase = typeof window !== "undefined" ? window.__SAKURADIO_BASE__ || "" : "";
    const resp = await fetch(`${appBase}/config.json`, { cache: "no-store" });
    if (resp.ok) {
      const data = await resp.json();
      const fromFile = normalizeBaseUrl(data?.apiBaseUrl);
      if (fromFile) {
        resolvedApiBase = fromFile;
        return resolvedApiBase;
      }
    }
  } catch {}

  // 4. Same-origin fallback (when served directly by FastAPI or via reverse proxy)
  resolvedApiBase = "";
  return resolvedApiBase;
}

export function getApiBaseUrl() {
  return resolvedApiBase;
}

export function isCrossOriginBackend() {
  if (!resolvedApiBase) return false;
  try {
    return new URL(resolvedApiBase).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function setCustomServerUrl(url) {
  const clean = normalizeBaseUrl(url);
  resolvedApiBase = clean;
  try {
    if (clean) {
      localStorage.setItem(LS_SERVER_URL, clean);
    } else {
      localStorage.removeItem(LS_SERVER_URL);
    }
  } catch {}
  return clean;
}

export function apiUrl(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${resolvedApiBase}${normalized}`;
}

export function mediaUrl(pathOrUrl) {
  if (!pathOrUrl) return "";
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return apiUrl(pathOrUrl);
}

export function wsUrl(clientId, bearerToken = "", nick = "") {
  const base = resolvedApiBase || window.location.origin;
  const parsed = new URL(base);
  const proto = parsed.protocol === "https:" ? "wss:" : "ws:";
  let url = `${proto}//${parsed.host}/ws?clientId=${encodeURIComponent(clientId)}`;
  if (nick) {
    url += `&nick=${encodeURIComponent(String(nick).trim().slice(0, 30))}`;
  }
  if (bearerToken && isCrossOriginBackend()) {
    url += `&token=${encodeURIComponent(bearerToken)}`;
  }
  return url;
}

export function getOrCreateClientId() {
  try {
    let cid = localStorage.getItem(LS_CLIENT_ID);
    if (cid && /^[A-Za-z0-9_-]{8,64}$/.test(cid)) return cid;
    const rand = crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 20)
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
    cid = `cli_${rand}`;
    localStorage.setItem(LS_CLIENT_ID, cid);
    return cid;
  } catch {
    return `cli_${Math.random().toString(36).slice(2, 18)}`;
  }
}

export function getSavedNick() {
  try {
    return (localStorage.getItem(LS_NICK) || "").trim();
  } catch {
    return "";
  }
}

export function saveNick(nick) {
  const clean = String(nick || "").trim().slice(0, 30);
  try {
    if (clean) localStorage.setItem(LS_NICK, clean);
    else localStorage.removeItem(LS_NICK);
  } catch {}
  return clean;
}

export function getAdminBearer() {
  try {
    return sessionStorage.getItem(SS_BEARER) || "";
  } catch {
    return "";
  }
}

export function setAdminBearer(token) {
  try {
    if (token) sessionStorage.setItem(SS_BEARER, token);
    else sessionStorage.removeItem(SS_BEARER);
  } catch {}
}
