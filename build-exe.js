'use strict';

/**
 * 重新打包单文件 exe
 *
 *   node build-exe.js
 *
 * 做的事：
 *   1. esbuild 把 server.js + 依赖 + presets 打成一个 bundle
 *   2. 生成 SEA 准备 blob（含内嵌的前端资源）
 *   3. 复制本机 node.exe，注入 blob，产出 小老虎studio.exe
 *
 * 产物：项目根目录的 小老虎studio.exe（约 88MB，内含 Node 运行时）
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const BUNDLE = path.join(DIST, 'bundle.js');
const BLOB = path.join(DIST, 'sea-prep.blob');
const OUT = path.join(ROOT, '小老虎studio.exe');

// Node 官方的 SEA 注入锚点，不要改
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const log = (s) => console.log(`  ${s}`);

/**
 * 把 PE 子系统从「控制台」改成「GUI」。
 *
 * 双击时不再弹黑窗口——那个窗口很容易被当成错误框关掉，
 * 一关就把服务进程杀了，浏览器窗口随即变成白屏。
 * 改完以后双击只会出现界面窗口，进程在后台常驻。
 */
function makeGuiSubsystem(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    const head = Buffer.alloc(0x400);
    fs.readSync(fd, head, 0, 0x400, 0);

    const peOff = head.readUInt32LE(0x3c);
    const optOff = peOff + 4 + 20;
    const subsystemOff = optOff + 68; // PE32 与 PE32+ 都在 +68
    const cur = head.readUInt16LE(subsystemOff);

    if (cur === 2) return { changed: false, from: cur };

    const val = Buffer.alloc(2);
    val.writeUInt16LE(2, 0);
    fs.writeSync(fd, val, 0, 2, subsystemOff);
    return { changed: true, from: cur };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 抹掉 PE 头里的证书表指针。
 *
 * postject 注入后会破坏 node.exe 原有的数字签名，但安全目录（DataDirectory[4]）
 * 还指向原来的位置。Windows 看到「声称有签名、校验却对不上」会判定为不可信，
 * 双击时弹「无法验证发布者」。
 *
 * 把这两个字段清零后，文件变成**明确的无签名程序**，本机双击不会再报警。
 * 注意：不能截断文件——SEA blob 在证书表之后，截断会把程序本体砍掉。
 */
function stripSignature(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    const head = Buffer.alloc(0x400);
    fs.readSync(fd, head, 0, 0x400, 0);

    const peOff = head.readUInt32LE(0x3c);
    if (head.readUInt32LE(peOff) !== 0x00004550) throw new Error('不是有效的 PE 文件');

    const coffOff = peOff + 4;
    const optOff = coffOff + 20;
    const magic = head.readUInt16LE(optOff);
    const is64 = magic === 0x020b;
    // DataDirectory 起点：PE32+ 是 +112，PE32 是 +96；索引 4 = 证书表
    const secDirOff = optOff + (is64 ? 112 : 96) + 4 * 8;

    const va = head.readUInt32LE(secDirOff);
    const size = head.readUInt32LE(secDirOff + 4);
    if (!va && !size) return { had: false };

    fs.writeSync(fd, Buffer.alloc(8), 0, 8, secDirOff);
    return { had: true, va, size };
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  fs.mkdirSync(DIST, { recursive: true });

  console.log('\n[1/4] 打包服务端代码');
  const esbuild = require('esbuild');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'server.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: BUNDLE,
    logLevel: 'warning'
  });
  log(`bundle → ${path.relative(ROOT, BUNDLE)} (${(fs.statSync(BUNDLE).size / 1024).toFixed(0)} KB)`);

  console.log('[2/4] 生成 SEA blob');
  execFileSync(process.execPath, ['--experimental-sea-config', path.join(ROOT, 'sea-config.json')], {
    cwd: ROOT,
    stdio: 'inherit'
  });
  log(`blob → ${path.relative(ROOT, BLOB)}`);

  console.log('[3/4] 复制 Node 运行时');
  const nodeExe = process.execPath;
  if (!/node(\.exe)?$/i.test(nodeExe)) {
    throw new Error(`当前进程不是普通 node：${nodeExe}。请用 node build-exe.js 运行，不要在打包后的 exe 里执行。`);
  }
  // 用 buffer 重写而不是 copyFile：copyFile 会把 node.exe 的备用数据流
  // （比如「来自网络」的 Zone.Identifier）一起带过来，导致双击被拦
  fs.writeFileSync(OUT, fs.readFileSync(nodeExe));
  log(`node.exe → ${path.basename(OUT)} (${(fs.statSync(OUT).size / 1048576).toFixed(0)} MB)`);

  console.log('[4/4] 注入代码');
  const postjectCli = require.resolve('postject/dist/cli.js');
  execFileSync(
    process.execPath,
    [postjectCli, OUT, 'NODE_SEA_BLOB', BLOB, '--sentinel-fuse', SENTINEL_FUSE],
    { stdio: 'inherit' }
  );

  const sig = stripSignature(OUT);
  if (sig.had) {
    log(`已清除签名残留（原证书表 ${sig.size} 字节），避免「无法验证发布者」弹窗`);
  }

  const sub = makeGuiSubsystem(OUT);
  if (sub.changed) {
    log(`已切换为 GUI 子系统（${sub.from} → 2），双击不再弹黑窗口`);
  }

  fs.rmSync(DIST, { recursive: true, force: true });

  console.log(`\n完成 → ${OUT}`);
  console.log(`大小 ${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB，双击即可运行。\n`);
}

main().catch((e) => {
  console.error('\n打包失败：', e.message);
  process.exit(1);
});
