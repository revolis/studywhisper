/* StudyWhisper Service Worker — Network-First Shell + Hashed Chunk Cache + Preserved Offline School Audio */

const CACHE_NAME = "studywhisper-shell-v23";
const OFFLINE_AUDIO_CACHE = "studywhisper-offline-audio-v1";
const PRESERVED_CACHES = new Set([CACHE_NAME, OFFLINE_AUDIO_CACHE]);

const APP_SHELL_URLS = [
  "/",
  "/static/icon.svg",
  "/static/manifest.json",
  "/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL_URLS.map((url) =>
          fetch(url, { cache: "no-cache" })
            .then((res) => {
              if (res && res.ok) return cache.put(url, res);
              return null;
            })
            .catch(() => null)
        )
      )
    )
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => !PRESERVED_CACHES.has(k))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept SSE stream or API/export endpoints — app handles live & offline fallback directly
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/exports/")) {
    return;
  }

  // Network-first for HTML navigations so new deploys immediately pick up fresh hashed chunks
  const acceptsHtml = (req.headers.get("accept") || "").includes("text/html");
  if (req.mode === "navigate" || url.pathname === "/" || acceptsHtml) {
    event.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put("/", copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.open(CACHE_NAME).then((cache) =>
            cache.match("/").then((rootRes) => rootRes || cache.match(req))
          )
        )
    );
    return;
  }

  // Cache-first with runtime cache-put for immutable content-hashed Vite chunks
  const isHashedAsset =
    url.pathname.startsWith("/static/assets/") || url.pathname.startsWith("/assets/");

  if (isHashedAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Cache-first with background refresh for unhashed static assets & PWA icons
  const isStatic =
    url.pathname.startsWith("/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/apple-touch-icon.png";

  if (isStatic) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req, { ignoreSearch: true }).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.ok) {
                cache.put(req, res.clone()).catch(() => {});
              }
              return res;
            })
            .catch(() => cached);

          return cached || networkFetch;
        })
      )
    );
  }
});
