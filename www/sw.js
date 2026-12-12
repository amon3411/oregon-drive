// Minimal service worker so the browser version can be installed. No fetch handler: live data is never cached.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
