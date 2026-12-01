/**
 * 词库扩容：把 Danbooru 的高频 tag 并进 data/vocab/danbooru.json
 *
 *   node scripts/expand-vocab.js [--max-pages 120] [--min-count 200]
 *
 * 做法参考 hanatsumi（抓 Danbooru Tags API、限速、断点续传）：按 post_count 倒序翻页，
 * 只保留出现次数达标的 tag，已有的中文译名/热度原样保留，新 tag 用英文名兜底。
 *
 * 输出：
 *   data/vocab/danbooru.json        合并后的词库（旧文件先备份成 danbooru.json.bak-expand）
 *   data/vocab/expand-report.json   本次新增了多少、被跳过多少
 *
 * 注意：
 * - 新 tag 没有中文译名，检索里的中文关键字匹配覆盖不到它们（这是精度换覆盖率的取舍）；
 *   但词库校验、候选校验、成人词过滤都会认它们，模型输出的生僻 tag 不会再被整批丢掉。
 * - 分类字段 c 取自 Danbooru（0 general / 1 artist / 3 copyright / 4 character），留给以后用。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'vocab');
const VOCAB = path.join(DIR, 'danbooru.json');
const PROGRESS = path.join(DIR, '.expand-progress.json');
const REPORT = path.join(DIR, 'expand-report.json');

const UA = 'xiaolaohu-studio/1.0 (+local prompt tool)';
const PER_PAGE = 1000;
const DELAY_MS = 1200;

const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : def;
};
const MAX_PAGES = argOf('--max-pages', 120);
const MIN_COUNT = argOf('--min-count', 200);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const vocab = JSON.parse(fs.readFileSync(VOCAB, 'utf8'));
  const byName = new Map(vocab.map((v) => [v.n, v]));
  const before = vocab.length;

  let page = 1;
  try {
    const p = JSON.parse(fs.readFileSync(PROGRESS, 'utf8'));
    if (p.vocabSize === before) page = p.page || 1;
  } catch (e) { /* 没有进度就从第一页开始 */ }

  let added = 0;
  let seen = 0;
  let stoppedAt = null;

  for (; page <= MAX_PAGES; page++) {
    const url = `https://danbooru.donmai.us/tags.json?limit=${PER_PAGE}&page=${page}&search[order]=count`;
    let rows;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      rows = await r.json();
    } catch (e) {
      fs.writeFileSync(PROGRESS, JSON.stringify({ page, vocabSize: before }));
      console.log(`第 ${page} 页失败（${e.message}），进度已存，重跑会接着来`);
      process.exitCode = 1;
      return finish();
    }
    if (!Array.isArray(rows) || !rows.length) { stoppedAt = 'empty'; break; }

    const lowest = rows[rows.length - 1].post_count;
    for (const row of rows) {
      seen++;
      if (!row || !row.name) continue;
      if (row.post_count < MIN_COUNT) continue;
      const name = String(row.name);
      if (byName.has(name)) continue;
      // 角色 / 作品 tag 对提示词没用，还特别占词库，跳过
      if (row.category === 3 || row.category === 4) continue;
      byName.set(name, { n: name, t: name.replace(/_/g, ' '), h: row.post_count, c: row.category });
      added++;
    }
    fs.writeFileSync(PROGRESS, JSON.stringify({ page: page + 1, vocabSize: before }));
    if (page % 10 === 0) console.log(`page ${page}: 扫描 ${seen}，新增 ${added}，本页最低热度 ${lowest}`);
    if (lowest < MIN_COUNT) { stoppedAt = 'min-count'; break; }
    await sleep(DELAY_MS);
  }

  finish();

  function finish() {
    const merged = [...byName.values()];
    if (added > 0) {
      fs.writeFileSync(VOCAB + '.bak-expand', JSON.stringify(vocab));
      fs.writeFileSync(VOCAB, JSON.stringify(merged));
    }
    const report = {
      generated: new Date().toISOString(),
      source: 'danbooru /tags.json ordered by post_count',
      before,
      after: merged.length,
      added,
      scanned: seen,
      maxPages: MAX_PAGES,
      minCount: MIN_COUNT,
      stoppedAt
    };
    fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    try { fs.unlinkSync(PROGRESS); } catch (e) {}
    console.log(
      `词库 ${before} → ${merged.length}（新增 ${added}，扫描 ${seen}，停止原因 ${stoppedAt || 'max-pages'}），` +
      `文件 ${(fs.statSync(VOCAB).size / 1048576).toFixed(1)} MB`
    );
  }
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
