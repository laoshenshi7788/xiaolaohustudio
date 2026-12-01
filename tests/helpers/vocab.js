/**
 * 测试公共路径与词库定位工具。
 *
 * 仓库里的词库（`webapp/data/vocab/`、`data/vocab/`）被 .gitignore 排除，
 * 本地开发有、CI 里通常没有。所有依赖词库的测试都从这里取路径：
 * 找不到就打印「SKIP 缺词库」并以 0 退出，找不到词库不等于测试失败。
 */
'use strict';

const fs = require('fs');
const path = require('path');

// tests/helpers -> tests -> 仓库根
const ROOT = path.resolve(__dirname, '..', '..');
const WEBAPP = path.join(ROOT, 'webapp');

/** 词库可能出现的目录：网页版静态词库优先，其次桌面版运行时词库 */
function vocabDirs() {
  return [path.join(WEBAPP, 'data', 'vocab'), path.join(ROOT, 'data', 'vocab')];
}

/** 在候选目录里找一个词库文件，返回绝对路径或 null */
function findVocab(name) {
  for (const dir of vocabDirs()) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * 断言一组词库文件都存在，缺任意一个就打印 SKIP 并退出 0。
 * @param {string[]} names 文件名，如 ['danbooru.json', 'tree.json']
 * @param {string} label 测试名，用于 SKIP 信息
 * @returns {Record<string,string>} 文件名 -> 绝对路径
 */
function requireVocab(names, label) {
  const missing = names.filter((n) => !findVocab(n));
  if (missing.length) {
    console.log(`SKIP 缺词库（${missing.join(', ')}）—— ${label} 跳过，未执行断言`);
    process.exit(0);
  }
  const map = {};
  for (const n of names) map[n] = findVocab(n);
  return map;
}

/** 读一个词库 JSON（调用前先用 requireVocab 确认存在） */
function readVocab(name) {
  const p = findVocab(name);
  if (!p) throw new Error('词库不存在：' + name);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

module.exports = { ROOT, WEBAPP, vocabDirs, findVocab, requireVocab, readVocab };
