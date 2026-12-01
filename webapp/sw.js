/**
 * 小老虎studio 网页版 Service Worker
 *
 * 职责（只拦截两类请求，其余一律放行给网络/静态服务器）：
 *   1. GET /images/<name>  → 从 IndexedDB 读出 blob 返回（生成的图片只存在本机浏览器）
 *   2. GET /api/gallery/zip?files=a.png,b.png → 从 IndexedDB 打包 zip 下载
 */
'use strict';

importScripts('./js/zip.js');

const DB_NAME = 'xiaolaohu-studio-web';

function idbGet(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'name' });
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        const t = db.transaction('images', 'readonly');
        const r = t.objectStore('images').get(name);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      } catch (e) {
        reject(e);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'name' });
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        const t = db.transaction('images', 'readonly');
        const r = t.objectStore('images').getAll();
        r.onsuccess = () => resolve(r.result || []);
        r.onerror = () => reject(r.error);
      } catch (e) {
        reject(e);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

self.addEventListener('install', (e) => {
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // 图片回源
  if (url.pathname.startsWith('/images/')) {
    const name = decodeURIComponent(url.pathname.slice('/images/'.length));
    event.respondWith(
      idbGet(name)
        .then(async (rec) => {
          // IndexedDB 里只有「生成的图」。静态资源（灵感画廊的 cover-*.webp、
          // logo、manifest 等）同样走 /images/ 前缀，必须回源到静态服务器，
          // 否则会被这里误判成 404，画廊只剩渐变色块。
          if (!rec || !rec.blob) return fetch(event.request);
          return new Response(rec.blob, {
            headers: { 'Content-Type': rec.blob.type || 'image/png', 'Cache-Control': 'no-store' }
          });
        })
        .catch((e) => new Response('IndexedDB 读取失败：' + e.message, { status: 500 }))
    );
    return;
  }

  // 图库打包下载
  if (url.pathname === '/api/gallery/zip') {
    event.respondWith(
      (async () => {
        try {
          const asked = (url.searchParams.get('files') || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          if (!asked.length) return new Response(JSON.stringify({ ok: false, message: '没有选中任何图片' }), { status: 400 });
          if (asked.length > 500) {
            return new Response(JSON.stringify({ ok: false, message: '一次最多打包 500 张，分批下载吧' }), { status: 400 });
          }
          const all = await idbGetAll();
          const map = new Map(all.map((r) => [r.name, r]));
          const entries = [];
          for (const name of asked) {
            const rec = map.get(name);
            if (!rec) continue;
            entries.push({
              name,
              data: new Uint8Array(await rec.blob.arrayBuffer()),
              mtime: rec.mtime
            });
          }
          if (!entries.length) {
            return new Response(JSON.stringify({ ok: false, message: '选中的图片都不存在了' }), { status: 404 });
          }
          const zip = NaiZip.zipStore(entries);
          const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
          return new Response(zip, {
            headers: {
              'Content-Type': 'application/zip',
              'Content-Disposition': `attachment; filename="gallery-${stamp}.zip"`,
              'Cache-Control': 'no-store',
              'X-Gallery-Count': String(entries.length)
            }
          });
        } catch (e) {
          return new Response(JSON.stringify({ ok: false, message: e.message }), { status: 500 });
        }
      })()
    );
  }
});
