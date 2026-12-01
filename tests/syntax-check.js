/**
 * 语法检查：仓库内所有 .js / .mjs / .cjs 跑一遍 `node --check`。
 *
 *   node tests/syntax-check.js
 *
 * 排除 node_modules / dist / build / tmp / data / .git / .wrangler，
 * 以及备份文件（*.bak、*.bak-*）。任一文件语法错误 → 退出码 1。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'tmp',
  'data',
  '.git',
  '.wrangler',
  '.github',
  'coverage',
]);

const SKIP_FILE = /\.(bak|bak-.*|bak_.*|map)$/i;

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (entry.isFile()) {
      if (SKIP_FILE.test(entry.name)) continue;
      if (/\.(js|mjs|cjs)$/i.test(entry.name)) out.push(full);
    }
  }
  return out;
}

const files = walk(ROOT, []).sort();
const failed = [];

console.log(`node --check：共 ${files.length} 个 .js / .mjs / .cjs 文件`);

for (const f of files) {
  const res = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (res.status !== 0) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const msg = ((res.stderr || '') + (res.stdout || '')).trim().split('\n').slice(0, 6).join('\n');
    console.log(`  FAIL ${rel}\n${msg.split('\n').map((l) => '       ' + l).join('\n')}`);
    failed.push(rel);
  }
}

if (failed.length) {
  console.log(`\n语法检查失败：${failed.length} / ${files.length}`);
  console.log(failed.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}

console.log(`全部通过：${files.length} / ${files.length}`);
