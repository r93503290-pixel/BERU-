const CACHE_NAME = 'beru-ai-shell-v2';
const SHELL_ASSETS = ['/manifest.json', '/icons/beru-192.svg', '/icons/beru-512.svg'];

function isViteOrSourceModuleRequest(url) {
  const path = url.pathname;
  if (
    path.startsWith('/src/') ||
    path.startsWith('/node_modules/') ||
    path.startsWith('/@') ||
    path.includes('/.vite/') ||
    url.searchParams.has('v') ||
    url.searchParams.has('t') ||
    url.searchParams.has('import') ||
    url.searchParams.has('direct')
  ) {
    return true;
  }
  if (!path.startsWith('/assets/') && /\.(tsx?|jsx?|mjs|map)$/i.test(path)) {
    return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js' || url.pathname.startsWith('/ws/')) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(JSON.stringify({ error: 'Offline: unable to reach server.' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    );
    return;
  }

  // Never intercept or cache Vite dev source modules, HMR endpoints, or ?v= optimized deps
  if (isViteOrSourceModuleRequest(url)) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/').then((cached) => cached || Response.error()))
    );
    return;
  }

  // Cache only static icons, manifest, and fingerprinted production assets under /assets/
  const isStaticAsset =
    url.pathname === '/manifest.json' ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/assets/');
  if (!isStaticAsset) {
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const netFetch = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || netFetch;
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Beru AI',
    body: 'You have a new notification.',
    url: '/',
    category: 'automations',
    notificationId: '',
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    const text = event.data ? event.data.text() : '';
    if (text) payload.body = text;
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Beru AI', {
      body: payload.body || '',
      icon: '/icons/beru-192.svg',
      badge: '/icons/beru-192.svg',
      tag: payload.notificationId || `beru-${payload.category || 'general'}`,
      renotify: true,
      data: {
        url: payload.url || '/',
        notificationId: payload.notificationId || '',
        category: payload.category || 'general',
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  const notificationId = (event.notification.data && event.notification.data.notificationId) || '';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({
            type: 'NOTIFICATION_CLICKED',
            url: targetUrl,
            notificationId,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
