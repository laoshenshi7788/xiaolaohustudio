/* 小老虎studio · PWA Service Worker
 * 只缓存界面外壳（HTML/CSS/JS/图标），api 与图片永远走网络，
 * 避免出图结果被旧缓存盖住。
 */
const CACHE = 'xiaolaohu-shell-v2';
const SHELL = [
  '/',
  '/style.css',
  '/app.js',
  '/logo-64.png',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.webmanifest'
];
// 界面代码走「网络优先」，避免更新后还看到旧 JS
const NETWORK_FIRST = ['/', '/index.html', '/app.js', '/style.css'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // 动态数据不缓存
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/images/')) return;

  // 界面代码网络优先：先拿最新的，拿不到才用缓存
  if (NETWORK_FIRST.includes(url.pathname)) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) {
        // 后台顺手更新一份
        fetch(req)
          .then((res) => {
            if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          })
          .catch(() => {});
        return hit;
      }
      return fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match('/'));
    })
  );
});
