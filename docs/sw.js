/* sakuradio. PWA Service Worker — network-first shell caching, zero audio/API interference. */

const CACHE_NAME = "sakuradio-pwa-v2";
const CORE_ASSETS = [
  "./", "./index.html", "./manifest.webmanifest", "./assets/logo.png",
  "./assets/icon-192-v2.png", "./assets/icon-512-v2.png",
  "./assets/icon-maskable-512-v2.png", "./assets/apple-touch-icon-180-v2.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys
          .filter((k) => k.startsWith("sakuradio-pwa-") && k !== CACHE_NAME)
          .map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API calls, WebSockets, or media/audio streams
  if (
    url.pathname.includes("/api/") ||
    url.pathname.includes("/ws") ||
    url.pathname.includes("/media/") ||
    url.pathname.includes("/stream")
  ) {
    return;
  }

  // Network-first with offline cache fallback for shell & static assets
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          if (req.mode === "navigate") return caches.match("./index.html");
          return Response.error();
        }),
      ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow("./");
      return undefined;
    }),
  );
});
