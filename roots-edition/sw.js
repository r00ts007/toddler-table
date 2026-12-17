// Roots Global Toddler — minimal offline-support service worker.
// Cache-first for the app shell (index.html, styles.css, app_bundle.js, recipes.json),
// falling back to the network for anything else / on a cache miss.
//
// v16 (2026-12-06): Cloudflare Pages redirects /index.html (and /index) to /.
// Chrome refuses to show a page when a service worker answers a page load with
// a response that went through a redirect ("Response served by service worker
// has redirections"). So: the app shell caches './' instead of './index.html',
// every page load for /index.html is answered from the './' entry, and any
// response that was redirected is re-wrapped as a clean copy before it is
// cached or served.
const CACHE_NAME = 'roots-global-toddler-v23'; // v23 (2026-12-16): app renamed to Roots Global Toddler, icon label "Global Toddler"; old caches cleared by activate; v22 (2026-12-10): mobile pass — recipe amounts panel, numbered steps, counts, Contents order; v21 (2026-12-10): sign-in switched on (email + password); v17 (2026-12-06): My Kitchen (account.js, supabase-config.js); v18: Family needs + food_library.json; v19 (2026-12-07): recipes 43-47, R17 vitamin-C, chia rule; v20 (2026-12-10): food_library fixes, cook times, MyPlate wording
const APP_SHELL = [
  './',
  './styles.css',
  './app_bundle.js',
  './pager.js',
  './supabase-config.js',
  './account.js',
  './food_library.json',
  './recipes.json',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

const SCOPE_URL = new URL('./', self.registration.scope).href;

// A response that followed a redirect can't be used to answer a page load.
// Copy it into a plain response with the same body, status and headers.
async function cleanResponse(response) {
  if (!response || !response.redirected) return response;
  const body = await response.blob();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

// Page loads for the app's start page all share one cache entry: './'.
// Installed apps from before v16 still open /index.html (their saved start
// address), so that has to keep working too.
function shellRequestFor(request) {
  if (request.mode !== 'navigate') return request;
  const url = new URL(request.url);
  const scopePath = new URL(SCOPE_URL).pathname;
  const isStartPage = url.origin === self.location.origin &&
    (url.pathname === scopePath ||
     url.pathname === scopePath + 'index.html' ||
     url.pathname === scopePath + 'index');
  return isStartPage ? new Request(SCOPE_URL, { credentials: 'same-origin' }) : request;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(APP_SHELL.map(async (path) => {
        const response = await cleanResponse(await fetch(path, { cache: 'reload' }));
        if (!response.ok) throw new Error('App shell file failed to load: ' + path);
        await cache.put(path, response);
      })))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

// Notifies any open tabs that a background refresh found a genuinely
// different copy of an app-shell asset, so the page can offer the person
// a "refresh to update" prompt instead of silently running stale code
// until their next visit.
function notifyClientsOfUpdate() {
  self.clients.matchAll({ includeUncontrolled: true }).then((clientList) => {
    clientList.forEach((client) => client.postMessage({ type: 'ROOTS_UPDATE_AVAILABLE' }));
  });
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // recipes.json is the one piece of app-shell content that changes on its
  // own schedule (independent of a service-worker version bump), so it gets
  // network-first: always try the live copy, cache it for offline use, and
  // only fall back to the cached copy if the network is unavailable.
  const isRecipesJson = event.request.url.endsWith('/recipes.json') || event.request.url.endsWith('recipes.json');

  if (isRecipesJson) {
    event.respondWith(
      fetch(event.request)
        .then(cleanResponse)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Everything else in the app shell: cache-first for instant offline loads,
  // with a background refresh so the cache doesn't go stale. The refresh is
  // wrapped in waitUntil so the service worker isn't terminated mid-write.
  //
  // Cache-first means this request itself still serves the OLD cached copy
  // even when the network has a newer one — that's the point, for instant
  // loads on unreliable kitchen wifi. But for the app shell's HTML/JS/CSS
  // (not images/fonts/etc — those changing silently doesn't matter), if the
  // background fetch turns up content that's actually different from what
  // was cached, tell any open tabs so they can prompt for a refresh, rather
  // than the person running stale code for an entire extra session with no
  // way to know a fix or new recipe is one reload away.
  const isShellAsset = ['document', 'script', 'style'].includes(event.request.destination);
  const request = shellRequestFor(event.request);

  event.respondWith(
    caches.match(request).then((cachedRaw) => {
      // An entry cached by an older worker may itself be a redirected copy.
      const cachedPromise = cleanResponse(cachedRaw);
      return cachedPromise.then((cached) => {
        // Clone synchronously, BEFORE the cached response is handed to the page:
        // once the page reads it, cached.clone() throws "body already used" and
        // the update comparison silently never runs.
        const cachedForCompare = cached ? cached.clone() : null;
        const refresh = fetch(request).then(cleanResponse).then(async (response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            if (isShellAsset && cachedForCompare) {
              try {
                const [oldText, newText] = await Promise.all([cachedForCompare.text(), copy.clone().text()]);
                if (oldText !== newText) notifyClientsOfUpdate();
              } catch (_) { /* comparison is best-effort; never block the response on it */ }
            }
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, copy);
          }
          return response;
        });
        // Registered before the handler returns (calling waitUntil after the
        // handler finishes throws InvalidStateError) so the worker stays alive
        // for the write.
        event.waitUntil(refresh.catch(() => {}));
        return cached || refresh.catch(() => cached);
      });
    })
  );
});
