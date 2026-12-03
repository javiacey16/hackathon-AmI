// sw.js: service worker mínimo. En Android, las notificaciones solo se pueden
// mostrar desde un service worker, y desde ahí se reenvían al smartwatch (Wear OS).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => cs[0]?.focus()),
  );
});
