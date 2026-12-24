/* Cartable TCG — service worker : l'app s'ouvre même sans réseau.
 * Toujours le réseau d'abord (pour avoir la dernière version), la copie gardée sinon.
 * Les images des cartes et la base de données en ligne ne passent pas par ici. */
const CACHE = "cartable-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "db.js", "config.js", "manifest.webmanifest",
  "data/games.json", "icons/icon.svg", "icons/icon-192.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) cache.put(req.mode === "navigate" ? "index.html" : req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true }) || (req.mode === "navigate" && await cache.match("index.html"));
      return hit || new Response("Hors ligne", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
  })());
});
