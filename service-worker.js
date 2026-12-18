/* PrintKiosk static-shell cache. Authenticated Supabase/API responses are never cached. */
const BUILD = 'pk-20261218-r10.4-live-report-qr';
const CACHE_NAME = `printkiosk-shell-${BUILD}`;
const V = `?v=${BUILD}`;
const APP_SHELL = [
  './', './index.html', './customer.html', './connect.html', './approve.html', './.nojekyll', './manifest.webmanifest',
  `./css/v4.css${V}`, `./css/themes.css${V}`, `./css/styles.css${V}`, `./css/components.css${V}`, `./css/responsive.css${V}`, `./css/polish.css${V}`, `./css/stability.css${V}`, `./css/ux32.css${V}`, `./css/ux41.css${V}`, `./css/ux42.css${V}`, `./css/ux43.css${V}`, `./css/ux44.css${V}`, `./css/ux45.css${V}`, `./css/ux46.css${V}`, `./css/rebuild.css${V}`, `./css/customer.css${V}`, `./css/theme-system.css${V}`, `./css/customer-experience.css${V}`, `./css/experience-v7.css${V}`,
  `./js/app.js${V}`, `./js/customer.js${V}`, `./js/theme-controls.js${V}`, `./js/pair-connect.js${V}`, `./js/pair-approve.js${V}`, `./js/qrcode.js${V}`, `./js/auth-bridge.js${V}`, `./js/config.js${V}`, `./js/supabase.js${V}`,
  `./js/auth/auth-service.js${V}`, `./js/device-role.js${V}`, `./js/services/database-diagnostics.js${V}`,
  `./js/components/toast.js${V}`, `./js/utils/dom.js${V}`,
  `./agent/PrintKiosk-Agent.ps1${V}`, `./agent/Install-PrintKiosk-Connector.ps1${V}`, `./agent/Remove-PrintKiosk-Connector.ps1${V}`, `./css/etlas-finish.css${V}`,
  './assets/icons/icon.svg', './assets/icons/icon-192.png', './assets/icons/icon-512.png', './assets/logo/printkiosk-mark.svg'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith('printkiosk-shell-') && key !== CACHE_NAME).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function cacheCloneSafely(cacheKey, response) {
  if (!response || !response.ok || response.type !== 'basic' || response.bodyUsed) return;
  let copy;
  try {
    // Clone synchronously before any consumer can read the original body.
    copy = response.clone();
  } catch (error) {
    // A response already consumed elsewhere must never break the live request.
    return;
  }
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(cacheKey, copy);
  } catch (error) {
    // Caching is optional. A cache failure must not turn a successful network
    // response into a failed page load.
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Never cache Supabase or CDN traffic.

  if (request.mode === 'navigate') {
    const cacheUrl = new URL(request.url);
    cacheUrl.search = '';
    cacheUrl.hash = '';
    const cacheKey = cacheUrl.href;
    const isCustomerPortal = cacheUrl.pathname.endsWith('/customer.html');
    event.respondWith(fetch(request).then(async response => {
      await cacheCloneSafely(cacheKey, response);
      return response;
    }).catch(async () => {
      const cached = await caches.match(cacheKey);
      if (cached) return cached;
      if (!isCustomerPortal) {
        const appShell = await caches.match(new URL('./index.html', self.location).href);
        if (appShell) return appShell;
      }
      return new Response('PrintKiosk is offline. Reconnect to the internet and scan the shop QR again.', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }));
    return;
  }

  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(async response => {
    await cacheCloneSafely(request, response);
    return response;
  })));
});
