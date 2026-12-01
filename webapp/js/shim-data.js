/**
 * shim-data.js — 网页版「数据类」端点垫片（依赖 shim-base.js，先于页面脚本加载）
 *
 * 对齐桌面版 nai-studio/server.js 的以下端点（响应结构逐字段一致）：
 *   GET  /api/vocab/stats              词库统计
 *   GET  /api/vocab/search?q&mode&limit&offset&minHot   5 万条 danbooru 标签检索
 *   GET  /api/vocab/tree               分类树
 *   GET  /api/vocab/templates          提示词模板
 *   GET  /api/recipes?category=        成品画师串配方（数据来自 lib-bundle.js 的 recipes 模块）
 *   GET  /api/recipes/:id?subject=     单条配方 + 主体拼接
 *   GET  /api/artists?q&style&limit&offset   画师库（内置 CATALOG + localStorage 自定义）
 *   GET  /api/artists/import-template  导入模板 JSON
 *   GET  /api/artists/verify/:tag      Danbooru 联网核验（浏览器直连，无后端代理）
 *   GET  /api/artists/:tag             单个画师
 *   POST /api/artists/import           画师串批量导入（存 localStorage）
 *   POST /api/vision-tags              视觉反推 —— 受限：网页版无后端视觉模型，返回明确提示
 *
 * 数据来源：
 *   - 词库：data/vocab/danbooru.json（3.2MB / 49,856 条）、tree.json、templates.json
 *     首次访问时 fetch + JSON.parse 一次，之后常驻内存缓存（页面生命周期内）。
 *   - 配方 / 内置画师：js/lib-bundle.js 的 window.__libs.recipes / window.__libs.artists
 *   - 自定义画师：localStorage（shim-base 的 store，key 见 README）
 *
 * ⚠ 公共层补丁：shim-base.js 拦截 /api/* 时会丢弃查询串（split('?')[0]），
 *   这里在进入 shim-base 之前把查询串挂到 init._xlsQuery 上传给 handler。
 *   该缺陷已报告，公共层修复后本补丁仍兼容（handler 只在查不到时降级）。
 */
(function () {
  'use strict';
  if (!window.SHIM) {
    console.error('[shim-data] 未找到 window.SHIM，请先加载 js/shim-base.js');
    return;
  }

  /* ---------------------------------------------------------------- */
  /* 公共层补丁：保留查询串                                             */
  /* ---------------------------------------------------------------- */
  (function patchFetchQuery() {
    if (window.__shimDataQueryPatched) return;
    window.__shimDataQueryPatched = true;
    const prev = window.fetch;
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          const p = input.replace(/^\.\//, '');
          if (p.startsWith('/api/') && p.indexOf('?') >= 0) {
            const qi = p.indexOf('?');
            init = Object.assign({}, init || {}, { _xlsQuery: p.slice(qi + 1) });
          }
        }
      } catch (e) { /* 补丁失败不影响原请求 */ }
      return prev.call(window, input, init);
    };
  })();

  /** handler 内取查询参数（配合上面的补丁） */
  function qs(init) {
    const raw = (init && init._xlsQuery) || '';
    try { return new URLSearchParams(raw); } catch (e) { return new URLSearchParams(); }
  }

  /* ---------------------------------------------------------------- */
  /* 词库加载（fetch 一次 + 内存缓存）                                    */
  /* ---------------------------------------------------------------- */
  const VOCAB = { items: null, tree: null, templates: null, loading: null };

  function loadJson(file) {
    // 相对路径走真实 fetch（shim-base 只拦 /api/*）
    return window.SHIM.(window.cacheDataFetch || realFetch)('data/vocab/' + file, { cache: 'force-cache' })
      .then((r) => {
        if (!r.ok) throw new Error('词库文件加载失败：' + file + ' HTTP ' + r.status);
        return r.json();
      });
  }

  function loadVocab() {
    if (VOCAB.items && VOCAB.tree && VOCAB.templates) return Promise.resolve(VOCAB);
    if (!VOCAB.loading) {
      VOCAB.loading = Promise.all([
        loadJson('danbooru.json').then((items) => { VOCAB.items = items; }),
        loadJson('tree.json').then((tree) => { VOCAB.tree = tree; }),
        loadJson('templates.json').then((t) => { VOCAB.templates = t || {}; })
      ]).then(() => {
        console.log('[shim-data] 词库就绪：' + VOCAB.items.length + ' 条标签');
        return VOCAB;
      }).catch((e) => {
        VOCAB.loading = null; // 允许下次重试
        throw e;
      });
    }
    return VOCAB.loading;
  }

  /* ---------------------------------------------------------------- */
  /* 词库端点                                                            */
  /* ---------------------------------------------------------------- */

  // 与 server.js /api/vocab/search 完全一致的滑窗检索逻辑
  window.SHIM.register('GET', '/api/vocab/search', async (init) => {
    const v = await loadVocab();
    const Q = qs(init);
    const raw = String(Q.get('q') || '').trim().toLowerCase();
    const limit = Math.min(300, Math.max(1, Number(Q.get('limit')) || 60));
    const offset = Math.max(0, Number(Q.get('offset')) || 0);
    const mode = String(Q.get('mode') || 'any');
    const minHot = Number(Q.get('minHot')) || 0;

    // 空查询：按热度取前 N（词库本身已按 hot 降序）
    if (!raw) {
      const pool = minHot ? v.items.filter((x) => x.h >= minHot) : v.items;
      return {
        total: pool.length,
        count: pool.slice(offset, offset + limit).length,
        items: pool.slice(offset, offset + limit)
      };
    }

    const spaced = raw.replace(/\s+/g, '_');
    const tokens = raw.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const it of v.items) {
      if (minHot && it.h < minHot) continue;
      const name = String(it.n).toLowerCase();
      const trans = String(it.t || '').toLowerCase();
      let score = 0;
      if (mode !== 'cn') {
        if (name === raw || name === spaced) score = 5;
        else if (name.startsWith(spaced)) score = 4;
        else if (name.includes(spaced)) score = 3;
      }
      if (mode !== 'en') {
        if (trans === raw || trans === spaced) score = Math.max(score, 5);
        else if (trans.startsWith(raw)) score = Math.max(score, 4);
        else if (trans.includes(raw)) score = Math.max(score, 3);
      }
      // 多词兜底：每个词都在标签名或中文里出现（如 "silver hair" 拆成 silver + hair）
      if (!score && tokens.length > 1) {
        const hay = name + ' ' + trans;
        if (tokens.every((t) => hay.includes(t))) score = 1;
      }
      if (score) scored.push({ it, score });
    }
    scored.sort((a, b) => b.score - a.score || b.it.h - a.it.h);
    return {
      total: scored.length,
      count: Math.max(0, Math.min(limit, scored.length - offset)),
      items: scored.slice(offset, offset + limit).map((x) => x.it)
    };
  });

  window.SHIM.register('GET', '/api/vocab/stats', async () => {
    const v = await loadVocab();
    const subgroups = v.tree.reduce((a, g) => a + (g.subs || []).length, 0);
    const tpl = Object.values(v.templates || {}).reduce((a, x) => a + (x || []).length, 0);
    return { total: v.items.length, groups: v.tree.length, subgroups, templates: tpl, dir: 'data/vocab', loaded: true };
  });

  window.SHIM.register('GET', '/api/vocab/tree', async () => {
    const v = await loadVocab();
    return { groups: v.tree };
  });

  window.SHIM.register('GET', '/api/vocab/templates', async () => {
    const v = await loadVocab();
    return { categories: v.templates || {} };
  });

  /* ---------------------------------------------------------------- */
  /* 配方库（数据在 lib-bundle.js 里，懒取避免加载顺序问题）                */
  /* ---------------------------------------------------------------- */
  function recipeLib() {
    const L = (window.__libs && window.__libs.recipes) || {};
    if (!L.RECIPES) throw new Error('配方数据未加载：请确认页面已引入 js/lib-bundle.js');
    return L;
  }

  function recipeBrief(r) {
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      model: r.model,
      note: r.note,
      artistCount: r.artists.length,
      artists: r.artists.map((a) => a.tag)
    };
  }

  const DEFAULT_NEGATIVE_FALLBACK = 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, username, blurry';

  window.SHIM.register('GET', '/api/recipes', (init) => {
    const L = recipeLib();
    const cat = String(qs(init).get('category') || '').trim();
    const list = cat ? L.RECIPES.filter((r) => r.category === cat) : L.RECIPES;
    return {
      categories: L.RECIPE_CATEGORIES,
      total: list.length,
      items: list.map((r) => Object.assign(recipeBrief(r), { prompt: r.prompt, promptV5: r.promptV5 || '', model: r.model, negative: r.negative }))
    };
  });

  window.SHIM.register('GET', '/api/recipes/:id', (init, params) => {
    const L = recipeLib();
    const id = decodeURIComponent(params.id || '').trim();
    const rec = L.RECIPES.find((r) => r.id === id) || L.RECIPES.find((r) => r.name === id) || null;
    if (!rec) throw new Error('配方不存在');
    const subject = String(qs(init).get('subject') || '').trim();
    const isV5 = /nai-diffusion-5/.test(String(rec.model || ''));
    const baseRaw = (isV5 && rec.promptV5) ? rec.promptV5 : (rec.prompt || '');
    const base = String(baseRaw).replace(/[,\s]+$/, '');
    return Object.assign({ recipe: rec }, {
      prompt: subject ? `${base}, ${subject}` : base,
      promptV5: rec.promptV5 || '',
      negative: rec.negative || DEFAULT_NEGATIVE_FALLBACK
    });
  });

  /* ---------------------------------------------------------------- */
  /* 画师库（内置 CATALOG + localStorage 自定义）                          */
  /* ---------------------------------------------------------------- */
  const CUSTOM_KEY = 'artists.custom';
  const VERIFY_CACHE_KEY = 'artists.verify-cache';
  const ARTIST_TAG_RE = /^[a-z0-9_()\-.' ]+$/;

  function loadCustomArtists() {
    const arr = window.SHIM.store.get(CUSTOM_KEY, []);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((a) => a && typeof a.tag === 'string' && a.tag.trim())
      .map((a) => ({
        tag: a.tag.trim(),
        cn: a.cn || a.tag,
        style: a.style || '自定义',
        desc: a.desc || '用户自定义画师',
        kw: Array.isArray(a.kw) ? a.kw : [],
        weight: typeof a.weight === 'number' ? a.weight : 1.0,
        hot: typeof a.hot === 'number' ? a.hot : 50
      }));
  }

  function saveCustomArtists(list) {
    return window.SHIM.store.set(CUSTOM_KEY, list);
  }

  function artistCatalog() {
    const L = (window.__libs && window.__libs.artists) || {};
    const builtin = Array.isArray(L.CATALOG) ? L.CATALOG : [];
    const map = new Map();
    for (const a of builtin) map.set(a.tag.toLowerCase(), a);
    for (const a of loadCustomArtists()) map.set(a.tag.toLowerCase(), a); // 自定义覆盖内置
    return [...map.values()];
  }

  function artistStyles(catalog) {
    const groups = (window.__libs && window.__libs.artists && window.__libs.artists.STYLE_GROUPS) || [];
    return [...new Set([...groups, ...catalog.map((a) => a.style)])];
  }

  function withLinks(a) {
    const bare = a.tag.replace(/\s*\(.*?\)\s*/g, '').trim();
    return Object.assign({}, a, {
      naiTag: 'artist:' + a.tag,
      links: {
        danbooru: 'https://danbooru.donmai.us/posts?tags=' + encodeURIComponent(a.tag),
        safebooru: 'https://safebooru.donmai.us/posts?tags=' + encodeURIComponent(a.tag),
        pixiv: 'https://www.pixiv.net/tags/' + encodeURIComponent(bare) + '/artworks'
      }
    });
  }

  // 与 compose.js 的 scoreArtist / searchArtists 一致
  function scoreArtist(a, q) {
    const s = q.toLowerCase().trim();
    if (!s) return 0;
    let score = 0;
    if (a.tag.toLowerCase() === s) score += 100;
    if (a.tag.toLowerCase().includes(s)) score += 40;
    if (a.cn && a.cn.toLowerCase().includes(s)) score += 40;
    if (a.style.includes(s)) score += 20;
    for (const k of a.kw || []) {
      const kl = String(k).toLowerCase();
      if (kl.includes(s) || s.includes(kl)) score += 15;
    }
    if (String(a.desc || '').toLowerCase().includes(s)) score += 8;
    return score;
  }

  function searchArtists(catalog, opt) {
    const o = opt || {};
    let list = catalog;
    if (o.style) list = list.filter((a) => a.style === o.style);
    if (o.q && o.q.trim()) {
      list = list
        .map((a) => ({ a, s: scoreArtist(a, o.q) }))
        .filter((x) => x.s > 0)
        .sort((x, y) => y.s - x.s || y.a.hot - x.a.hot)
        .map((x) => x.a);
    } else {
      list = [...list].sort((x, y) => y.hot - x.hot);
    }
    return { total: list.length, items: list.slice(o.offset || 0, (o.offset || 0) + (o.limit || 60)) };
  }

  function normArtistTag(raw) {
    return String(raw == null ? '' : raw)
      .replace(/^artist\s*:\s*/i, '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  window.SHIM.register('GET', '/api/artists', (init) => {
    const Q = qs(init);
    const catalog = artistCatalog();
    const r = searchArtists(catalog, {
      q: String(Q.get('q') || ''),
      style: String(Q.get('style') || ''),
      limit: Math.min(200, Math.max(1, Number(Q.get('limit')) || 60)),
      offset: Math.max(0, Number(Q.get('offset')) || 0)
    });
    return {
      total: r.total,
      count: r.items.length,
      styles: artistStyles(catalog),
      items: r.items.map(withLinks)
    };
  });

  // 注册顺序：import-template / verify 必须在 /:tag 之前
  window.SHIM.register('GET', '/api/artists/import-template', () => {
    // 桌面版直接回裸 JSON（带附件头）；网页版页面已改为本地 Blob 下载，此处兜底
    const sample = {
      mode: 'append',
      items: [
        { tag: 'wlop', cn: 'WLOP', style: '厚涂写实', desc: '影视级打光，布料与空气感强' },
        { tag: 'jagercoke', cn: 'jagercoke', style: '厚涂写实', desc: '3D 写实人像，皮肤质感强' }
      ]
    };
    return window.SHIM.json(sample);
  });

  window.SHIM.register('GET', '/api/artists/verify/:tag', async (init, params) => {
    const tag = decodeURIComponent(params.tag || '');
    if (!tag) return window.SHIM.bad(400, '缺少 tag');

    // 缓存 6 小时（内存 + localStorage），与桌面版口径一致
    const key = tag.toLowerCase();
    const cache = window.SHIM.store.get(VERIFY_CACHE_KEY, {});
    const hit = cache[key];
    if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.data;

    // 网页版无后端代理：浏览器直连 Danbooru（依赖该站允许 CORS 且本机可访问）
    const url = 'https://danbooru.donmai.us/tags.json?search%5Bname_matches%5D=' + encodeURIComponent(tag) + '&limit=1';
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 9000);
      const res = await window.SHIM.(window.cacheDataFetch || realFetch)(url, { signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('Danbooru 返回 ' + res.status);
      const arr = await res.json();
      const data = {
        tag,
        exists: Array.isArray(arr) && arr.length > 0,
        postCount: Array.isArray(arr) && arr[0] ? arr[0].post_count : 0
      };
      cache[key] = { at: Date.now(), data };
      window.SHIM.store.set(VERIFY_CACHE_KEY, cache);
      return data;
    } catch (e) {
      const msg = /abort/i.test(String(e && e.name)) ? '连接 Danbooru 超时（9 秒）' : String((e && e.message) || e);
      return window.SHIM.bad(502, '校验失败（网页版无后端代理，浏览器直连 danbooru.donmai.us 不通，请检查网络/代理）：' + msg);
    }
  });

  window.SHIM.register('GET', '/api/artists/:tag', (init, params) => {
    const tag = decodeURIComponent(params.tag || '');
    const catalog = artistCatalog();
    const n = String(tag || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
    let a = null;
    if (n) {
      a = catalog.find((x) => String(x.tag).toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '') === n)
        || catalog.find((x) => x.tag.toLowerCase().replace(/\s+/g, '') === String(tag).toLowerCase().replace(/\s+/g, ''))
        || catalog.find((x) => x.cn && x.cn.toLowerCase() === String(tag).toLowerCase())
        || (n.length >= 3 ? catalog.find((x) => {
          const xn = String(x.tag).toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
          return xn.startsWith(n) || n.startsWith(xn);
        }) : null);
    }
    if (!a) return window.SHIM.bad(404, '画师库里没有 ' + tag);
    return { artist: withLinks(a) };
  });

  window.SHIM.register('POST', '/api/artists/import', (init) => {
    let body = init && init.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { return window.SHIM.bad(400, '请求体不是合法 JSON'); }
    }
    body = body || {};
    const rawItems = Array.isArray(body.items) ? body.items : null;
    const mode = body.mode === 'replace' ? 'replace' : 'append';

    if (!rawItems) return window.SHIM.bad(400, 'items 必须是数组');
    if (!rawItems.length) return window.SHIM.bad(400, 'items 不能为空');
    if (rawItems.length > 2000) return window.SHIM.bad(400, '一次最多导入 2000 位画师');

    // append：内置 + 自定义里已有的都算重复；replace：只查本批内部重复
    const known = new Set();
    if (mode === 'append') {
      for (const a of artistCatalog()) known.add(String(a.tag).toLowerCase());
    }

    const added = [];
    const seen = new Set();
    let skipped = 0;

    for (const it of rawItems) {
      const src = typeof it === 'string' ? { tag: it } : it || {};
      const tag = normArtistTag(src.tag || src.name || src.artist);
      if (!tag || tag.length > 80 || !ARTIST_TAG_RE.test(tag)) { skipped++; continue; }
      if (seen.has(tag) || known.has(tag)) { skipped++; continue; }
      seen.add(tag);
      added.push({
        tag,
        cn: String(src.cn || tag).trim() || tag,
        style: String(src.style || '').trim() || '自定义',
        desc: String(src.desc || '').trim() || '导入的自定义画师',
        kw: Array.isArray(src.kw) ? src.kw.map(String).slice(0, 12) : [],
        weight: typeof src.weight === 'number' && src.weight > 0 ? src.weight : 1.0,
        hot: typeof src.hot === 'number' ? src.hot : 50
      });
    }

    if (mode === 'replace' && !added.length) {
      return window.SHIM.bad(400, '覆盖模式但没有任何有效画师，已拒绝执行（避免清空现有自定义库）');
    }

    const next = mode === 'replace' ? added : [...loadCustomArtists(), ...added];
    if (!saveCustomArtists(next)) {
      return window.SHIM.bad(500, 'localStorage 写入失败（可能空间已满），已中止导入');
    }
    const total = artistCatalog().length;
    console.log('[shim-data][画师导入] ' + mode + ' 新增 ' + added.length + ' · 跳过 ' + skipped + ' · 库内共 ' + total);
    return { added: added.length, skipped, total };
  });

  /* ---------------------------------------------------------------- */
  /* 视觉反推 —— 受限                                                    */
  /* ---------------------------------------------------------------- */
  // 桌面版 POST /api/vision-tags 依赖后端调 LLM 视觉模型（Ollama / 内置视觉服务），
  // 网页版无后端，无法本地实现，返回明确提示。
  window.SHIM.register('POST', '/api/vision-tags', () => {
    return window.SHIM.bad(501,
      '网页版暂不支持「看图反推标签」：该功能依赖桌面版后端的视觉大模型。' +
      '如需使用，请运行桌面版 nai-studio（server.js）后从桌面版操作。');
  });

  console.log('[shim-data] 数据类端点已注册：vocab×4 / recipes×2 / artists×5 / vision-tags(受限)');
})();
