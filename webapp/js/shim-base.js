/**
 * shim-base.js — 网页版公共契约层（必须在所有 shim-*.js 之前加载）
 *
 * 职责：
 * 1. fetch 拦截框架：拦截 /api/* 请求，按注册的路由表分发；未命中则透传真实 fetch
 * 2. 路由注册 API：window.SHIM.register(method, pattern, handler)
 *    - pattern 形如 '/api/jobs'、'/api/jobs/:id'（:xxx 为路径参数）
 * 3. 存储封装：
 *    - window.SHIM.store：localStorage JSON 读写（带默认值与迁移）
 *    - window.SHIM.idb：IndexedDB 封装（图片 blob 存取、删除、列表）
 * 4. 响应工具：window.SHIM.ok(data, status) / window.SHIM.bad(status, message)
 *    - 与桌面版约定一致：成功 { ok:true, ...data }，失败 { ok:false, message }
 *
 * 各分片（shim-core.js / shim-data.js / shim-gallery.js）只允许通过
 * window.SHIM.register 挂自己的路由，禁止互相改文件。
 */
(function () {
  'use strict';
  if (window.SHIM) return; // 防重复加载

  // ---------- 原始 fetch ----------
  const realFetch = window.fetch.bind(window);

  // ---------- 路由表 ----------
  const routes = []; // { method, parts, handler }

  function matchPattern(pattern) {
    return pattern.split('/').filter(Boolean).map((seg) => (seg.startsWith(':') ? { name: seg.slice(1) } : { literal: seg }));
  }

  function matchRequest(method, pathname) {
    const segs = pathname.split('/').filter(Boolean);
    for (const r of routes) {
      if (r.method !== method) continue;
      if (r.parts.length !== segs.length) continue;
      const params = {};
      let okMatch = true;
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i];
        if (p.literal !== undefined) {
          if (p.literal !== segs[i]) { okMatch = false; break; }
        } else {
          params[p.name] = decodeURIComponent(segs[i]);
        }
      }
      if (okMatch) return { handler: r.handler, params };
    }
    return null;
  }

  // ---------- 响应工具 ----------
  function json(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  function ok(data, status) { return json(Object.assign({ ok: true }, data || {}), status); }
  function bad(status, message, extra) {
    return json(Object.assign({ ok: false, message: message || '未知错误' }, extra || {}), status);
  }


  // ---- 数据缓存：词库/配方等大 JSON 只下一次，之后从 Cache Storage 读 ----
  var __rawFetch = window.fetch.bind(window);
  window.cacheDataFetch = function (url, opts) {
    var u = String(url);
    if (!/\/data\//.test(u) || (opts && opts.method && opts.method !== 'GET') || typeof caches === 'undefined') {
      return __rawFetch(url, opts);
    }
    return caches.open('xls-data-v1').then(function (cache) {
      return cache.match(u).then(function (hit) {
        if (hit) return hit;
        return __rawFetch(url, opts).then(function (res) {
          if (res && res.ok) cache.put(u, res.clone()).catch(function () {});
          return res;
        });
      });
    }).catch(function () { return __rawFetch(url, opts); });
  };

  // ---------- localStorage 封装 ----------
  const PREFIX = 'xls_'; // 小老虎studio web 本地存储前缀
  const store = {
    get(key, def) {
      try {
        const raw = localStorage.getItem(PREFIX + key);
        return raw === null ? def : JSON.parse(raw);
      } catch { return def; }
    },
    set(key, val) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); return true; }
      catch (e) { console.error('[shim] localStorage 写入失败', key, e); return false; }
    },
    remove(key) { localStorage.removeItem(PREFIX + key); },
    keys() {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
      }
      return out;
    },
  };

  // ---------- IndexedDB 封装 ----------
  const DB_NAME = 'xiaolaohu-web';
  const STORE_IMG = 'images';   // key: 文件名（如 img-xxx.png），value: { blob, createdAt, meta }
  const STORE_META = 'imgmeta'; // key: 文件名，value: { prompt, model, seed, createdAt, width, height, recipeId }
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_IMG)) db.createObjectStore(STORE_IMG);
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(db, storeName, mode) { return db.transaction(storeName, mode).objectStore(storeName); }

  function idbReq(store, fn) {
    return new Promise((resolve, reject) => {
      const r = fn(store);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  const idb = {
    async putImage(name, blob, meta) {
      const db = await openDb();
      await idbReq(tx(db, STORE_IMG, 'readwrite'), (s) => s.put({ blob, createdAt: Date.now() }, name));
      await idbReq(tx(db, STORE_META, 'readwrite'), (s) => s.put(meta || {}, name));
    },
    async getImage(name) {
      const db = await openDb();
      return idbReq(tx(db, STORE_IMG, 'readonly'), (s) => s.get(name));
    },
    async getMeta(name) {
      const db = await openDb();
      return idbReq(tx(db, STORE_META, 'readonly'), (s) => s.get(name));
    },
    async listImages() {
      const db = await openDb();
      const keys = await idbReq(tx(db, STORE_IMG, 'readonly'), (s) => s.getAllKeys());
      const metas = await idbReq(tx(db, STORE_META, 'readonly'), (s) => s.getAll());
      const allKeys = await idbReq(tx(db, STORE_META, 'readonly'), (s) => s.getAllKeys());
      // metas 与 allKeys 顺序一致；keys 可能多于 metas（无 meta 的旧数据）
      const map = {};
      allKeys.forEach((k, i) => { map[k] = metas[i] || {}; });
      return keys.map((k) => ({ name: k, meta: map[k] || {} }));
    },
    async deleteImage(name) {
      const db = await openDb();
      await idbReq(tx(db, STORE_IMG, 'readwrite'), (s) => s.delete(name));
      await idbReq(tx(db, STORE_META, 'readwrite'), (s) => s.delete(name));
    },
    async clearImages() {
      const db = await openDb();
      await idbReq(tx(db, STORE_IMG, 'readwrite'), (s) => s.clear());
      await idbReq(tx(db, STORE_META, 'readwrite'), (s) => s.clear());
    },
    /** 导出全部数据（含 localStorage 与图片）为对象，供导入导出 ZIP 用 */
    async exportAll() {
      const images = [];
      for (const it of await this.listImages()) {
        const rec = await this.getImage(it.name);
        if (rec && rec.blob) images.push({ name: it.name, meta: it.meta, blob: rec.blob });
      }
      const config = {};
      store.keys().forEach((k) => { config[k] = store.get(k); });
      return { version: 1, exportedAt: new Date().toISOString(), config, images };
    },
  };

  // ---------- 拦截 fetch ----------
  async function handleApi(pathname, init) {
    const method = ((init && init.method) || 'GET').toUpperCase();
    const m = matchRequest(method, pathname);
    if (!m) return bad(404, `网页版未实现该接口：${method} ${pathname}`);
    try {
      const res = await m.handler(init || {}, m.params, pathname);
      if (res instanceof Response) return res;
      return ok(res);
    } catch (err) {
      console.error('[shim]', method, pathname, err);
      return bad(500, String((err && err.message) || err));
    }
  }

  window.fetch = async function (input, init) {
    const isRequest = input instanceof Request;
    let url = typeof input === 'string' ? input : (isRequest ? input.url : (input && input.url) || '');
    // 相对路径 /api/* 才拦截
    if (url.startsWith('/api/') || url.startsWith('./api/') || (isRequest && url.includes('/api/') && !/^https?:/.test(url))) {
      const u = url.replace(/^\.\//, '');
      if (u.startsWith('/api/')) {
        const qIdx = u.indexOf('?');
        const pathname = qIdx === -1 ? u : u.slice(0, qIdx);
        const effectiveInit = Object.assign({}, init || {});
        // 从 Request 对象补全 method / body（app.js 若用 new Request() 传参也能取到）
        if (isRequest) {
          if (!init || !init.method) effectiveInit.method = input.method;
          if ((!init || init.body === undefined || init.body === null) && input.method !== 'GET' && input.method !== 'HEAD') {
            try { effectiveInit.body = await input.clone().text(); } catch { /* body 已消费则忽略 */ }
          }
        } else if (!effectiveInit.method) {
          effectiveInit.method = 'GET';
        }
        // 解析查询串传给 handler（保留 _xlsQuery 兼容 shim-data 的补丁）
        if (qIdx !== -1) effectiveInit._xlsQuery = new URLSearchParams(u.slice(qIdx + 1));
        return handleApi(pathname, effectiveInit);
      }
    }
    return realFetch(input, init);
  };

  // ---------- 全局注册对象 ----------
  window.SHIM = {
    register(method, pattern, handler) {
      routes.push({ method: String(method).toUpperCase(), parts: matchPattern(pattern), handler });
    },
    ok, bad, json,
    store, idb,
    realFetch,
    version: 'web-1.0.0',
  };
})();
