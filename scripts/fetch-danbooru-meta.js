/**
 * 拉取 Danbooru 的别名 / 蕴含关系，裁成我们词库用得上的小表。
 *
 *   node scripts/fetch-danbooru-meta.js
 *
 * 数据源（社区成熟做法：sd-webui-tagcomplete / danbooru-tag-expander 都吃这份元数据）：
 *   https://danbooru.donmai.us/tag_aliases.json      别名：别名 → 正式 tag
 *   https://danbooru.donmai.us/tag_implications.json 蕴含：tag → 应一起出现的 tag
 * 只保留「正式名在本项目词库里」的条目，输出 data/vocab/tagmeta.json。
 *
 * 带断点续传：进度写 data/vocab/.tagmeta-progress.json，中断后重跑会接着拉。
 * 匿名访问按 1 请求/秒限速，别调快。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VOCAB_DIR = path.join(ROOT, 'data', 'vocab');
const VOCAB = path.join(VOCAB_DIR, 'danbooru.json');
const OUT = path.join(VOCAB_DIR, 'tagmeta.json');
const PROGRESS = path.join(VOCAB_DIR, '.tagmeta-progress.json');

const UA = 'xiaolaohu-studio/1.0 (+local prompt tool)';
const PER_PAGE = 1000;
const DELAY_MS = 1100;
const MAX_PAGES = 400;
const MAX_IMPLIED_PER_TAG = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

function loadProgress() {
  try {
    return JSON.parse(fs.readFileSync(PROGRESS, 'utf8'));
  } catch {
    return { aliasesPage: 1, implicationsPage: 1, aliases: {}, implications: {} };
  }
}
function saveProgress(p) {
  fs.writeFileSync(PROGRESS, JSON.stringify(p));
}

async function main() {
  const vocab = JSON.parse(fs.readFileSync(VOCAB, 'utf8'));
  const known = new Set(vocab.map((v) => v.n));
  const p = loadProgress();

  // ---- 别名：只保留正式名在我们词库里的 ----
  for (let page = p.aliasesPage; page <= MAX_PAGES; page++) {
    const rows = await getJSON(
      `https://danbooru.donmai.us/tag_aliases.json?limit=${PER_PAGE}&page=${page}&search[status]=active`
    );
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) {
      const from = String(row.antecedent_name || '').trim();
      const to = String(row.consequent_name || '').trim();
      if (!from || !to || from === to) continue;
      if (!known.has(to)) continue;
      p.aliases[from] = to;
    }
    p.aliasesPage = page + 1;
    if (page % 20 === 0) {
      saveProgress(p);
      console.log(`别名 page ${page}: 累计 ${Object.keys(p.aliases).length} 条`);
    }
    await sleep(DELAY_MS);
  }

  // ---- 蕴含：只保留两端都在词库里的 ----
  for (let page = p.implicationsPage; page <= MAX_PAGES; page++) {
    const rows = await getJSON(
      `https://danbooru.donmai.us/tag_implications.json?limit=${PER_PAGE}&page=${page}&search[status]=active`
    );
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) {
      const from = String(row.antecedent_name || '').trim();
      const to = String(row.consequent_name || '').trim();
      if (!from || !to || from === to) continue;
      if (!known.has(from) || !known.has(to)) continue;
      const list = p.implications[from] || [];
      if (list.length < MAX_IMPLIED_PER_TAG && !list.includes(to)) list.push(to);
      p.implications[from] = list;
    }
    p.implicationsPage = page + 1;
    if (page % 20 === 0) {
      saveProgress(p);
      console.log(`蕴含 page ${page}: 累计 ${Object.keys(p.implications).length} 条`);
    }
    await sleep(DELAY_MS);
  }

  const out = {
    generated: new Date().toISOString(),
    source: 'danbooru tag_aliases / tag_implications（只保留词库内条目）',
    aliases: p.aliases,
    implications: p.implications
  };
  fs.writeFileSync(OUT, JSON.stringify(out));
  try { fs.unlinkSync(PROGRESS); } catch (e) {}
  console.log(
    `tagmeta.json → 别名 ${Object.keys(out.aliases).length} / 蕴含 ${Object.keys(out.implications).length}，` +
    `${(JSON.stringify(out).length / 1024).toFixed(0)} KB`
  );
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
