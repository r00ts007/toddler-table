// Retired. The old single-file app's service worker lived here.
// This replacement deletes the old cache, unregisters itself and reloads
// open pages, so returning visitors reach the current app in roots-edition/.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('roots-v')).map((k) => caches.delete(k)));
    await self.registration.unregister();
    const pages = await self.clients.matchAll({ type: 'window' });
    pages.forEach((p) => p.navigate(p.url));
  })());
});
