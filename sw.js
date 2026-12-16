// sw.js
const CACHE_VERSION = 'v2.1';
const CACHE_NAME = `tabata-${CACHE_VERSION}`;

const PRECACHE_URLS = [
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/timer.js',
  './js/storage.js',
  './js/sw-register.js',
  './js/version.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// Страница-заглушка, если совсем нет кэша и нет сети.
const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tabata — офлайн</title>
<style>
  body{margin:0;background:#0d1117;color:#e6edf3;font-family:system-ui,sans-serif;
       display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}
  h1{font-size:20px;margin:0 0 8px}
  p{color:#8b949e;font-size:14px;margin:0 0 16px}
  button{padding:12px 20px;border-radius:10px;border:none;background:#f0883e;color:#0d1117;
         font-weight:600;font-size:16px}
</style></head><body>
<div>
  <h1>Офлайн-режим ещё не готов</h1>
  <p>Откройте приложение один раз с интернетом, чтобы загрузить кэш. После этого оно будет работать без сети.</p>
  <button onclick="location.reload()">Повторить</button>
</div>
</body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Кэшируем файлы, не падая из-за отдельных ошибок.
      await Promise.allSettled(PRECACHE_URLS.map((u) => cache.add(u)));
      // Дублируем index.html под корневым ключом './' — чтобы навигация
      // на '/repo/' тоже попадала в кэш.
      try {
        const res = await cache.match('./index.html');
        if (res) await cache.put('./', res.clone());
      } catch { /* ignore */ }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('tabata-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

// --- Навигация: только кэш, сеть — фоново ---
async function handleNavigate(req) {
  const cache = await caches.open(CACHE_NAME);
  let cached =
    (await cache.match('./')) ||
    (await cache.match('./index.html')) ||
    (await caches.match(req));

  if (!cached) {
    try {
      // Пробуем сеть только если совсем нет кэша.
      const res = await fetchWithTimeout(req, 4000);
      if (res && res.ok) {
        cache.put('./index.html', res.clone());
        cache.put('./', res.clone());
        return res;
      }
    } catch { /* ignore */ }
    return new Response(OFFLINE_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  // Фоново обновляем index.html, если сеть есть (не блокируя ответ).
  fetchWithTimeout(req, 4000)
    .then((res) => {
      if (res && res.ok) {
        cache.put('./index.html', res.clone());
        cache.put('./', res.clone());
      }
    })
    .catch(() => {});

  return cached;
}

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), ms);
    fetch(req, { signal: controller.signal })
      .then((res) => { clearTimeout(t); resolve(res); })
      .catch((err) => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigate(req));
    return;
  }

  // Статика: cache-first, сеть — фоново.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) {
        fetchWithTimeout(req, 4000)
          .then((res) => { if (res && res.ok) cache.put(req, res.clone()); })
          .catch(() => {});
        return cached;
      }
      try {
        const res = await fetchWithTimeout(req, 4000);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data.type === 'GET_VERSION') {
    event.source?.postMessage({ type: 'VERSION', version: CACHE_VERSION });
  }
});
