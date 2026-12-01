const CACHE_NAME = "prithvi-private-emr-shell-v3";
const APP_SHELL = [
  "/emr/",
  "/emr/index.html",
  "/emr/config.js",
  "/emr/style.css",
  "/emr/emr.js",
  "/emr/manifest.json"
];
const REFRESH_ONLINE = new Set(["/emr/index.html", "/emr/config.js", "/emr/style.css", "/emr/emr.js"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("prithvi-private-emr-shell-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith("/emr/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then((response) => response).catch(() => caches.match("/emr/index.html"))
    );
    return;
  }

  if (APP_SHELL.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (REFRESH_ONLINE.has(url.pathname)) {
          try {
            const response = await fetch(request, { cache: "no-cache" });
            if (response.ok) {
              const cache = await caches.open(CACHE_NAME);
              await cache.put(request, response.clone());
            }
            return response;
          } catch (error) {
            if (cached) return cached;
            throw error;
          }
        }

        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      })()
    );
  }
});
