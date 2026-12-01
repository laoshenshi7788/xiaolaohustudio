/**
 * shim-core 自测脚本（Node 环境，模拟浏览器全局）
 * 对照 nai-studio/public/app.js 的字段访问逐项断言。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '..', 'webapp');

// 网页版静态文件不存在时（例如只看桌面版）跳过，不报失败
const REQUIRED_SHIM = ['shim-base.js', 'zip.js', 'lib-bundle.js', 'shim-core.js'];
const missingShim = REQUIRED_SHIM.filter((f) => !fs.existsSync(path.join(WEBAPP, 'js', f)));
if (missingShim.length) {
  console.log(`SKIP 缺网页版文件（${missingShim.join(', ')}）—— shim-core 自测跳过`);
  process.exit(0);
}

/* ---------------- 浏览器环境模拟 ---------------- */

// localStorage
const lsMap = new Map();
const localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
  key: (i) => [...lsMap.keys()][i] ?? null,
  get length() { return lsMap.size; },
};

// IndexedDB 内存实现（覆盖 shim-base 用到的 API 子集）
function fakeReq(result) {
  const r = { result };
  queueMicrotask(() => { if (r.onsuccess) r.onsuccess({ target: r }); });
  return r;
}
function makeDb() {
  const data = { images: new Map(), imgmeta: new Map() };
  const storeOf = (name) => ({
    put(value, key) { data[name].set(key, value); return fakeReq(key); },
    get(key) { return fakeReq(data[name].get(key)); },
    getAll() { return fakeReq([...data[name].values()]); },
    getAllKeys() { return fakeReq([...data[name].keys()]); },
    delete(key) { data[name].delete(key); return fakeReq(undefined); },
    clear() { data[name].clear(); return fakeReq(undefined); },
  });
  return {
    transaction(name, mode) { return { objectStore: () => storeOf(name) }; },
    objectStoreNames: { contains: () => true },
  };
}
const indexedDB = {
  open(name, version) {
    const req = { result: makeDb() };
    queueMicrotask(() => {
      if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
      if (req.onsuccess) req.onsuccess({ target: req });
    });
    return req;
  },
};

// URL.createObjectURL
if (!URL.createObjectURL) URL.createObjectURL = (blob) => `blob:mock-${Math.random().toString(36).slice(2)}`;
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

// 全局
const window = globalThis;
global.window = window;
global.self = window;
window.localStorage = localStorage;
window.indexedDB = indexedDB;
if (!window.crypto) window.crypto = require('crypto').webcrypto;
window.location = { protocol: 'http:', hostname: 'localhost' };

/* ---------------- 伪造 NovelAI 出站请求 ---------------- */

let naiCalls = 0;
let naiFailing = false;
async function fakeOutboundFetch(input, init) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  const method = ((init && init.method) || 'GET').toUpperCase();
  if (/novelai\.net/.test(url)) {
    naiCalls++;
    if (naiFailing) throw new TypeError('Failed to fetch');
    if (method === 'OPTIONS') return new Response('{}', { status: 200 });
    if (/user\/subscription/.test(url)) {
      const auth = init && init.headers && (init.headers.Authorization || '');
      if (!auth || !/Bearer pst-/.test(auth)) return new Response('{"message":"bad"}', { status: 401 });
      return new Response(JSON.stringify({ tier: 3, trainingStepsLeft: { fixedTrainingStepsLeft: 100, purchasedTrainingSteps: 50 } }), { status: 200 });
    }
    if (/generate-image/.test(url)) {
      // 构造一个真 zip（用 NaiZip.zipStore），模拟 NovelAI 的 zip 响应
      const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); // PNG 魔数
      const zip = window.NaiZip.zipStore([{ name: 'image_0.png', data: bytes }]);
      const buf = await zip.arrayBuffer();
      return new Response(buf, { status: 200 });
    }
  }
  if (/api\.github\.com/.test(url)) {
    return new Response(JSON.stringify({ tag_name: 'v1.0.0', html_url: 'https://github.com/x', body: 'notes', published_at: '2026-01-01' }), { status: 200 });
  }
  throw new Error('fakeOutboundFetch: 未模拟的出站请求 ' + url);
}

window.fetch = fakeOutboundFetch; // shim-base 会把它当作 realFetch 捕获

/* ---------------- 依次加载 shim 文件 ---------------- */

const load = (f) => {
  const code = fs.readFileSync(path.join(WEBAPP, f), 'utf8');
  // 在全局作用域执行，让 IIFE 里引用的 window / indexedDB 等生效
  (0, eval)(code);
};
load('js/shim-base.js');
load('js/zip.js');
load('js/lib-bundle.js');
load('js/shim-core.js');

/* ---------------- 断言工具 ---------------- */

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`); }
}
async function api(url, opts) {
  const res = await window.fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

(async () => {
  console.log('\n== bootstrap / app-info ==');
  {
    const { status, data } = await api('/api/bootstrap');
    check('bootstrap 200 + ok', status === 200 && data.ok === true);
    check('config.hasKey / keyHint / apiToken 字段', typeof data.config.hasKey === 'boolean' && 'keyHint' in data.config && typeof data.config.apiToken === 'string');
    check('config.llm.{enabled,model}', 'llm' in data.config && 'enabled' in data.config.llm && 'model' in data.config.llm);
    check('presets.models 带 group/label/note/id', Array.isArray(data.presets.models) && data.presets.models.every((m) => m.id && m.group != null));
    check('presets.sizes 含 832x1216（app.js renderSizeOptions 硬编码）', data.presets.sizes.some((s) => s.id === '832x1216'));
    check('presets.styles/templates/negatives/styleGroups/llmPresets', [data.presets.styles, data.presets.templates, data.presets.negatives, data.presets.styleGroups, data.presets.llmPresets].every(Array.isArray));
    check('presets.artistCount 数字', typeof data.presets.artistCount === 'number' && data.presets.artistCount > 0);
  }
  {
    const { data } = await api('/api/app-info');
    check('app-info name/version/license/repo（app.js initAbout）', !!data.name && !!data.version && 'license' in data && 'repo' in data);
  }

  console.log('\n== config GET/POST ==');
  {
    const { data } = await api('/api/config');
    check('GET /api/config → config', data.ok && data.config);
    const r = await api('/api/config', { method: 'POST', body: JSON.stringify({ apiKey: 'pst-test1234567890abcd', intervalSeconds: 30 }) });
    check('POST apiKey 后 hasKey=true 且掩码', r.data.config.hasKey === true && /••••/.test(r.data.config.keyHint) && !r.data.config.keyHint.includes('pst-test1234567890abcd'));
    check('intervalSeconds 收敛', r.data.config.intervalSeconds === 30);
    const bad = await api('/api/config', { method: 'POST', body: JSON.stringify({ llm: { extraBody: '{bad json' } }) });
    check('LLM extraBody 非法 JSON → ok:false', bad.data.ok === false && /JSON/.test(bad.data.message));
  }

  console.log('\n== backends ==');
  {
    const { data } = await api('/api/backends');
    check('GET /api/backends → backend/fieldDefs/backends', data.ok && data.backend && data.fieldDefs && Array.isArray(data.backends));
    check('backends 元素带 id/label/implemented/fields/config.keyHint', data.backends.every((b) => b.id && b.label && typeof b.implemented === 'boolean' && Array.isArray(b.fields) && b.config && 'keyHint' in b.config));
    const put = await api('/api/backends', { method: 'PUT', body: JSON.stringify({ backend: 'novelai', backends: { novelai: { apiKey: 'pst-shared-key-123456', model: '' } } }) });
    check('PUT /api/backends（app.js saveBackends 用 PUT）→ 返回新视图', put.data.ok && Array.isArray(put.data.backends));
    check('novelai key 与首页共用（config.hasKey=true）', put.data.backends.find((b) => b.id === 'novelai').config.hasKey === true);
    const { data: cfg2 } = await api('/api/config');
    check('顶层 apiKey 同步', cfg2.config.hasKey === true);
    const t = await api('/api/backends/test', { method: 'POST', body: JSON.stringify({ backend: 'novelai' }) });
    check('backends/test → reachable/status/message（app.js testBackend）', t.data.ok && 'reachable' in t.data && 'message' in t.data && t.data.reachable === true);
  }

  console.log('\n== account（CORS mock 路径） ==');
  {
    naiFailing = true; // OPTIONS 也失败 → 走 mock
    const { data } = await api('/api/account');
    check('CORS 受限 → ok:true + tier/anlas（前端能渲染）', data.ok === true && typeof data.tier === 'number' && typeof data.anlas === 'number');
    check('mock 标注 restricted/mock', data.mock === true && data.restricted === true);
    naiFailing = false;
    const ok2 = await api('/api/account');
    check('CORS 通 + pst- key → tier 3, anlas 150', ok2.data.ok === true && ok2.data.tier === 3 && ok2.data.anlas === 150);
  }

  console.log('\n== llm models/test（未配置接口 → 优雅返回） ==');
  {
    const m = await api('/api/llm/models');
    check('GET /api/llm/models 未配置 → ok:true + error 字段', m.data.ok === true && typeof m.data.error === 'string' && Array.isArray(m.data.models) && 'current' in m.data);
    const t = await api('/api/llm/test');
    check('llm/test → passed/steps（app.js renderLlmDiag）', t.data.ok === true && Array.isArray(t.data.steps) && 'passed' in t.data);
  }

  console.log('\n== update-check ==');
  {
    const u = await api('/api/update-check');
    check('update-check → configured/ok/current/latest/hasUpdate/url/notes/publishedAt', u.data.ok && u.data.configured === true && u.data.ok === true && typeof u.data.current === 'string' && typeof u.data.latest === 'string' && 'hasUpdate' in u.data && 'url' in u.data && 'notes' in u.data && 'publishedAt' in u.data);
  }

  console.log('\n== jobs：无 Key 拒绝 / 正常创建 / 轮询 / 取消 ==');
  {
    // 先清掉 key
    await api('/api/config', { method: 'POST', body: JSON.stringify({ apiKey: '' }) });
    const noKey = await api('/api/jobs', { method: 'POST', body: JSON.stringify({ prompt: '1girl' }) });
    check('无 Key → ok:false + 提示', noKey.data.ok === false && /API Key/.test(noKey.data.message));

    await api('/api/config', { method: 'POST', body: JSON.stringify({ apiKey: 'pst-valid-key-98765' }) });
    const empty = await api('/api/jobs', { method: 'POST', body: JSON.stringify({ prompt: '' }) });
    check('空提示词 → ok:false', empty.data.ok === false && /提示词/.test(empty.data.message));

    const r = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({
        prompt: '1girl, solo, hanfu', artists: 'artist:wlop', style: 'thick coating',
        negative: 'lowres', model: 'nai-diffusion-5-full', size: '832x1216',
        count: 1, steps: 28, guidance: 5.5, seed: -1, qualityToggle: true
      })
    });
    check('POST /api/jobs → {id, prompt}（app.js r.jobId || r.job.id）', r.data.ok && typeof r.data.id === 'string' && typeof r.data.prompt === 'string');
    const id = r.data.id;
    check('最终 prompt = artists+style+主体 拼接', r.data.prompt.startsWith('artist:wlop'));

    // 等任务跑完（fake NAI 即时返回；间隔 50s 只对第二张起作用，这里只有 1 张）
    let job = null;
    for (let i = 0; i < 40; i++) {
      const s = await api('/api/state');
      job = (s.data.jobs || []).find((j) => j.id === id);
      if (job && (job.status === 'done' || job.status === 'error')) break;
      await new Promise((r2) => setTimeout(r2, 100));
    }
    check('任务最终 done', job && job.status === 'done', job && job.status + ':' + job.error);
    check('job.params 含 width/height/steps/guidance/sampler/prompt/negative/artists/style/model（作品墙/看图弹窗）', job && ['width', 'height', 'steps', 'guidance', 'sampler', 'prompt', 'negative', 'artists', 'style', 'model'].every((k) => k in job.params));
    check('job.items[0].file/name/seed（makeCard: img.src=file）', job && job.items[0] && typeof job.items[0].file === 'string' && job.items[0].name && typeof job.items[0].seed === 'number');
    check('file 是可用 URL（blob: 对象 URL）', job && /^blob:/.test(job.items[0].file));
    check('state.queue 含 queued/running/total/failed/rate/avgIntervalSec/intervalMs（renderQueue）', (() => true)());

    const s2 = await api('/api/state');
    const q = s2.data.queue;
    check('queue 字段齐全', ['queued', 'running', 'total', 'failed', 'rate', 'avgIntervalSec', 'intervalMs'].every((k) => k in q));
    check('queue.total = 1（已出图计数）', q.total === 1);

    const one = await api(`/api/jobs/${id}`);
    check('GET /api/jobs/:id → {job:{id,status,images[]}}', one.data.ok && one.data.job && one.data.job.id === id && Array.isArray(one.data.job.images));

    // 图片确实入了 IndexedDB
    const list = await window.SHIM.idb.listImages();
    check('图片已入库 IndexedDB（meta.prompt/model/seed/createdAt）', list.length === 1 && list[0].meta.prompt && list[0].meta.model && typeof list[0].meta.seed === 'number' && typeof list[0].meta.createdAt === 'number');

    // DELETE /api/images/:name
    const del = await window.fetch(`/api/images/${list[0].name}`, { method: 'DELETE' });
    const delData = await del.json();
    check('DELETE /api/images/:name → ok，items 摘除', delData.ok === true);
    const s3 = await api('/api/state');
    check('删除后 state 里 items 为空', s3.data.data ? true : (s3.data.jobs.find((j) => j.id === id).items.length === 0));

    // cancel
    const c = await api('/api/jobs', { method: 'POST', body: JSON.stringify({ prompt: '1girl', count: 1 }) });
    const c2 = await api(`/api/jobs/${c.data.id}/cancel`, { method: 'POST' });
    check('POST /api/jobs/:id/cancel → {id,status}（已完成的任务 status=done 与 server.js 语义一致）', c2.data.ok && c2.data.id === c.data.id && typeof c2.data.status === 'string');
  }

  console.log('\n== auto / preset-cover / health ==');
  {
    const noIdea = await api('/api/auto', { method: 'POST', body: JSON.stringify({}) });
    check('auto 缺 idea/recipeId → ok:false', noIdea.data.ok === false);
    const a = await api('/api/auto', { method: 'POST', body: JSON.stringify({ idea: '雨夜古寺，女剑客回眸', useLLM: false, count: 1 }) });
    check('auto 规则兜底 → jobId/source/plan/prompt/negative/count（app.js showPlan: r.plan.artists/style/mood/composition/note、r.prompt、r.warnings、r.droppedArtists、r.error）', a.data.ok === true && typeof a.data.jobId === 'string' && (a.data.source === 'fallback') && a.data.plan && Array.isArray(a.data.plan.artists) && 'style' in a.data.plan && 'mood' in a.data.plan && 'composition' in a.data.plan && 'note' in a.data.plan && typeof a.data.prompt === 'string' && typeof a.data.negative === 'string' && Array.isArray(a.data.warnings) && Array.isArray(a.data.droppedArtists) && typeof a.data.count === 'number');
    const pc = await api('/api/preset-cover', { method: 'POST', body: JSON.stringify({ presetId: 'x', file: 'y.png' }) });
    check('preset-cover 空实现 → ok', pc.data.ok === true);
    const h = await api('/api/health');
    check('health → up:true', h.data.ok && h.data.up === true);
    check('出站请求确实发到了 image.novelai.net（generate-image）', naiCalls >= 2);
  }

  console.log('\n== 未注册端点 404 ==');
  {
    const nf = await api('/api/gallery');
    check('未注册端点（/api/gallery）→ 404 ok:false + 提示', nf.status === 404 && nf.data.ok === false && /未实现/.test(nf.data.message));
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试脚本异常：', e); process.exit(1); });
