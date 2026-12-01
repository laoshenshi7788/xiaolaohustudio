/**
 * 测试总入口：按顺序跑 tests/ 下所有 test-*.js（含 .mjs），汇总 PASS / SKIP / FAIL。
 *
 *   node tests/run-all.js
 *
 * 任一测试失败 → 退出码 1。缺词库而 SKIP 的测试算通过（不算失败）。
 * 最后再跑一遍静态资源完整性检查（tests/asset-check.js）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TESTS = __dirname;

// 先跑核心链路，其它 test-*.js（例如并行开发中的 test-backends.js）按文件名追加
const ORDER = [
  'test-shim-core.js',
  'test-shim-data.js',
  'test-gallery.mjs',
  'test-v5-dual.js',
  'test-workflow-learned.js',
  'test-workflow-adult.js',
  'test-workflow-parity.js',
];

function discover() {
  const found = fs
    .readdirSync(TESTS)
    .filter((f) => /^test-.*\.(js|mjs|cjs)$/.test(f))
    .filter((f) => fs.statSync(path.join(TESTS, f)).isFile());
  const ordered = ORDER.filter((f) => found.includes(f));
  const extra = found.filter((f) => !ORDER.includes(f)).sort();
  return ordered.concat(extra);
}

function runScript(file, args) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [file].concat(args || []), {
    cwd: path.join(TESTS, '..'),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  // 某些受限环境不允许管道捕获子进程输出，退化成直接继承
  if (res.error) {
    console.log(`  （无法捕获输出，改为直接继承：${res.error.code || res.error.message}）`);
    const inherit = spawnSync(process.execPath, [file].concat(args || []), {
      cwd: path.join(TESTS, '..'),
      stdio: 'inherit',
    });
    return { stdout: '', stderr: '', status: inherit.status, ms: Date.now() - started };
  }
  return {
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    status: res.status,
    ms: Date.now() - started,
  };
}

function classify(out) {
  if (/^SKIP 缺词库/m.test(out) || /\nSKIP 缺词库/.test(out)) return 'SKIP';
  return null;
}

const files = discover();
const results = [];
let failed = 0;

console.log(`小老虎studio · 测试总入口（Node ${process.version}，${process.platform}）`);
console.log(`共 ${files.length} 个测试文件\n`);

for (const f of files) {
  console.log(`\n━━━ ${f} ━━━`);
  const r = runScript(path.join(TESTS, f));
  const out = r.stdout + r.stderr;
  if (out.trim()) process.stdout.write(out.endsWith('\n') ? out : out + '\n');
  const status = classify(out) || (r.status === 0 ? 'PASS' : 'FAIL');
  if (status === 'FAIL') failed++;
  results.push({ name: f, status, ms: r.ms, code: r.status });
}

// 静态资源完整性（public/ 与 webapp/ 的 html 引用的本地 js/css 是否都在）
console.log('\n━━━ 静态资源完整性（tests/asset-check.js） ━━━');
const asset = runScript(path.join(TESTS, 'asset-check.js'));
const assetOut = asset.stdout + asset.stderr;
if (assetOut.trim()) process.stdout.write(assetOut.endsWith('\n') ? assetOut : assetOut + '\n');
const assetStatus = asset.status === 0 ? 'PASS' : 'FAIL';
if (assetStatus === 'FAIL') failed++;
results.push({ name: 'asset-check.js', status: assetStatus, ms: asset.ms, code: asset.status });

console.log('\n━━━ 汇总 ━━━');
for (const r of results) {
  const flag = r.status === 'PASS' ? 'PASS' : r.status === 'SKIP' ? 'SKIP' : 'FAIL';
  console.log(`  ${flag.padEnd(4)} ${r.name}${r.status === 'SKIP' ? '（' + '缺词库，跳过' + '）' : ''}  ${r.ms}ms`);
}
const pass = results.filter((r) => r.status === 'PASS').length;
const skip = results.filter((r) => r.status === 'SKIP').length;
const fail = results.length - pass - skip;
console.log(`\n结果：${pass} PASS / ${skip} SKIP / ${fail} FAIL（共 ${results.length} 项）`);
process.exit(failed ? 1 : 0);
