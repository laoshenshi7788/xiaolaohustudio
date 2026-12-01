/**
 * 桌面版 / 网页版工作流一致性测试
 *
 * P0-1 的目标是「同一个工作流页面，exe 和网页出来的提示词结构一致」。
 * 这个脚本把两边的 assemble 步骤用同一份输入跑一遍，直接比对输出字符串。
 *
 *   node test-workflow-parity.js
 */
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const { ROOT: SRC, WEBAPP, requireVocab } = require('./helpers/vocab');

// 配方本身不依赖词库，但 assemble 的 token 补齐要用词库；缺了直接 SKIP
const VOCAB = requireVocab(['adult.json', 'danbooru.json'], 'workflow-parity（桌面版/网页版一致性）');

const IDEA = '古风武侠少女，黑长直，红衣，竹林，电影感';
const TAGS = ['1girl', 'long_hair', 'black_hair', 'red_hanfu', 'looking_back', 'bamboo_forest', 'rain', 'night'];
const CAM = { camera: 'upper body', lighting: 'moody lighting', composition: 'rule of thirds' };
const NEG = ['lowres', 'bad hands', 'watermark'];

let pass = 0;
let fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };

/* ---------------- 桌面版：直接调注册函数 ---------------- */
async function runDesktop(model, adult) {
  const handlers = {};
  const app = {
    post: (p, h) => { handlers[p] = h; },
    get: (p, h) => { handlers[p] = h; }
  };
  const { RECIPES } = require(path.join(SRC, 'recipes.js'));
  require(path.join(SRC, 'workflow.js'))(app, {
    cfg: { llm: { baseUrl: 'http://127.0.0.1:1/v1', model: 'offline-test' } },
    RECIPES,
    DATA_DIR: path.join(SRC, 'data'),
    ok: (res, data) => res.json({ ok: true, ...data }),
    bad: (res, code, msg) => ({ ok: false, code, message: msg })
  });
  const res = { json: (v) => v };
  return handlers['/api/workflow/step']({
    body: {
      step: 'assemble', idea: IDEA, mode: 'expand', tags: TAGS, recipeId: 'anime-min',
      camera: CAM.camera, lighting: CAM.lighting, composition: CAM.composition,
      negative: NEG, model, tokenMin: 220, tokenMax: 280,
      adult: adult || 'auto'
    }
  }, res);
}

/* ---------------- 网页版：vm 里跑 shim ---------------- */
function runWeb(model, adult) {
  const handlers = {};
  const ctx = {
    console, setTimeout, clearTimeout, AbortController, URLSearchParams,
    fetch: async () => { throw new Error('offline'); }
  };
  // 浏览器里 window === globalThis，core 的 UMD 才能挂到 window 上；vm 里也照这个来
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  ctx.window.SHIM = {
    ok: (data) => ({ ok: true, ...data }),
    bad: (status, data) => ({ ok: false, status, ...data }),
    store: { get: (k, def) => (k === 'config' ? { llm: { baseUrl: 'http://127.0.0.1:1/v1', model: 'offline-test' } } : def) },
    register: (method, p, handler) => { handlers[p] = handler; },
    realFetch: async (url) => {
      if (String(url).includes('tagmeta.json')) {
        const text = fs.readFileSync(path.join(SRC, 'data/vocab/tagmeta.json'), 'utf8');
        return { ok: true, json: async () => JSON.parse(text) };
      }
      if (String(url).includes('adult.json')) {
        const text = fs.readFileSync(VOCAB['adult.json'], 'utf8');
        return { ok: true, json: async () => JSON.parse(text) };
      }
      if (String(url).includes('danbooru.json')) {
        const text = fs.readFileSync(VOCAB['danbooru.json'], 'utf8');
        return { ok: true, json: async () => JSON.parse(text) };
      }
      throw new Error('offline');
    }
  };
  vm.runInContext('var module={exports:{}};' + fs.readFileSync(path.join(WEBAPP, 'js/lib-bundle.js'), 'utf8'), ctx);
  // lib-bundle 需要 module，但 workflow-core.js 在浏览器里走的是 window 分支，
  // 这里把 module 撤掉，模拟真实浏览器环境
  vm.runInContext('module = undefined;', ctx);
  vm.runInContext(fs.readFileSync(path.join(WEBAPP, 'js/workflow-core.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(WEBAPP, 'js/shim-workflow.js'), 'utf8'), ctx);
  return handlers['/api/workflow/step']({
    body: JSON.stringify({
      step: 'assemble', idea: IDEA, mode: 'expand', tags: TAGS, recipeId: 'anime-min',
      camera: CAM.camera, lighting: CAM.lighting, composition: CAM.composition,
      negative: NEG, model, tokenMin: 220, tokenMax: 280,
      adult: adult || 'auto'
    })
  });
}

const CASES = [
  { model: 'nai-diffusion-4-5-full', adult: 'off' },
  { model: 'nai-diffusion-4-5-full', adult: 'on' },
  { model: 'nai-diffusion-5-full', adult: 'off' },
  { model: 'nai-diffusion-5-full', adult: 'on' }
];

(async () => {
  const adultNames = new Set(JSON.parse(fs.readFileSync(VOCAB['adult.json'], 'utf8')).allowed);

  for (const c of CASES) {
    const d = await runDesktop(c.model, c.adult);
    const w = await runWeb(c.model, c.adult);

    ok(d && d.prompt, `桌面版 ${c.model}/${c.adult} 没返回 prompt`);
    ok(w && w.prompt, `网页版 ${c.model}/${c.adult} 没返回 prompt`);
    if (!d.prompt || !w.prompt) continue;

    const tag = `[${c.model}/${c.adult}]`;
    ok(d.prompt === w.prompt, `${tag} 两边 prompt 不一致`);
    if (d.prompt !== w.prompt) {
      console.log('  桌面:', d.prompt.slice(0, 400));
      console.log('  网页:', w.prompt.slice(0, 400));
    }
    ok(d.negative === w.negative, `${tag} 负面词不一致`);
    ok(d.tokens === w.tokens, `${tag} token 估算不一致：${d.tokens} vs ${w.tokens}`);
    ok(d.tagCount === w.tagCount, `${tag} tag 数不一致：${d.tagCount} vs ${w.tagCount}`);
    ok(d.weightedBlocks === w.weightedBlocks, `${tag} 权重块数不一致：${d.weightedBlocks} vs ${w.weightedBlocks}`);
    ok(d.adult === w.adult, `${tag} 成人词开关判定不一致：${d.adult} vs ${w.adult}`);

    ok(d.tokens >= 220 && d.tokens <= 280, `${tag} token ${d.tokens} 不在 220-280`);
    ok(d.weightedBlocks >= 12, `${tag} 权重块只有 ${d.weightedBlocks} 个（样本 21/22 张是 15 个）`);
    ok(/artist collaboration/i.test(d.prompt), `${tag} 缺反风格权重块`);
    if (c.model === 'nai-diffusion-5-full') {
      ok(!/::/.test(d.prompt), `${tag} V5 里出现了 V4.5 双冒号语法`);
    } else {
      ok(/::/.test(d.prompt), `${tag} V4.5 里没有双冒号权重语法`);
    }
    ok(!/undefined|NaN/.test(d.prompt), `${tag} prompt 里出现 undefined/NaN`);

    // 关掉成人词时，prompt 里不能出现任何成人名单里的 tag
    if (c.adult === 'off') {
      const hit = [...adultNames].filter((n) => d.prompt.toLowerCase().includes(n.replace(/_/g, ' ')) || d.prompt.toLowerCase().includes(n));
      ok(hit.length === 0, `${tag} 关闭成人词却出现了成人 tag：${hit.slice(0, 3).join(',')}`);
    }
    if (c.adult === 'on') {
      ok(d.adult === true, `${tag} 强制开启成人词但响应里 adult=false`);
    }

    console.log(`${tag} tokens=${d.tokens} tagCount=${d.tagCount} 权重块=${d.weightedBlocks} adult=${d.adult}`);
  }

  console.log(`\n一致性测试: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
