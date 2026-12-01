/**
 * 静态资源完整性检查：页面引用的本地 js / css / 图标是否真的存在。
 *
 *   node tests/asset-check.js
 *
 * 只检查 <script src> 与 <link href> 指向的本地文件（跳 http(s)、//、data:、
 * mailto:、javascript:、#、about: 这些非本地引用，也跳过带 {{ }} / <% %> 的模板占位）。
 * 覆盖目录：public/（桌面版页面）与 webapp/（纯前端网页版）。
 * 任一引用缺失 → 退出码 1。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE_DIRS = ['public', 'webapp'];

const SCRIPT_SRC = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
const LINK_HREF = /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;

function isExternal(ref) {
  return (
    /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(ref) || // //cdn / http:// / https://
    /^(?:data|mailto|javascript|tel|about|blob):/i.test(ref) ||
    ref.startsWith('#') ||
    ref.includes('{{') ||
    ref.includes('<%') ||
    ref.includes('${')
  );
}

/** 去掉 query / hash，只留文件路径 */
function cleanRef(ref) {
  const cut = ref.search(/[?#]/);
  const p = cut === -1 ? ref : ref.slice(0, cut);
  try {
    return decodeURI(p);
  } catch {
    return p;
  }
}

function collectRefs(html) {
  const refs = new Set();
  let m;
  SCRIPT_SRC.lastIndex = 0;
  while ((m = SCRIPT_SRC.exec(html))) refs.add(m[1]);
  LINK_HREF.lastIndex = 0;
  while ((m = LINK_HREF.exec(html))) refs.add(m[1]);
  return [...refs];
}

function htmlFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (/\.html?$/i.test(entry.name)) out.push(path.join(dir, entry.name));
  }
  return out.sort();
}

let checked = 0;
let missing = 0;
const missingList = [];

for (const site of SITE_DIRS) {
  const dir = path.join(ROOT, site);
  const files = htmlFiles(dir);
  if (!files.length) {
    console.log(`[${site}] 跳过（目录不存在或没有 .html）`);
    continue;
  }
  let siteChecked = 0;
  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    const refs = collectRefs(html);
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    for (const raw of refs) {
      if (!raw || isExternal(raw)) continue;
      const clean = cleanRef(raw);
      if (!clean) continue;
      const target = clean.startsWith('/')
        ? path.join(dir, clean.slice(1))
        : path.resolve(path.dirname(file), clean);
      siteChecked++;
      checked++;
      const ok = fs.existsSync(target);
      if (!ok) {
        missing++;
        missingList.push(`${rel} → ${raw}`);
      }
    }
  }
  console.log(`[${site}] ${files.length} 个页面，${siteChecked} 条本地引用`);
}

if (missing) {
  console.log(`\n缺失 ${missing} 处（共检查 ${checked} 条本地引用）：`);
  for (const line of missingList) console.log('  ✗ ' + line);
  process.exit(1);
}

console.log(`\n静态资源完整：${checked} 条本地引用全部存在（public/ + webapp/）`);
