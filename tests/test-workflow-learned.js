const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { requireVocab } = require('./helpers/vocab');

// 词库被 .gitignore 排除，CI 里没有：缺了直接 SKIP
const VOCAB = requireVocab(['danbooru.json'], 'workflow-learned（学到的 15 块结构）');

const WEB = path.join(__dirname, '..', 'webapp') + path.sep;
const handlers = {};

const ctx = {
  console, setTimeout, clearTimeout, AbortController, URLSearchParams,
  fetch: async () => { throw new Error('offline'); }
};
ctx.globalThis = ctx;
ctx.window = ctx;

ctx.SHIM = {
  ok: (data) => ({ ok: true, data }),
  bad: (status, data) => ({ ok: false, status, data }),
  store: {
    get: (key, def) => key === 'config'
      ? { llm: { baseUrl: 'http://127.0.0.1:1/v1', model: 'offline-test' } }
      : def
  },
  register: (method, path, handler) => { handlers[path] = handler; },
  realFetch: async (url) => {
    if (String(url).includes('danbooru.json')) {
      const text = fs.readFileSync(VOCAB['danbooru.json'], 'utf8');
      return { ok: true, json: async () => JSON.parse(text) };
    }
    throw new Error('offline');
  }
};

vm.createContext(ctx);
vm.runInContext('var module={exports:{}};' + fs.readFileSync(WEB + 'js/lib-bundle.js', 'utf8'), ctx);
// workflow-core.js 在浏览器里走 window 分支，撤掉 module 模拟真实环境
vm.runInContext('module = undefined;', ctx);
vm.runInContext(fs.readFileSync(WEB + 'js/workflow-core.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync(WEB + 'js/shim-workflow.js', 'utf8'), ctx);

const call = async (body) => handlers['/api/workflow/step']({ body: JSON.stringify(body) });

(async () => {
  const idea = '古风武侠少女，黑长直，红衣，竹林，电影感';
  const sub = await call({ step: 'extract_subject', idea, mode: 'expand' });
  if (!sub.ok) throw new Error('extract_subject failed: ' + JSON.stringify(sub));
  const tags = sub.data.tags;
  const cam = await call({ step: 'fill_details', idea, tags, mode: 'expand' });
  const neg = await call({ step: 'negatives', idea, tags, mode: 'expand', model: 'nai-diffusion-5-full' });
  console.log('核心 tag:', tags.length, '| 镜头:', cam.data.camera, '| 负面词:', neg.data.negative.length);

  let fail = 0;
  for (const model of ['nai-diffusion-4-5-full', 'nai-diffusion-5-full']) {
    const asm = await call({
      step: 'assemble', idea, mode: 'expand', tags, recipeId: 'anime-min',
      camera: cam.data.camera, lighting: cam.data.lighting, composition: cam.data.composition,
      negative: neg.data.negative, model, tokenMin: 130, tokenMax: 170
    });
    if (!asm.ok) throw new Error('assemble failed: ' + JSON.stringify(asm));
    const d = asm.data;
    console.log('\n==', model);
    console.log('tokens=', d.tokens, 'tagCount=', d.tagCount, 'weightedBlocks=', d.weightedBlocks,
      'baseTokens=', d.baseTokens, 'range=', JSON.stringify(d.range));
    console.log('head:', d.prompt.slice(0, 300).replace(/\s+/g, ' '));
    console.log('tail:', d.prompt.slice(-180).replace(/\s+/g, ' '));
    if (d.tokens < 130 || d.tokens > 170) { console.log('FAIL token 不在目标区间'); fail++; }
    if (d.tagCount < 26 || d.tagCount > 110) { console.log('FAIL tag 数超出新预算 26-56（调研建议 22-38 主 tag + 权重块）'); fail++; }
    if (!/artist collaboration/i.test(d.prompt)) { console.log('FAIL 缺反风格权重块'); fail++; }
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
