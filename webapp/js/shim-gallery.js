/**
 * shim-gallery.js — 图库 / 统计 / 定时任务 分片（依赖 shim-base.js，须在其后加载）
 *
 * 拦截的端点（对照桌面版 server.js + scheduler.js 语义）：
 *   GET/POST /api/gallery           分页列出 IndexedDB 里的图片（含 meta）
 *   GET      /api/images            图片名列表（含 meta）
 *   GET      /api/images/:name      返回图片 blob（Response，Content-Type 按存储类型）
 *   DELETE   /api/images/:name      删除单张
 *   POST     /api/gallery/delete    批量删除 {files:[...]} → {deleted, skipped, marked}
 *   POST     /api/gallery/zip       批量打包 {files:[...]} → application/zip
 *   GET      /api/stats             出图统计（localStorage，key 'stats'）
 *   POST     /api/stats/clear       清空失败明细
 *   GET/POST /api/schedules         定时任务（localStorage，key 'schedules'）
 *   PATCH/DELETE /api/schedules/:id 任务启停与删除
 *   POST     /api/schedules/:id/run 立即执行一次
 *   POST     /api/preset-cover      桌面版专属功能，网页版返回 ok:false
 *
 * 注意：
 * - shim-base 拦截 fetch 时会丢掉查询字符串（pathname.split('?')[0]），
 *   所以分页与打包一律走 POST body 传参，GET 仅保留默认第 1 页的兜底。
 * - 出图链路（/api/jobs、/api/workflow/step）由 shim-core / shim-data 实现，
 *   本分片只负责在页面上下文里 fetch 触发，不自己调 NovelAI。
 * - 定时任务用 setInterval 每分钟检查，仅在加载了本文件的页面打开期间生效；
 *   关掉页面/浏览器后不会在后台运行，需要常驻请用桌面版 scheduler.js。
 */
(function () {
  'use strict';
  if (!window.SHIM) {
    console.error('[shim-gallery] 必须先加载 shim-base.js');
    return;
  }

  const { register, bad, store, idb } = window.SHIM;

  /* ---------------- 工具 ---------------- */

  async function parseBody(init) {
    if (!init || init.body == null) return {};
    try {
      if (typeof init.body === 'string') return JSON.parse(init.body || '{}');
      if (typeof init.body.text === 'function') return JSON.parse((await init.body.text()) || '{}');
    } catch (e) {
      /* 坏 JSON 按空 body 处理 */
    }
    return {};
  }

  function clampInt(v, lo, hi, def) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  }

  /** 只取文件名，防路径类 key（IndexedDB key 本身无目录语义，这里纯粹防御） */
  function baseName(s) {
    return String(s || '').split(/[\\/]/).pop();
  }

  /* ---------------- ZIP 打包（store 模式） ----------------
   * 历史：js/zip.js 的 NaiZip.zipStore 曾把中央目录头实时写进主体流，导致 EOCD 的
   * cdOff 指向错误、zip 解不开；现已由队友修复（makeU8 只构造不写流）。
   * 本分片仍保留一份按 server.js buildZipStore 语义实现的版本，挂到
   * SHIM.gallery.zipStore 供 io.js 等复用，两实现语义一致、互为冗余。
   */
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();

  function crc32(u8) {
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function dosStamp(ms) {
    const d = new Date(Number.isFinite(ms) ? ms : Date.now());
    const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
    const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time, date };
  }

  /** entries: [{ name, data:Uint8Array, mtime? }] → Blob（application/zip） */
  function buildZipStore(entries) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    const used = new Set();
    let offset = 0;

    for (const e of entries) {
      // 重名自动加序号：a.png → a-2.png
      let name = e.name;
      if (used.has(name.toLowerCase())) {
        const dot = name.lastIndexOf('.');
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let i = 2;
        while (used.has(`${base}-${i}${ext}`.toLowerCase())) i++;
        name = `${base}-${i}${ext}`;
      }
      used.add(name.toLowerCase());

      const nameBuf = enc.encode(name);
      const data = e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
      const flag = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0; // 非 ASCII 置 UTF-8 位
      const crc = crc32(data);
      const { time, date } = dosStamp(e.mtime);

      const local = new Uint8Array(30);
      const ldv = new DataView(local.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, flag, true);
      ldv.setUint16(8, 0, true); // 0 = store
      ldv.setUint16(10, time, true);
      ldv.setUint16(12, date, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, data.length, true);
      ldv.setUint32(22, data.length, true);
      ldv.setUint16(26, nameBuf.length, true);
      ldv.setUint16(28, 0, true);
      chunks.push(local, nameBuf, data);

      const cen = new Uint8Array(46);
      const cdv = new DataView(cen.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, flag, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, time, true);
      cdv.setUint16(14, date, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, data.length, true);
      cdv.setUint16(28, nameBuf.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      central.push(cen, nameBuf);

      offset += 30 + nameBuf.length + data.length;
    }

    const cenSize = central.reduce((n, b) => n + b.length, 0);
    central.forEach((b) => chunks.push(b));
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cenSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);
    chunks.push(eocd);

    return new Blob(chunks, { type: 'application/zip' });
  }

  /* 暴露给 io.js / 其他分片复用（zip.js 修复前请勿用 NaiZip.zipStore） */
  window.SHIM.gallery = { zipStore: buildZipStore, crc32 };

  /* ---------------- 图库列表 ---------------- */

  async function galleryList(init) {
    const b = await parseBody(init);
    const page = clampInt(b.page, 1, 1e9, 1);
    const pageSize = clampInt(b.pageSize, 1, 200, 60);
    const sort = b.sort === 'old' ? 'old' : 'new';

    const rows = await idb.listImages(); // [{name, meta}]
    rows.sort((x, y) => {
      const tx = Number(x.meta && x.meta.createdAt) || 0;
      const ty = Number(y.meta && y.meta.createdAt) || 0;
      return sort === 'old' ? tx - ty : ty - tx;
    });

    const start = (page - 1) * pageSize;
    const items = [];
    for (const it of rows.slice(start, start + pageSize)) {
      let size = 0;
      let mtime = Number(it.meta && it.meta.createdAt) || 0;
      try {
        const rec = await idb.getImage(it.name);
        if (rec) {
          if (rec.blob) size = rec.blob.size;
          if (!mtime && rec.createdAt) mtime = rec.createdAt;
        }
      } catch (e) {
        /* 取不到记录也照样出现在列表里 */
      }
      items.push({
        file: it.name,
        url: '', // 网页版没有 /images/* 静态路由，页面按 file 经 /api/images/:name 取 blob
        size,
        mtime,
        prompt: (it.meta && it.meta.prompt) || '',
        model: (it.meta && it.meta.model) || '',
        seed: it.meta && it.meta.seed != null ? it.meta.seed : null,
        width: (it.meta && it.meta.width) || 0,
        height: (it.meta && it.meta.height) || 0,
      });
    }
    // 网页版图片全部在 IndexedDB，没有 cover-* 派生副本，无需隐藏逻辑
    return { total: rows.length, page, pageSize, items, hiddenCovers: 0 };
  }

  register('GET', '/api/gallery', galleryList);
  register('POST', '/api/gallery', galleryList); // 页面实际用 POST 传分页参数（见文件头说明）

  /* ---------------- 单张图片 ---------------- */

  register('GET', '/api/images/:name', async (init, params) => {
    const rec = await idb.getImage(params.name);
    if (!rec || !rec.blob) return bad(404, '图片不存在：' + params.name);
    return new Response(rec.blob, {
      status: 200,
      headers: {
        'Content-Type': rec.blob.type || 'image/png',
        'Cache-Control': 'no-store',
      },
    });
  });

  register('GET', '/api/images', async () => {
    const rows = await idb.listImages();
    return { total: rows.length, items: rows.map((r) => ({ name: r.name, meta: r.meta || {} })) };
  });

  /* DELETE /api/images/:name 与 POST /api/preset-cover 由 shim-core 注册（shim-core 先加载，
   * 先注册先命中，本分片不再重复挂载，避免死代码误导维护）：
   *   - DELETE /api/images/:name：shim-core 版是超集（idb.deleteImage + revoke 对象 URL +
   *     从内存任务 items 摘除，对齐 server.js 语义）
   *   - POST /api/preset-cover：shim-core 返回 {ok:true} 空实现，网页版封面不落盘 */

  /* ---------------- 批量删除 ---------------- */

  register('POST', '/api/gallery/delete', async (init) => {
    const b = await parseBody(init);
    const asked = Array.isArray(b.files) ? b.files : [];
    if (!asked.length) return bad(400, '没有选中任何图片');

    const deleted = [];
    const skipped = [];
    for (const raw of asked) {
      const name = baseName(raw);
      if (!name) { skipped.push(String(raw)); continue; }
      try {
        const rec = await idb.getImage(name);
        if (!rec) { skipped.push(name); continue; }
        await idb.deleteImage(name);
        deleted.push(name);
      } catch (e) {
        skipped.push(name);
      }
    }
    return { deleted, skipped, marked: 0 };
  });

  /* ---------------- 批量打包下载 ---------------- */

  register('POST', '/api/gallery/zip', async (init) => {
    if (!window.SHIM.gallery || !window.SHIM.gallery.zipStore) return bad(500, '内部错误：zip 打包器缺失');
    const b = await parseBody(init);
    const asked = Array.isArray(b.files) ? b.files : [];
    if (!asked.length) return bad(400, '没有选中任何图片');
    if (asked.length > 500) return bad(400, '一次最多打包 500 张，分批下载吧');

    const entries = [];
    const missing = [];
    for (const raw of asked) {
      const name = baseName(raw);
      if (!name) continue;
      try {
        const rec = await idb.getImage(name);
        if (!rec || !rec.blob) throw new Error('missing');
        entries.push({
          name,
          data: new Uint8Array(await rec.blob.arrayBuffer()),
          mtime: rec.createdAt,
        });
      } catch (e) {
        missing.push(name);
      }
    }
    if (!entries.length) return bad(404, '选中的图片都不存在了');

    const blob = window.SHIM.gallery.zipStore(entries);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="gallery-${stamp}.zip"`,
        'X-Gallery-Count': String(entries.length),
        'X-Gallery-Missing': String(missing.length),
      },
    });
  });

  register('GET', '/api/gallery/zip', async () =>
    bad(400, '网页版请用 POST /api/gallery/zip（body {files:[...]}）：垫片不透传查询参数'));

  /* ---------------- 出图统计 ---------------- */

  const STATS_KEY = 'stats';
  const FAILS_MAX = 50;

  function readStats() {
    const s = store.get(STATS_KEY, null) || { total: 0, success: 0, fail: 0, lastFailAt: null, fails: [], startedAt: null };
    if (!Array.isArray(s.fails)) s.fails = [];
    if (s.startedAt == null) {
      s.startedAt = Date.now();
      store.set(STATS_KEY, s);
    }
    return s;
  }

  /** 供 shim-core 等其他分片在出图成败时调用（与桌面版 recordSuccess/recordFail 同语义） */
  const statsRecorder = {
    recordSuccess() {
      const s = readStats();
      s.total++;
      s.success++;
      store.set(STATS_KEY, s);
    },
    recordFail(job, error, source) {
      const s = readStats();
      s.total++;
      s.fail++;
      s.lastFailAt = Date.now();
      s.fails.unshift({
        id: (job && job.id) || '',
        error: String(error || '未知错误').slice(0, 400),
        at: s.lastFailAt,
        source: source || 'web',
      });
      if (s.fails.length > FAILS_MAX) s.fails.length = FAILS_MAX;
      store.set(STATS_KEY, s);
    },
  };
  window.SHIM.statsRecorder = statsRecorder;

  register('GET', '/api/stats', async () => {
    const s = readStats();
    return {
      total: s.total,
      success: s.success,
      fail: s.fail,
      lastFailAt: s.lastFailAt,
      fails: s.fails,
      startedAt: s.startedAt,
    };
  });

  register('POST', '/api/stats/clear', async () => {
    const s = readStats();
    const n = s.fails.length;
    s.fails = [];
    s.lastFailAt = null;
    store.set(STATS_KEY, s);
    return { cleared: n };
  });

  /* ---------------- 定时任务 ---------------- */

  const SCH_KEY = 'schedules';
  let TASKS = store.get(SCH_KEY, []);
  if (!Array.isArray(TASKS)) {
    TASKS = [];
    store.set(SCH_KEY, TASKS);
  }
  let running = null; // 当前正在执行的任务 id，避免并发堆叠

  function saveTasks() {
    store.set(SCH_KEY, TASKS);
  }

  const now = () => Date.now();

  function nextRunOf(t, from) {
    from = from || now();
    if (!t.enabled) return null;
    if (t.type === 'daily') {
      const parts = String(t.time || '08:00').split(':');
      const hh = Number(parts[0]) || 0;
      const mm = Number(parts[1]) || 0;
      const d = new Date(from);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= from) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    const gap = Math.max(1, Number(t.intervalMinutes) || 60) * 60000;
    const base = t.lastRun || t.createdAt || from;
    return base + gap;
  }

  function decorate(t) {
    return {
      id: t.id,
      idea: t.idea,
      mode: t.mode || 'strict',
      type: t.type || 'interval',
      intervalMinutes: t.intervalMinutes || 60,
      time: t.time || '08:00',
      count: t.count || 1,
      size: t.size || '832x1216',
      enabled: !!t.enabled,
      createdAt: t.createdAt,
      lastRun: t.lastRun || null,
      lastResult: t.lastResult || null,
      nextRun: nextRunOf(t),
    };
  }

  async function wfStep(payload) {
    const r = await fetch('/api/workflow/step', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok || d.ok === false) throw new Error(d.message || '步骤失败');
    return d;
  }

  /** 与桌面版 scheduler.js 的 runTask 同链路：工作流五步 → 提交 /api/jobs（由 shim-core 拦截执行） */
  async function runTask(t) {
    if (running) return { skipped: true, reason: '已有任务在执行' };
    running = t.id;
    const startedAt = now();
    try {
      const idea = t.idea;
      const mode = t.mode || 'strict';

      const r1 = await wfStep({ step: 'pick_recipe', idea });
      const r2 = await wfStep({ step: 'extract_subject', idea, mode });
      const tags = r2.tags || [];
      const r3 = await wfStep({ step: 'fill_details', idea, tags, mode });
      const r4 = await wfStep({ step: 'negatives', idea, tags, mode });
      const r5 = await wfStep({
        step: 'assemble',
        recipeId: r1.recipe_id,
        tags,
        camera: r3.camera,
        lighting: r3.lighting,
        composition: r3.composition,
        negative: r4.negative,
      });

      const body = {
        prompt: r5.prompt,
        negative: r5.negative,
        model: 'nai-diffusion-4-5-full',
        size: t.size || '832x1216',
        count: Math.min(4, Math.max(1, Number(t.count) || 1)),
        steps: 28,
        guidance: 5.5,
        sampler: 'k_euler',
        noiseSchedule: 'karras',
        ucPreset: 1,
        qualityToggle: true,
        seed: -1,
      };
      const jr = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const jd = await jr.json();
      if (!jr.ok || jd.ok === false) throw new Error(jd.message || '提交出图失败');

      t.lastRun = startedAt;
      t.lastResult = {
        ok: true,
        prompt: r5.prompt.slice(0, 300),
        recipe: r1.name || '',
        jobId: jd.jobId || (jd.job && jd.job.id) || null,
        at: new Date().toISOString(),
      };
      saveTasks();
      return { ok: true, jobId: t.lastResult.jobId };
    } catch (e) {
      t.lastRun = startedAt;
      t.lastResult = { ok: false, error: String((e && e.message) || e), at: new Date().toISOString() };
      saveTasks();
      return { ok: false, error: t.lastResult.error };
    } finally {
      running = null;
    }
  }

  /* 网页版限制：setInterval 只在当前页面存活期间计时；关掉页面/浏览器后不会在后台运行。
     要 7×24 常驻请用桌面版 scheduler.js。本文件不注册 Service Worker，也不实现 Periodic Background Sync 调度。 */
  /* 每分钟检查到期任务（20s 轮询 + 分钟去重，和桌面版一致） */
  let lastTickMinute = '';
  setInterval(() => {
    const d = new Date();
    const minuteKey = `${d.getHours()}:${d.getMinutes()}`;
    if (minuteKey === lastTickMinute) return;
    lastTickMinute = minuteKey;

    if (running) return;
    const t = TASKS.find((x) => x.enabled && nextRunOf(x) <= now());
    if (t) runTask(t).catch(() => {});
  }, 20000);

  register('GET', '/api/schedules', async () => ({
    items: TASKS.map(decorate),
    runningId: running,
    webOnly: true,
    notice: '网页版定时任务仅在页面打开时运行，关掉页面即停止；需要常驻请用桌面版。',
  }));

  register('POST', '/api/schedules', async (init) => {
    const b = await parseBody(init);
    const idea = String(b.idea || '').trim().slice(0, 500);
    if (!idea) return bad(400, '需要一句画面描述');

    const t = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      idea,
      mode: ['strict', 'expand', 'simple'].includes(b.mode) ? b.mode : 'strict',
      type: b.type === 'daily' ? 'daily' : 'interval',
      intervalMinutes: Math.max(5, Math.min(1440, Number(b.intervalMinutes) || 60)),
      time: /^\d{1,2}:\d{2}$/.test(String(b.time || '')) ? String(b.time) : '08:00',
      count: Math.min(4, Math.max(1, Number(b.count) || 1)),
      size: String(b.size || '832x1216'),
      enabled: true,
      createdAt: now(),
      lastRun: null,
      lastResult: null,
    };
    TASKS.push(t);
    saveTasks();
    return { task: decorate(t) };
  });

  register('PATCH', '/api/schedules/:id', async (init, params) => {
    const t = TASKS.find((x) => x.id === params.id);
    if (!t) return bad(404, '任务不存在');
    const b = await parseBody(init);
    if (typeof b.enabled === 'boolean') t.enabled = b.enabled;
    if (b.idea) t.idea = String(b.idea).slice(0, 500);
    if (['strict', 'expand', 'simple'].includes(b.mode)) t.mode = b.mode;
    if (b.type === 'daily' || b.type === 'interval') t.type = b.type;
    if (b.intervalMinutes) t.intervalMinutes = Math.max(5, Math.min(1440, Number(b.intervalMinutes)));
    if (/^\d{1,2}:\d{2}$/.test(String(b.time || ''))) t.time = String(b.time);
    saveTasks();
    return { task: decorate(t) };
  });

  register('DELETE', '/api/schedules/:id', async (init, params) => {
    const i = TASKS.findIndex((x) => x.id === params.id);
    if (i === -1) return bad(404, '任务不存在');
    TASKS.splice(i, 1);
    saveTasks();
    return { deleted: true };
  });

  register('POST', '/api/schedules/:id/run', async (init, params) => {
    const t = TASKS.find((x) => x.id === params.id);
    if (!t) return bad(404, '任务不存在');
    return runTask(t);
  });

  /* ---------------- 预设封面 ----------------
   * POST /api/preset-cover 已由 shim-core 注册（见上方 DELETE 说明处），此处不再挂载。 */
})();
