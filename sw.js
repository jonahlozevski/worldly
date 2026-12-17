// Offline support. Bump VERSION whenever the app shell changes.
const VERSION = "v222";
const SHELL = ["./", "index.html", "manifest.json", "icons/globe-app-192.png", "icons/globe-app-512.png", "icons/globe-app-mask2-512.png", "icons/wl-touch-180.png", "icons/globe-48.png", "icons/globe-64.png", "icons/globe-192.png",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.hostname.endsWith("supabase.co")) return; // never cache your data or logins
  if (url.pathname.endsWith("/version.json")) return; // the admin preview check must always reach GitHub
  if (req.mode === "navigate" || url.pathname.endsWith("index.html")){
    const key = /\/next\/(index\.html)?$/.test(url.pathname) ? "next/index.html" : "index.html"; // the admin preview is saved apart from the live app
    // the app page: try the network first so updates arrive, fall back to the saved copy offline
    // no-cache: always ask GitHub for the newest version
    e.respondWith(fetch(req, {cache: "no-cache"}).then(r => { const c = r.clone(); caches.open(VERSION).then(x => x.put(key, c)); return r; })
      .catch(() => caches.match(key)));
    return;
  }
  // everything else (icons, fonts, the sync library): saved copy first, refresh in the background
  e.respondWith(caches.match(req).then(hit => {
    const net = fetch(req).then(r => { if (r.ok || r.type === "opaque") { const c = r.clone(); caches.open(VERSION).then(x => x.put(req, c)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});

// Notifications from the server
self.addEventListener("push", e => {
  let d = {}; try { d = e.data.json(); } catch { d = {title: "Worldly", body: e.data ? e.data.text() : ""}; }
  e.waitUntil(self.registration.showNotification(d.title || "Worldly", {body: d.body || "", icon: "icons/globe-app-192.png", badge: "icons/globe-app-192.png", data: {url: d.url || "./"}, tag: d.tag || undefined, renotify: !!d.tag})); // renotify: a newer one with the same tag still pops up
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || "./", self.registration.scope).href;
  e.waitUntil(clients.matchAll({type: "window", includeUncontrolled: true}).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    if (open){ open.focus(); return open.navigate(url); }
    return clients.openWindow(url);
  }));
});
