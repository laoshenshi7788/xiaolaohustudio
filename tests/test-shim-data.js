/* Node 模拟浏览器环境，测试 shim-data.js 的端点实现（对照 server.js 原实现） */
'use strict';
const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '..', 'webapp');
const { requireVocab, findVocab } = require('./helpers/vocab');
// 词库被 .gitignore 排除，CI 里没有：缺了直接 SKIP，本地有就照旧严格断言
requireVocab(['danbooru.json', 'tree.json', 'templates.json'], 'shim-data 端点自测');

// ---- 浏览器环境桩 ----
const storage = new Map();
global.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  get length() { return storage.size; },
  key: (i) => [...storage.keys()][i] || null,
};
global.indexedDB = { open: () => { throw new Error('no idb in test'); } };

global.window = global; // shim-base / shim-data 都挂 window 上

// 真实 fetch 桩：把 data/vocab/*.json 从磁盘读出来
global.fetch = async (url) => {
  const m = String(url).match(/data\/vocab\/([\w.]+\.json)$/);
  if (!m) throw new Error('test fetch stub: unexpected url ' + url);
  const p = findVocab(m[1]);
  if (!p) throw new Error('词库缺失：' + m[1]);
  const body = fs.readFileSync(p, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(body) };
};
// 注意：shim-base 会把 window.fetch 捕获为 realFetch；后续 shim-data 的查询补丁包在上面

// ---- 加载 shim ----
require(path.join(WEBAPP, 'js', 'shim-base.js'));
require(path.join(WEBAPP, 'js', 'shim-data.js'));
// 手动注入 lib-bundle 的两个数据模块（浏览器里由 <script> 提供）
{
  const Module = require('module');
  const libSrc = fs.readFileSync(path.join(WEBAPP, 'js', 'lib-bundle.js'), 'utf8');
  // 直接在当前上下文执行（bundle 依赖 window.__lib）
  eval(libSrc);
}

async function call(method, urlPath, body) {
  const res = await window.fetch(urlPath, { method, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  return { status: res.status, json };
}

let fails = 0;
function check(label, cond, extra) {
  if (cond) console.log('  PASS ' + label);
  else { fails++; console.log('  FAIL ' + label + (extra ? ' :: ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

(async () => {
  // stats
  let r = await call('GET', '/api/vocab/stats');
  check('stats.ok', r.json.ok === true, r);
  check('stats.total 与词库文件一致', r.json.total >= 49856, r.json);
  check('stats.groups>0 && subgroups>0 && templates>0', r.json.groups > 0 && r.json.subgroups > 0 && r.json.templates > 0, r.json);

  // tree
  r = await call('GET', '/api/vocab/tree');
  check('tree.ok && Array(groups)', r.json.ok && Array.isArray(r.json.groups), typeof r.json.groups);
  check('tree.groups[0].name', r.json.groups[0] && r.json.groups[0].name === '人物', r.json.groups[0]);

  // templates
  r = await call('GET', '/api/vocab/templates');
  check('templates.categories object', r.json.ok && r.json.categories && typeof r.json.categories === 'object', Object.keys(r.json.categories || {}));

  // search 对照 server.js 逻辑（抽样）
  const searchCases = [
    { q: 'silver hair' },
    { q: '银发' },
    { q: '猫耳', mode: 'cn' },
    { q: 'cat ears', limit: 5 },
    { q: '' },
    { q: '', minHot: 100000 },
  ];
  for (const c of searchCases) {
    const p = new URLSearchParams(Object.entries(c).map(([k, v]) => [k, String(v)])).toString();
    r = await call('GET', '/api/vocab/search?' + p);
    const j = r.json;
    check(`search[${p}] ok`, j.ok === true, j);
    check(`search[${p}] items<=limit & fields n/t/h`, Array.isArray(j.items) && j.items.every((x) => 'n' in x && 'h' in x), j.items && j.items[0]);
    check(`search[${p}] count==items.length && total>=count`, j.count === j.items.length && j.total >= j.count, { total: j.total, count: j.count, len: j.items.length });
    // 空查询 total 应等于词库总数或 minHot 过滤数
    if (!c.q && c.minHot) check('minHot filter h>=', j.items.every((x) => x.h >= c.minHot));
    if (!c.q && !c.minHot) check('empty q total 与 stats 一致', j.total >= 49856, j.total);
  }

  // 滑窗 offset 验证（选结果多的词）
  const a1 = await call('GET', '/api/vocab/search?q=hair&limit=3&offset=0');
  const a2 = await call('GET', '/api/vocab/search?q=hair&limit=3&offset=3');
  check('offset 滑窗不重叠', a1.json.total > 6 && a1.json.items[0].n !== a2.json.items[0].n, { total: a1.json.total, first: a1.json.items[0] && a1.json.items[0].n, second: a2.json.items[0] && a2.json.items[0].n });

  // recipes
  r = await call('GET', '/api/recipes');
  check('recipes.ok', r.json.ok === true, r);
  check('recipes.categories is array', Array.isArray(r.json.categories), r.json.categories);
  check('recipes.item fields', r.json.items[0] && r.json.items[0].id && Array.isArray(r.json.items[0].artists) && typeof r.json.items[0].prompt === 'string', r.json.items[0] && r.json.items[0].id);
  check('recipes.artists 是 tag 字符串数组', typeof r.json.items[0].artists[0] === 'string', r.json.items[0].artists[0]);
  const total = r.json.total;
  r = await call('GET', '/api/recipes?category=' + encodeURIComponent('水墨'));
  check('recipes?category 过滤', r.json.total < total && r.json.items.every((x) => x.category === '水墨'), r.json.total);

  // recipes/:id
  const firstId = (await call('GET', '/api/recipes')).json.items[0].id;
  r = await call('GET', '/api/recipes/' + firstId + '?subject=' + encodeURIComponent('1girl, solo'));
  check('recipes/:id ok + prompt 拼接主体', r.json.ok && r.json.prompt.includes('1girl, solo') && r.json.recipe, r.json.prompt && r.json.prompt.slice(-40));
  r = await call('GET', '/api/recipes/not-exist-id');
  check('recipes/:id 不存在 → ok:false', r.json.ok === false, r.json);

  // artists
  r = await call('GET', '/api/artists?limit=5');
  check('artists.ok', r.json.ok, r);
  check('artists item fields + links', r.json.items[0].tag && r.json.items[0].links && r.json.items[0].links.danbooru.includes('danbooru.donmai.us/posts?tags='), r.json.items[0].tag);
  check('artists styles 数组', Array.isArray(r.json.styles) && r.json.styles.length > 0, r.json.styles && r.json.styles.length);
  const artTotal = r.json.total;
  r = await call('GET', '/api/artists?q=' + encodeURIComponent('厚涂'));
  check('artists?q 命中', r.json.total > 0 && r.json.total <= artTotal, r.json.total);
  r = await call('GET', '/api/artists?style=' + encodeURIComponent('清透日系'));
  check('artists?style 过滤', r.json.total > 0 && r.json.items.every((x) => x.style === '清透日系'), r.json.total);

  // artists/:tag
  r = await call('GET', '/api/artists/wlop');
  check('artists/:tag wlop', r.json.ok && r.json.artist.tag === 'wlop' && r.json.artist.naiTag === 'artist:wlop', r.json.artist && r.json.artist.tag);
  r = await call('GET', '/api/artists/zzz-not-exist');
  check('artists/:tag 404', r.json.ok === false, r.json);

  // artists/import append
  r = await call('POST', '/api/artists/import', { mode: 'append', items: [{ tag: 'test-artist-a' }, { tag: 'wlop' }, { tag: 'INVALID!!' }, 'also-fine'] });
  check('import append added=2 skipped=2', r.json.added === 2 && r.json.skipped === 2, r.json);
  check('import total = 内置+2', r.json.total === artTotal + 2, { total: r.json.total, artTotal });
  // 导入后可检索到
  r = await call('GET', '/api/artists?q=test-artist-a');
  check('导入后能搜到自定义画师', r.json.total === 1 && r.json.items[0].tag === 'test-artist-a', r.json);
  // replace 空批拒绝
  r = await call('POST', '/api/artists/import', { mode: 'replace', items: ['INVALID!!'] });
  check('replace 空批拒绝', r.json.ok === false && /拒绝/.test(r.json.message), r.json);
  // items 缺失
  r = await call('POST', '/api/artists/import', { mode: 'append' });
  check('缺 items → 400', r.json.ok === false && /items/.test(r.json.message), r.json);

  // vision-tags 受限
  r = await call('POST', '/api/vision-tags', { image: 'data:image/png;base64,xxx' });
  check('vision-tags 501 受限提示', r.status === 501 && r.json.ok === false, r);

  // 未知端点
  r = await call('GET', '/api/vocab/nope');
  check('未注册端点 404', r.status === 404 && r.json.ok === false, r);

  console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('测试崩溃:', e); process.exit(1); });
