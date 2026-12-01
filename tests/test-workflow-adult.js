/**
 * 成人词维度测试
 *
 *   node test-workflow-adult.js
 *
 * 覆盖：名单数据、分类树、检索/候选放行、auto 判定、权重块脚手架过滤。
 * 只打印数量，不打印具体词条。
 */
const fs = require('fs');
const path = require('path');

const { ROOT: SRC, requireVocab } = require('./helpers/vocab');

// 词库被 .gitignore 排除，CI 里没有：缺了直接 SKIP
const VOCAB = requireVocab(['adult.json', 'tree.json', 'danbooru.json'], 'workflow-adult（成人词维度）');

const CORE = require(path.join(SRC, 'workflow-core.js'));

const adult = JSON.parse(fs.readFileSync(VOCAB['adult.json'], 'utf8'));
const tree = JSON.parse(fs.readFileSync(VOCAB['tree.json'], 'utf8'));

let pass = 0;
let fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } };

/* ---------- 1. 数据 ---------- */
ok(adult.count > 1000, `allowed 只有 ${adult.count} 条`);
ok(adult.blockedCount > 0, 'blocked 名单为空（未成年词条没排掉）');
ok(Array.isArray(adult.allowed) && adult.allowed.length === adult.count, 'allowed 数组与 count 不一致');

// 唯一保留的排除规则：未成年相关（题材类过滤已按用户要求删掉）
const BLOCK_RE = /loli|shota|child|children|little_girl|little_boy|young_girl|young_boy|underage|minor|toddler|infant|baby_/i;
const leak = adult.allowed.filter((n) => BLOCK_RE.test(n));
ok(leak.length === 0, `allowed 里混进了应当排除的词条：${leak.slice(0, 3).join(',')}`);
ok(adult.allowed.every((n) => typeof n === 'string' && n.length > 1), 'allowed 里有非法名字');

/* ---------- 2. 分类树 ---------- */
const adultCat = tree.find((g) => g.name === '成人');
ok(!!adultCat, 'tree.json 没有「成人」大类');
ok(adultCat && adultCat.subs && adultCat.subs.length > 0, '「成人」大类没有子类');
const treeCount = adultCat ? adultCat.subs.reduce((n, s) => n + s.tags.length, 0) : 0;
ok(treeCount === adult.count, `分类树条数 ${treeCount} ≠ 名单 ${adult.count}`);
ok(tree.length >= 11, `大类总数 ${tree.length}，成人大类没加上`);

/* ---------- 3. 词库打标 + 检索放行 ---------- */
const vocab = JSON.parse(fs.readFileSync(VOCAB['danbooru.json'], 'utf8'));
const marked = CORE.markAdultTags(vocab, adult.allowed);
ok(marked > 1000, `词库里只打上 ${marked} 条成人标记`);
ok(vocab.length === 49856, `词库条数变了：${vocab.length}`);

const idea = '古风武侠少女，黑长直，红衣，竹林，电影感';
const off = CORE.retrieveTags(idea, vocab, 200, { adult: false });
const on = CORE.retrieveTags(idea, vocab, 200, { adult: true });
ok(off.length > 0 && on.length > 0, '检索没有返回候选');
ok(off.every((v) => !v.adult), '关闭成人词时候选里仍有成人词');
ok(on.some((v) => v.adult), '开启成人词时候选中没有成人维度');
ok(on.length >= off.length, `开启后候选数变少：${on.length} < ${off.length}`);

const groupsOn = CORE.candidatesByDimension(on);
ok((groupsOn.adult || []).length > 0, '候选分组里没有成人组');
// 成人词只应出现在 adult 组，不该同时占其它维度
const adultOutside = on.filter((v) => v.adult && ['subject', 'hair', 'eyes', 'clothing', 'pose', 'background', 'detail']
  .some((k) => (groupsOn[k] || []).some((x) => x.n === v.n)));
ok(adultOutside.length === 0, '成人词同时被分进了普通维度组');

/* ---------- 4. auto 判定 ---------- */
ok(CORE.adultEnabled('off', idea, vocab) === false, 'off 模式没关掉');
ok(CORE.adultEnabled('on', idea, vocab) === true, 'on 模式没开');
ok(CORE.adultEnabled('auto', idea, vocab) === false, 'auto 把普通描述判成了成人向');
ok(CORE.detectAdult(idea, vocab) === false, 'detectAdult 对普通描述误判');

// 用名单里某个词的中文译名当描述，auto 应该能识别出来
const sample = vocab.find((v) => v.adult && v.t && v.t.length >= 2);
ok(!!sample, '词库里找不到带中文译名的成人词');
if (sample) {
  ok(CORE.detectAdult(`画面：${sample.t}`, vocab) === true, `auto 没认出描述里的成人词（${sample.t}）`);
  ok(CORE.adultEnabled('auto', `画面：${sample.t}`, vocab) === true, 'auto 模式没启用成人维度');
}

/* ---------- 5. 权重块脚手架过滤 ---------- */
const recipe = { id: 'x', name: 'x', prompt: '4::masterpiece, best quality ::, 2::official art ::' };
const scaffoldOff = CORE.buildScaffold(recipe.prompt, false, 280, { adult: false, isAdultTag: (t) => adult.allowed.includes(String(t).replace(/\s+/g, '_')) || adult.allowed.includes(String(t)) });
const scaffoldOn = CORE.buildScaffold(recipe.prompt, false, 280, { adult: true, isAdultTag: () => true });
ok(scaffoldOff.length < scaffoldOn.length, '关闭成人词后脚手架没收窄');
ok(!/netorare|uncensored|nsfw/i.test(scaffoldOff), '关闭成人词后脚手架里仍有成人块');

/* ---------- 6. 端到端：assemble 两种开关 ---------- */
const base = {
  tags: ['1girl', 'long_hair', 'red_hanfu', 'bamboo_forest'],
  recipe,
  model: 'nai-diffusion-4-5-full',
  tokenMin: 220,
  tokenMax: 280,
  mode: 'expand',
  idea,
  isAdultTag: (t) => adult.allowed.includes(String(t).replace(/\s+/g, '_')),
  retrieve: (q, limit, wantAdult) => CORE.retrieveTags(q, vocab, limit, { adult: !!wantAdult })
};
const aOff = CORE.assemble({ ...base, adult: false });
const aOn = CORE.assemble({ ...base, adult: true });
ok(aOff.tokens >= 220 && aOff.tokens <= 280, `adult=off token ${aOff.tokens} 不在区间`);
ok(aOn.tokens >= 220 && aOn.tokens <= 280, `adult=on token ${aOn.tokens} 不在区间`);

const adultSet = new Set(adult.allowed);
const promptTags = (p) => String(p).replace(/-?\d+(?:\.\d+)?::/g, ',').replace(/::/g, ',')
  .replace(/(^|[,\s])-?\d+(?:\.\d+)?\s*:/g, '$1')
  .split(',').map((x) => x.trim().toLowerCase().replace(/\s+/g, '_')).filter(Boolean);
const leaked = promptTags(aOff.prompt).filter((t) => adultSet.has(t));
ok(leaked.length === 0, `adult=off 的提示词里混进成人词：${leaked.slice(0, 3).join(',')}`);

/* ---------- 7. NSFW 模式：只从成人维度取词 ---------- */
const nsfw = CORE.assemble({
  tags: [],
  recipe,
  model: 'nai-diffusion-4-5-full',
  tokenMin: 220,
  tokenMax: 280,
  mode: 'nsfw',
  idea: '成人向画面',
  isAdultTag: (t) => adultSet.has(String(t).replace(/\s+/g, '_')),
  retrieve: (q, limit, wantAdult, onlyAdult) => CORE.retrieveTags(q, vocab, limit, { adult: !!wantAdult, adultOnly: !!onlyAdult })
});
ok(nsfw.tokens >= 220 && nsfw.tokens <= 280, `NSFW 模式 token ${nsfw.tokens} 不在区间`);
ok(nsfw.weightedBlocks >= 8, `NSFW 模式权重块只有 ${nsfw.weightedBlocks}`); // 这条用合成配方，块数本来就比真实配方少
const nsfwTail = String(nsfw.prompt).split(/::,? /).pop();
const nsfwPlain = nsfwTail.split(',').map((x) => x.trim().toLowerCase().replace(/\s+/g, '_')).filter(Boolean);
const nsfwNonAdult = nsfwPlain.filter((t) => !adultSet.has(t));
ok(nsfwPlain.length > 20, `NSFW 模式普通 tag 只有 ${nsfwPlain.length} 个`);
ok(nsfwNonAdult.length === 0, `NSFW 模式混进非成人词：${nsfwNonAdult.slice(0, 3).join(',')}`);
console.log(`成人词维度测试: ${pass} PASS / ${fail} FAIL（允许 ${adult.count} 条 / 排除 ${adult.blockedCount} 条）`);
process.exit(fail ? 1 : 0);
