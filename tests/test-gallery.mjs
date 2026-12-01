/**
 * 自测：zip 写→读往返（CRC32/EOCD）+ shim-gallery 端点冒烟（Node 模拟浏览器环境）
 * 运行：node test-gallery.mjs
 */
import { createRequire } from 'node:module';
import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WEBAPP = fileURLToPath(new URL('../webapp/', import.meta.url)); // 带结尾分隔符
const _zipMod = require(WEBAPP + 'js/zip.js'); // IIFE 里 global=this=module.exports → { NaiZip }
const NaiZip = _zipMod.NaiZip || _zipMod;

/* ---------- 环境桩：模拟 window / SHIM / fetch ---------- */
const storage = new Map();
const mkStore = {
  get(key, def) {
    const raw = storage.get('xls_' + key);
    return raw === undefined ? def : JSON.parse(raw);
  },
  set(key, val) { storage.set('xls_' + key, JSON.stringify(val)); return true; },
  remove(key) { storage.delete('xls_' + key); },
  keys() { return [...storage.keys()].filter((k) => k.startsWith('xls_')).map((k) => k.slice(4)); },
};
const images = new Map(); // name → {blob, createdAt, meta}
const mkIdb = {
  async putImage(name, blob, meta) { images.set(name, { blob, createdAt: Date.now(), meta: meta || {} }); },
  async getImage(name) { return images.get(name); },
  async getMeta(name) { return (images.get(name) || {}).meta; },
  async listImages() {
    return [...images.keys()].map((k) => ({ name: k, meta: (images.get(k) || {}).meta || {} }));
  },
  async deleteImage(name) { images.delete(name); },
  async clearImages() { images.clear(); },
};

const routes = [];
const jobsCalls = [];
const fakeWindow = {
  SHIM: {
    register: (m, p, h) => routes.push({ method: m.toUpperCase(), parts: p.split('/').filter(Boolean), handler: h }),
    ok: (d, s) => new Response(JSON.stringify({ ok: true, ...(d || {}) }), { status: s || 200 }),
    bad: (s, m) => new Response(JSON.stringify({ ok: false, message: m }), { status: s }),
    json: (o, s) => new Response(JSON.stringify(o), { status: s || 200 }),
    store: mkStore,
    idb: mkIdb,
  },
  fetch: async (url, init) => {
    // 模拟 shim-core / shim-data 拦截 /api/jobs 与 /api/workflow/step
    jobsCalls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, jobId: 'job-1', prompt: 'p', recipe_id: 'r1', name: 'rec', tags: [], camera: 'c', lighting: 'l', composition: 'k', negative: 'n' }), { status: 200 });
  },
};
fakeWindow.window = fakeWindow;

const ctx = vm.createContext({
  ...fakeWindow,
  window: fakeWindow,
  NaiZip,
  Response, Blob, TextEncoder, TextDecoder, URL,
  console, setInterval: () => 0, Date, Math, JSON,
  fetch: fakeWindow.fetch,
});
vm.runInContext(fs.readFileSync(WEBAPP + 'js/shim-gallery.js', 'utf8'), ctx, { filename: 'shim-gallery.js' });

const zipStore = fakeWindow.SHIM.gallery.zipStore; // shim-gallery 提供的正确打包器

/* 模拟 shim-base 的 handleApi：路径去查询串 + 参数匹配 */
async function api(method, url, body) {
  const pathname = url.split('?')[0];
  const segs = pathname.split('/').filter(Boolean);
  for (const r of routes) {
    if (r.method !== method.toUpperCase()) continue;
    if (r.parts.length !== segs.length) continue;
    const params = {};
    let hit = true;
    for (let i = 0; i < segs.length; i++) {
      if (r.parts[i].startsWith(':')) params[r.parts[i].slice(1)] = decodeURIComponent(segs[i]);
      else if (r.parts[i] !== segs[i]) { hit = false; break; }
    }
    if (!hit) continue;
    const out = await r.handler({ method: method.toUpperCase(), body: body ? JSON.stringify(body) : null }, params, pathname);
    // 与 shim-base 的 handleApi 一致：非 Response 结果包一层 {ok:true, ...}
    if (out instanceof Response) return out;
    return fakeWindow.SHIM.ok(out);
  }
  throw new Error('未注册路由: ' + method + ' ' + pathname);
}
const j = async (r) => ({ status: r.status, body: await r.json() });

/* ---------- 1. zip 写→读往返（用 SHIM.gallery.zipStore） ---------- */
{
  const pngA = new Uint8Array(256);
  pngA.forEach((_, i) => { pngA[i] = (i * 7 + 3) & 0xff; });
  const pngB = new TextEncoder().encode('hello zip store mode'.repeat(10));
  const cfg = { stats: { total: 3 }, schedules: [] };

  const entries = [
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify({ app: 'xiaolaohu-web-backup', version: 1 })) },
    { name: 'config.json', data: new TextEncoder().encode(JSON.stringify(cfg)) },
    { name: 'metas.json', data: new TextEncoder().encode(JSON.stringify({ 'img-a.png': { prompt: 'a cat' } })) },
    { name: 'images/img-a.png', data: pngA },
    { name: 'images/img-a.png', data: pngB }, // 重名 → 自动 a-2? 这里同名文件名 images/img-a.png → img-a-2.png
  ];
  const blob = zipStore(entries);
  const buf = Buffer.from(await blob.arrayBuffer());

  // EOCD 结构检查：末尾 22 字节
  const eocdOff = buf.length - 22;
  assert.strictEqual(buf.readUInt32LE(eocdOff), 0x06054b50, 'EOCD 签名');
  assert.strictEqual(buf.readUInt16LE(eocdOff + 8), 5, '条目数');
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOff = buf.readUInt32LE(eocdOff + 16);
  assert.strictEqual(buf.readUInt32LE(cdOff), 0x02014b50, '中央目录签名（偏移正确）');
  assert.strictEqual(cdOff + cdSize, eocdOff, '中央目录紧贴 EOCD');
  assert.strictEqual(buf.readUInt32LE(0), 0x04034b50, '本地头签名');

  // NaiZip.unzipExtract（zip.js 的读路径）能完整解开
  const round = await NaiZip.unzipExtract(buf);
  assert.strictEqual(round.length, 5, '解出条目数（含重名改名）');
  // 重名条目：第 5 个 'images/img-a.png' 应被改名为 'images/img-a-2.png'
  assert.strictEqual(round[4].name, 'images/img-a-2.png', '重名改名');
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const hit = round[i];
    assert.strictEqual(hit.name === 'images/img-a-2.png' && i === 4 ? 'images/img-a.png' : hit.name, e.name);
    assert.ok(Buffer.from(hit.data).equals(Buffer.from(e.data)), '内容逐字节一致 #' + i);
    assert.strictEqual(NaiZip.crc32(hit.data), NaiZip.crc32(e.data), 'CRC32 一致 #' + i);
  }
  console.log('[1] SHIM.gallery.zipStore 写→读往返 OK（EOCD/中央目录/本地头/CRC/重名改名全部通过）');
}

/* ---------- 1b. zip.js 的 NaiZip.zipStore（已被队友修复，验证往返正常） ---------- */
{
  const blob = NaiZip.zipStore([
    { name: 'a.png', data: new Uint8Array([1, 2, 3, 4]) },
    { name: 'b.png', data: new Uint8Array([5, 6, 7, 8]) },
  ]);
  const buf = Buffer.from(await blob.arrayBuffer());
  const eocdOff = buf.length - 22;
  const cdOff = buf.readUInt32LE(eocdOff + 16);
  assert.strictEqual(buf.readUInt32LE(eocdOff), 0x06054b50, 'EOCD 签名');
  assert.strictEqual(buf.readUInt32LE(cdOff), 0x02014b50, 'EOCD cdOff 指向中央目录（缺陷已修复）');
  const round = await NaiZip.unzipExtract(buf);
  assert.strictEqual(round.length, 2);
  assert.ok(Buffer.from(round[0].data).equals(Buffer.from([1, 2, 3, 4])));
  console.log('[1b] NaiZip.zipStore（修复后）写→读往返 OK');
}

/* ---------- 2. shim-gallery 端点冒烟 ---------- */
{
  // 入库两张
  const png = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' });
  await mkIdb.putImage('img-a.png', png, { prompt: 'a cat', model: 'nai-4.5', seed: 42, width: 832, height: 1216, createdAt: 1000 });
  await mkIdb.putImage('img-b.png', png, { prompt: 'a dog', createdAt: 2000 });

  // GET /api/gallery（无参数兜底第 1 页）
  let r = await j(await api('GET', '/api/gallery'));
  assert.strictEqual(r.status, 200); assert.ok(r.body.ok); assert.strictEqual(r.body.total, 2);
  assert.strictEqual(r.body.items[0].file, 'img-b.png', '按 createdAt 倒序');
  assert.strictEqual(r.body.items[0].prompt, 'a dog');
  assert.strictEqual(r.body.hiddenCovers, 0);

  // POST /api/gallery 分页 + 排序
  r = await j(await api('POST', '/api/gallery', { page: 1, pageSize: 1, sort: 'old' }));
  assert.strictEqual(r.body.items[0].file, 'img-a.png');
  assert.strictEqual(r.body.items[0].size, png.size);
  assert.strictEqual(r.body.items[0].seed, 42);

  // GET /api/images/:name → blob Response（带查询串也应命中）
  let res = await api('GET', '/api/images/img-a.png?v=1');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('Content-Type'), 'image/png');
  assert.strictEqual((await res.blob()).size, png.size);

  // GET /api/images
  r = await j(await api('GET', '/api/images'));
  assert.strictEqual(r.body.total, 2);

  // POST /api/gallery/zip → zip 可解开
  res = await api('POST', '/api/gallery/zip', { files: ['img-a.png', 'img-b.png'] });
  assert.strictEqual(res.headers.get('Content-Type'), 'application/zip');
  const zbuf = Buffer.from(await (await res.blob()).arrayBuffer());
  const zEntries = await NaiZip.unzipExtract(zbuf);
  assert.strictEqual(zEntries.length, 2);
  assert.ok(zEntries.find((e) => e.name === 'img-a.png'));

  // POST /api/gallery/delete
  r = await j(await api('POST', '/api/gallery/delete', { files: ['img-a.png', 'nope.png'] }));
  assert.deepStrictEqual(r.body.deleted, ['img-a.png']);
  assert.deepStrictEqual(r.body.skipped, ['nope.png']);
  assert.strictEqual((await mkIdb.listImages()).length, 1);

  // stats（statsRecorder 是给 shim-core 用的写入口）
  {
    const rec = fakeWindow.SHIM.statsRecorder;
    rec.recordSuccess();
    rec.recordFail({ id: 'j9' }, 'boom', 'test');
    r = await j(await api('GET', '/api/stats'));
    assert.strictEqual(r.body.total, 2); assert.strictEqual(r.body.success, 1); assert.strictEqual(r.body.fail, 1);
    assert.strictEqual(r.body.fails[0].id, 'j9'); assert.strictEqual(r.body.fails[0].error, 'boom');
    r = await j(await api('POST', '/api/stats/clear', {}));
    assert.strictEqual(r.body.cleared, 1);
    r = await j(await api('GET', '/api/stats'));
    assert.strictEqual(r.body.fail, 1); assert.strictEqual(r.body.fails.length, 0);
  }

  // schedules
  r = await j(await api('POST', '/api/schedules', { idea: '一只赛博老虎', type: 'interval', intervalMinutes: 60 }));
  const taskId = r.body.task.id;
  assert.ok(taskId); assert.strictEqual(r.body.task.enabled, true);
  assert.ok(r.body.task.nextRun > 0);
  r = await j(await api('GET', '/api/schedules'));
  assert.strictEqual(r.body.items.length, 1);
  // 网页版定时任务必须如实声明「仅页面打开期间生效」（文案随版本变，这里只校验语义）
  assert.match(String(r.body.notice), /页面打开|本页打开/);
  assert.match(String(r.body.notice), /桌面版/);
  r = await j(await api('PATCH', '/api/schedules/' + taskId, { enabled: false }));
  assert.strictEqual(r.body.task.enabled, false);
  r = await j(await api('POST', '/api/schedules/' + taskId + '/run', {}));
  assert.ok(r.body.ok === true, '手动执行走 workflow→jobs 链路');
  assert.strictEqual(jobsCalls.filter((c) => String(c.url).includes('/api/jobs')).length, 1, '/api/jobs 被触发一次');
  assert.strictEqual(jobsCalls.filter((c) => String(c.url).includes('/api/workflow/step')).length, 5, '工作流五步');
  r = await j(await api('DELETE', '/api/schedules/' + taskId));
  assert.strictEqual(r.body.deleted, true);
  r = await j(await api('DELETE', '/api/schedules/nope'));
  assert.strictEqual(r.status, 404);

  // preset-cover / DELETE /api/images/:name 已移交 shim-core 注册（shim-core 先加载先命中），
  // 本分片不再挂载，故此处不测；GET /api/images/:name（blob 直出）仍归本分片，上方已测。

  console.log('[2] shim-gallery 端点冒烟 OK（gallery/images/zip/delete/stats/schedules）');
}

/* ---------- 3. io.js 导入映射逻辑（与 io.js 保持一致的纯函数级模拟） ---------- */
{
  const metaFromSidecar = (raw) => {
    if (!raw || typeof raw !== 'object') return {};
    const p = raw.parameters || {};
    const meta = {};
    if (typeof raw.input === 'string' && raw.input.trim()) meta.prompt = raw.input;
    if (raw.model) meta.model = raw.model;
    if (Number.isFinite(p.width)) meta.width = p.width;
    if (Number.isFinite(p.height)) meta.height = p.height;
    if (Number.isFinite(p.seed)) meta.seed = p.seed;
    meta.createdAt = Date.now();
    return meta;
  };
  const sidecar = { input: '1girl, tiger', model: 'nai-diffusion-4-5-full', parameters: { width: 832, height: 1216, seed: 12345 } };
  const meta = metaFromSidecar(sidecar);
  assert.strictEqual(meta.prompt, '1girl, tiger');
  assert.strictEqual(meta.width, 832);
  assert.strictEqual(meta.seed, 12345);

  // 桌面版 zip：根目录 png + 同名 json → 按 img-原名 入库
  const pngData = new Uint8Array([1, 2, 3, 4]);
  const desktopZip = zipStore([
    { name: 'image-2026-1.png', data: pngData },
    { name: 'image-2026-1.json', data: new TextEncoder().encode(JSON.stringify(sidecar)) },
    { name: 'cover-x.png', data: new Uint8Array([9, 9]) },
  ]);
  const entries = await NaiZip.unzipExtract(Buffer.from(await desktopZip.arrayBuffer()));
  const imgs = entries.filter((e) => /\.(png|webp|jpe?g|gif)$/i.test(e.name.split('/').pop()));
  assert.strictEqual(imgs.length, 2);
  const keys = imgs.map((e) => (/^img-/.test(e.name) ? e.name : 'img-' + e.name));
  assert.deepStrictEqual(keys, ['img-image-2026-1.png', 'img-cover-x.png']);
  const sc = entries.find((e) => e.name === 'image-2026-1.json');
  const mapped = metaFromSidecar(JSON.parse(new TextDecoder().decode(sc.data)));
  assert.strictEqual(mapped.prompt, '1girl, tiger');
  console.log('[3] 桌面版 zip 导入映射 OK（img-<原名> 入库 + 侧车 meta）');
}

console.log('ALL TESTS PASSED');
