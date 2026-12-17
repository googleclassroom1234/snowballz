
const BASE = "/snowballz";
const GAME = BASE + "/Games/Cork7";

self.addEventListener("install", event => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);

  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/")) {
    const target = GAME + url.pathname;
    event.respondWith(fetch(target + url.search));
    return;
  }
});
