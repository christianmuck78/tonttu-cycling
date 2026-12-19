const C = "ucbuddy-v68";
const SHELL = ["./", "index.html", "css/app.css", "js/i18n.js", "js/config.js", "js/test-codes.js", "js/news.js", "js/license.js", "js/move.js", "js/core.js", "js/voice.js", "js/share.js", "js/app.js", "manifest.webmanifest", "lib/leaflet.js", "lib/leaflet.css", "lib/googlemutant.js", "lib/protomaps-leaflet.js",
  "icons/logo.svg", "img/abend.jpg", "img/kurve.jpg", "img/rast.jpg", "img/kanal.jpg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
  "fonts/figtree-latin-wght-normal.woff2", "fonts/figtree-latin-ext-wght-normal.woff2"];
self.addEventListener("install", e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("ucbuddy-v") && x !== C).map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Kartenbilder: einmal geladen, offline aus dem Speicher
  if (u.hostname === "server.arcgisonline.com") { e.respondWith(caches.open("ucbuddy-tiles").then(c => c.match(e.request).then(r => r || fetch(e.request).then(x => { if (x.ok) c.put(e.request, x.clone()); return x; })))); return; }
  // eigene Grundkarte vom Dienst-Server: Kacheln je Kartenstand (?v=) unveränderlich, also aus dem Speicher zuerst
  if (/^\/v1\/map\/\d+\/\d+\/\d+\.mvt$/.test(u.pathname) && u.searchParams.get("v")) { e.respondWith(caches.open("ucbuddy-tiles").then(c => c.match(e.request).then(r => r || fetch(e.request).then(x => { if (x.ok) c.put(e.request, x.clone()); return x; })))); return; }
  if (u.origin !== location.origin) return;
  const key = u.origin + u.pathname;
  // no-cache: am Browser-Zwischenspeicher vorbei beim Server nachfragen, damit nie altes JS zu neuem HTML passt
  e.respondWith(fetch(new Request(e.request.url, { cache: "no-cache" })).then(r => { if (r.ok) { const cp = r.clone(); caches.open(C).then(c => c.put(key, cp)); } return r; })
    .catch(() => caches.match(key).then(r => r || caches.match(new URL("index.html", self.registration.scope).href))));
});
