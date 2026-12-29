// Runs in the background on the phone, even when the app is closed.
// 1) shows the alert when a push arrives  2) opens the right screen when it is tapped
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || 'Blood Donor Finder', {
    body: m.body || 'Tap to open the app',
    icon: 'icon-192.png',
    badge: 'badge.png',
    tag: m.tag,
    vibrate: [200, 100, 200, 100, 200],
    requireInteraction: true,
    data: { go: m.go === 'wait' ? 'wait' : 'give' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const go = e.notification.data.go;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window' });
    for (const c of open) {
      if (c.url.startsWith(self.registration.scope)) {
        c.postMessage({ go });
        return c.focus();
      }
    }
    return self.clients.openWindow('./?go=' + go);
  })());
});
