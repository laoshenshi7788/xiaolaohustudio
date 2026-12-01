/**
 * 别名 / 蕴含 / NSFW 分级 tag 测试
 *
 *   node tests/test-tagmeta.js
 *
 * 数据表由 scripts/fetch-danbooru-meta.js 生成；文件不存在时用内置夹具跑断言（CI 友好）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CORE = require(path.join(ROOT, 'workflow-core.js'));

let pass = 0;
let fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };

/* ---------- 1. 别名归一 ---------- */
const ALIASES = { longhair: 'long_hair', blushing: 'blush', 'red eyes': 'red_eyes', long_hair: 'very_long_hair' };
const normalized = CORE.applyAliases(['longhair', 'blushing', 'red_eyes', 'long_hair', 'solo'], ALIASES);
ok(normalized.includes('long_hair'), '别名 longhair 没映射成 long_hair');
ok(normalized.includes('blush'), '别名 blushing 没映射成 blush');
ok(!normalized.includes('longhair'), '别名没被替换掉');
ok(normalized.includes('very_long_hair'), '链式别名没跟到最终正式名');
ok(normalized.filter((t) => t === 'long_hair').length === 1, '映射后出现重复 tag');
ok(normalized.includes('solo'), '未命中的 tag 被丢掉了');

/* ---------- 2. 蕴含补齐 ---------- */
const IMPL = { kimono: ['japanese_clothes', 'wide_sleeves'], wet_hair: ['wet'] };
const expanded = CORE.expandImplications(['1girl', 'kimono'], IMPL, { max: 5 });
ok(expanded.includes('japanese_clothes'), '蕴含 japanese_clothes 没补上');
ok(expanded.includes('wide_sleeves'), '蕴含 wide_sleeves 没补上');
ok(new Set(expanded).size === expanded.length, '蕴含补齐出现重复');

const capped = CORE.expandImplications(['1girl', 'kimono', 'wet_hair'], IMPL, { max: 1 });
ok(capped.length === 4, `max=1 时只应多补 1 个，实际 ${capped.length - 3} 个`);

const adultImpl = { kimono: ['nsfw_tagged'] };
const blocked = CORE.expandImplications(['kimono'], adultImpl, {
  max: 3,
  adult: false,
  isAdultTag: (t) => t === 'nsfw_tagged'
});
ok(!blocked.includes('nsfw_tagged'), '关掉成人词时蕴含把成人词补进来了');
const allowed = CORE.expandImplications(['kimono'], adultImpl, {
  max: 3,
  adult: true,
  isAdultTag: (t) => t === 'nsfw_tagged'
});
ok(allowed.includes('nsfw_tagged'), '开成人词时蕴含没补成人词');

/* ---------- 3. assemble 接入 + NSFW 分级 tag ---------- */
const recipe = { id: 'x', name: 'x', prompt: '4::masterpiece, best quality ::, 1.5::artist:nobusawa_osamu ::' };
const base = {
  tags: ['longhair', 'red_eyes'],
  recipe,
  model: 'nai-diffusion-4-5-full',
  tokenMin: 220,
  tokenMax: 280,
  idea: '测试画面',
  aliases: ALIASES,
  implications: {},
  isAdultTag: () => false,
  retrieve: () => []
};
const normal = CORE.assemble({ ...base, mode: 'strict', adult: false });
ok(/long_hair/.test(normal.prompt), 'assemble 没用别名归一');
ok(!/longhair/.test(normal.prompt), 'assemble 里还留着别名写法');
ok(!/\bnsfw\b/.test(normal.prompt.split(', ').map((s) => s.trim()).join(',')) || normal.adult === false, '非 NSFW 模式不该出现 nsfw 分级');

const nsfw = CORE.assemble({ ...base, mode: 'nsfw', adult: true });
ok(/\bnsfw\b/.test(nsfw.prompt), 'NSFW 模式没补 nsfw 分级 tag');
ok(nsfw.weightedBlocks >= 8, `NSFW 模式权重块 ${nsfw.weightedBlocks}`);

/* ---------- 4. 真实数据文件（有就校验规模，没有就跳过） ---------- */
const metaPath = path.join(ROOT, 'data', 'vocab', 'tagmeta.json');
if (fs.existsSync(metaPath)) {
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const aliasCount = Object.keys(meta.aliases || {}).length;
  const implCount = Object.keys(meta.implications || {}).length;
  ok(aliasCount > 100, `tagmeta 别名只有 ${aliasCount} 条，抓取可能没完成`);
  ok(implCount > 100, `tagmeta 蕴含只有 ${implCount} 条`);
  console.log(`tagmeta.json：别名 ${aliasCount} / 蕴含 ${implCount}`);
} else {
  console.log('SKIP 没有 data/vocab/tagmeta.json（先跑 scripts/fetch-danbooru-meta.js）');
}

console.log(`别名/蕴含测试: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
