/**
 * 生成成人词数据：data/vocab/adult.json + 给分类树补「成人」大类
 *
 *   node scripts/build-adult-vocab.js
 *
 * 输入：
 *   data/vocab/adult-scan.json  全量扫描得到的候选（{n,t,h}，来自 danbooru 词库）
 *   data/vocab/danbooru.json    词库本体（校验 n 存在、补齐 t/h）
 *   data/vocab/tree.json        现有 10 个大类
 * 输出：
 *   data/vocab/adult.json       { allowed: [...], blocked: [...] }（工作流按名字匹配）
 *   data/vocab/tree.json        末尾追加「成人」大类，子类「成人向」
 *
 * 排除规则（写死在 BLOCK_RE）：未成年相关、非自愿/强迫/近亲、猎奇暴力。
 * 这些词条不进 adult 维度，也不进「成人」分类树。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VOCAB_DIR = path.join(ROOT, 'data', 'vocab');

const SCAN = path.join(VOCAB_DIR, 'adult-scan.json');
const VOCAB = path.join(VOCAB_DIR, 'danbooru.json');
const TREE = path.join(VOCAB_DIR, 'tree.json');
const OUT = path.join(VOCAB_DIR, 'adult.json');

/** 未成年 / 非自愿强迫 / 近亲 / 猎奇：一律不进成人维度 */
const BLOCK_RE = new RegExp(
  [
    'loli', 'shota', 'lolicon', 'shotacon',
    'child', 'children', 'little_girl', 'little_boy', 'young_girl', 'young_boy',
    'underage', 'minor', 'toddler', 'infant', 'baby_',
    'schoolgirl_', 'schoolboy_',
    'rape', 'forced', 'nonconsent', 'non-consent', 'drugged', 'drunk_',
    'incest', 'brother_and_sister', 'father_and_child', 'mother_and_son',
    'oyakodon', 'kyoudaidon', 'sibling',
    'guro', 'amputation', 'necrophil', 'bestiality', 'snuff'
  ].join('|'),
  'i'
);

function main() {
  const scan = JSON.parse(fs.readFileSync(SCAN, 'utf8'));
  const vocab = JSON.parse(fs.readFileSync(VOCAB, 'utf8'));
  const tree = JSON.parse(fs.readFileSync(TREE, 'utf8'));

  const byName = new Map();
  for (const v of vocab) byName.set(v.n, v);

  const allowed = [];
  const blocked = [];
  const seen = new Set();
  for (const item of scan) {
    const n = String(item.n || '').trim();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    const hit = byName.get(n);
    if (!hit) continue; // 词库里已经没有这个名字，跳过
    if (BLOCK_RE.test(n)) {
      blocked.push(n);
      continue;
    }
    allowed.push({ n, t: hit.t || item.t || '', h: hit.h || item.h || 0 });
  }
  allowed.sort((a, b) => b.h - a.h);

  const out = {
    generated: new Date().toISOString(),
    source: 'danbooru 全量词库扫描 + 人工排除规则',
    note: 'allowed 为可进入工作流成人维度的 tag 名；blocked 为排除项（未成年/强迫/近亲/猎奇）',
    count: allowed.length,
    blockedCount: blocked.length,
    allowed: allowed.map((x) => x.n),
    blocked
  };
  fs.writeFileSync(OUT, JSON.stringify(out));

  // 分类树：删掉旧的「成人」大类再追加，保证可重复执行
  const rest = tree.filter((g) => g && g.name !== '成人');
  rest.push({
    name: '成人',
    subs: [{ name: '成人向', tags: allowed.map((x) => ({ n: x.n, t: x.t })) }]
  });
  fs.writeFileSync(TREE, JSON.stringify(rest));

  console.log(`adult.json  → allowed ${allowed.length} / blocked ${blocked.length}`);
  console.log(`tree.json   → ${rest.length} 个大类（成人向 ${allowed.length} 条）`);
}

main();
