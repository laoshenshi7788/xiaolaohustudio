/**
 * io.js — 小老虎studio 网页版数据导入导出（依赖 shim-base.js 与 zip.js）
 *
 * 导出 ZIP 结构：
 *   manifest.json   { app, version, exportedAt, imageCount, configKeys, includeKeys, redacted }
 *   config.json     localStorage 全量（xls_ 前缀下的 key → value）
 *   metas.json      { 图片名: meta }
 *   images/<图片名>  图片二进制（PNG/WebP 原样 store，不二次压缩）
 *   警告-包含密钥.txt 仅在勾选「包含 Key」时加入
 *
 * 安全：默认导出剔除 apiKey / apiToken / token / password / secret / tunnel* 等敏感字段，
 *       其它配置原样保留；勾选「包含 Key」才原样导出，并在 ZIP 内写警告文件。
 * 导入：config 做深合并，备份里没有的 Key 字段不会被空值覆盖。
 *
 * 导入兼容两种来源：
 *   1. 本网页版导出的备份（按 manifest/metas/config 还原）
 *   2. 桌面版图库打包的图片 zip：能解析出的图片一律按 img-<原名> 入库，
 *      同名 .json 侧车（{ input, model, parameters:{width,height,seed} }）映射为 meta
 */
(function () {
  'use strict';
  // IO_PAGE_GUARD：本脚本也被非「数据」页引入；没有对应控件就直接退出，别抛错
  if (!document.getElementById('btnExport') && !document.getElementById('btnImport') && !document.getElementById('fileZip')) return;
  if (!window.SHIM) {
    console.error('[io] 必须先加载 shim-base.js');
    return;
  }

  const $ = (s) => document.querySelector(s);
  const idb = window.SHIM.idb;
  const store = window.SHIM.store;

  const STATUS = {
    export: '#exportStatus',
    import: '#importStatus',
  };

  function setStatus(kind, msg, cls) {
    const el = $(STATUS[kind]);
    if (!el) return;
    el.textContent = msg;
    el.className = 'result' + (cls ? ' ' + cls : '');
  }

  function stamp() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  function bytesOf(blob) {
    return blob.arrayBuffer().then((ab) => new Uint8Array(ab));
  }

  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 4000);
  }

  const IMG_TYPES = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' };
  function extType(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name);
    return (m && IMG_TYPES[m[1].toLowerCase()]) || 'application/octet-stream';
  }

  /* ---------------- 导出脱敏 ---------------- */

  // 只匹配「字段名本身就是密钥」的情况，不误伤 maxTokens / tokenBudget 之类配置。
  const SECRET_KEY_RE = /^(api_?key|api_?secret|api_?token|access_?token|refresh_?token|auth_?token|token|password|passwd|secret|client_?secret|private_?key|authorization|bearer)$/i;

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function scrubSecrets(value, depth) {
    if (depth > 12) return value;
    if (Array.isArray(value)) return value.map((v) => scrubSecrets(v, depth + 1));
    if (!isPlainObject(value)) return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) continue;
      if (/tunnel/i.test(k)) continue;
      out[k] = scrubSecrets(v, depth + 1);
    }
    return out;
  }

  /** 导出前脱敏：剔除 Key / Token / tunnel 等敏感项，其它配置原样保留 */
  function sanitizeConfig(config) {
    const out = {};
    for (const [k, v] of Object.entries(config || {})) {
      if (/tunnel/i.test(k)) continue;
      out[k] = scrubSecrets(v, 0);
    }
    return out;
  }

  /** 导入 config 时深合并：备份里没有的字段（尤其是 Key）保留本机原值 */
  function mergeConfig(base, patch) {
    if (!isPlainObject(patch)) return patch;
    const out = Object.assign({}, isPlainObject(base) ? base : {});
    for (const [k, v] of Object.entries(patch)) {
      if (SECRET_KEY_RE.test(k) && (v == null || v === '')) continue;
      if (isPlainObject(v) && isPlainObject(out[k])) out[k] = mergeConfig(out[k], v);
      else if (Array.isArray(v)) out[k] = v.slice();
      else out[k] = v;
    }
    return out;
  }

  function refreshOverview() {
    Promise.all([idb.listImages(), Promise.resolve(store.keys())]).then(([imgs, keys]) => {
      $('#ovImages').textContent = imgs.length;
      $('#ovKeys').textContent = keys.length;
      $('#ovEmpty').hidden = imgs.length > 0 || keys.length > 0;
    }).catch(() => {});
  }

  /* ---------------- 导出 ---------------- */

  async function doExport() {
    const btn = $('#btnExport');
    // 打包器：优先 shim-gallery 提供的实现（zip.js 的 zipStore 已修复，二者等价、互为冗余）
    const zipStore = (window.SHIM.gallery && window.SHIM.gallery.zipStore) ||
      (typeof NaiZip !== 'undefined' ? NaiZip.zipStore : null);
    if (!zipStore) {
      setStatus('export', '缺少 zip 打包器（shim-gallery.js / zip.js），无法打包', 'err');
      return;
    }
    btn.disabled = true;
    const includeKeys = !!($('#chkExportKeys') && $('#chkExportKeys').checked);
    setStatus('export', includeKeys ? '正在收集数据（将包含 Key）…' : '正在收集数据（自动脱敏）…');
    try {
      const data = await idb.exportAll(); // {version, exportedAt, config, images:[{name,meta,blob}]}
      const exportConfig = includeKeys ? (data.config || {}) : sanitizeConfig(data.config || {});
      const configKeys = Object.keys(exportConfig);

      if (!data.images.length && !configKeys.length) {
        setStatus('export', '还没有任何数据可导出', 'err');
        return;
      }

      setStatus('export', `正在打包 ${data.images.length} 张图片…`);

      const entries = [];
      const metas = {};
      for (const img of data.images) metas[img.name] = img.meta || {};

      entries.push({
        name: 'manifest.json',
        data: new TextEncoder().encode(JSON.stringify({
          app: 'xiaolaohu-web-backup',
          version: data.version || 1,
          exportedAt: data.exportedAt,
          imageCount: data.images.length,
          configKeys,
          includeKeys,
          redacted: !includeKeys,
        }, null, 1)),
      });
      entries.push({
        name: 'config.json',
        data: new TextEncoder().encode(JSON.stringify(exportConfig, null, 1)),
      });
      entries.push({
        name: 'metas.json',
        data: new TextEncoder().encode(JSON.stringify(metas, null, 1)),
      });
      for (const img of data.images) {
        entries.push({ name: 'images/' + img.name, data: await bytesOf(img.blob) });
      }

      if (includeKeys) {
        // 勾选导出才写警告文件：提醒这份 ZIP 不能分享
        entries.push({
          name: '警告-包含密钥.txt',
          data: new TextEncoder().encode([
            '警告：本备份包含 NovelAI API Key、后端 Key/Token、LLM Key 等敏感信息。',
            '仅用于自己换设备/换浏览器恢复；请勿上传网盘、群聊或公开仓库。',
            '要分享请重新导出一次「不包含 Key」的备份。',
            '',
            '导出时间：' + data.exportedAt
          ].join('\n')),
        });
      }

      const blob = zipStore(entries);
      download(blob, `xiaolaohu-web-backup-${stamp()}.zip`);
      setStatus('export', `已导出：${data.images.length} 张图片，${configKeys.length} 项配置（${(blob.size / 1048576).toFixed(1)} MB）` +
        (includeKeys ? '，含 Key，请勿分享' : '，已脱敏不含 Key'), 'new');
    } catch (e) {
      console.error('[io] 导出失败', e);
      setStatus('export', '导出失败：' + (e.message || e), 'err');
    } finally {
      btn.disabled = false;
      refreshOverview();
    }
  }

  /* ---------------- 导入 ---------------- */

  /** 桌面版 .json 侧车 → 网页版 meta */
  function metaFromSidecar(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const p = raw.parameters || {};
    const meta = {};
    if (typeof raw.input === 'string' && raw.input.trim()) meta.prompt = raw.input;
    if (raw.model) meta.model = raw.model;
    if (Number.isFinite(p.width)) meta.width = p.width;
    if (Number.isFinite(p.height)) meta.height = p.height;
    if (Number.isFinite(p.seed)) meta.seed = p.seed;
    meta.createdAt = Date.now();
    return meta;
  }

  async function doImport(file) {
    const btn = $('#btnImport');
    btn.disabled = true;
    setStatus('import', '正在解析 zip…');
    try {
      if (typeof NaiZip === 'undefined' || !NaiZip.unzipExtract) throw new Error('缺少 zip.js（NaiZip）');
      const entries = await NaiZip.unzipExtract(await file.arrayBuffer());

      let config = null;
      let metas = null;
      const sidecars = {}; // 桌面版：<图片名去扩展名> → json 内容
      const images = [];   // [{name(base), data}]

      for (const e of entries) {
        if (!e.name || e.name.endsWith('/')) continue; // 目录条目
        const base = e.name.split(/[\\/]/).pop();
        if (/^\.|^__MACOSX/i.test(base)) continue;

        if (/\.json$/i.test(base)) {
          let raw;
          try { raw = JSON.parse(new TextDecoder().decode(e.data)); } catch { continue; }
          if (base === 'config.json') { config = raw; continue; }
          if (base === 'metas.json') { metas = raw; continue; }
          if (base === 'manifest.json') continue;
          sidecars[base.replace(/\.json$/i, '')] = raw; // 桌面版侧车
          continue;
        }
        if (IMG_TYPES[base.split('.').pop().toLowerCase()]) {
          images.push({ name: base, data: e.data });
        }
      }

      if (!images.length && !config) {
        setStatus('import', 'zip 里没有可导入的内容（没找到图片或 config.json）', 'err');
        return;
      }

      setStatus('import', `正在写入 ${images.length} 张图片…`);
      let imported = 0;
      let skipped = 0;
      for (const img of images) {
        let key = img.name;
        if (!/^img-/.test(key)) key = 'img-' + key; // 桌面版导出的图按 img-<原名> 入库
        const meta = (metas && metas[key]) ||
          (metas && metas[img.name]) ||
          metaFromSidecar(sidecars[img.name.replace(/\.[^.]+$/, '')]) ||
          {};
        if (!meta.createdAt) meta.createdAt = Date.now();
        try {
          await idb.putImage(key, new Blob([img.data], { type: extType(img.name) }), meta);
          imported++;
        } catch (e) {
          console.warn('[io] 图片入库失败', img.name, e);
          skipped++;
        }
      }

      let configs = 0;
      if (config && typeof config === 'object') {
        for (const [k, v] of Object.entries(config)) {
          // config 深合并：旧备份/脱敏备份缺少 apiKey 时保留本机现有 Key，避免被清空
          if (k === 'config') {
            if (store.set(k, mergeConfig(store.get(k, {}), v))) configs++;
          } else if (store.set(k, v)) {
            configs++;
          }
        }
      }

      setStatus('import',
        `导入完成：图片 ${imported} 张${skipped ? `（${skipped} 张失败）` : ''}，配置 ${configs} 项。` +
        '请刷新各页面以加载新数据。',
        'new');
      $('#btnReload').hidden = false;
    } catch (e) {
      console.error('[io] 导入失败', e);
      setStatus('import', '导入失败：' + (e.message || e), 'err');
    } finally {
      btn.disabled = false;
      $('#fileZip').value = '';
      refreshOverview();
    }
  }

  /* ---------------- 清空 ---------------- */

  async function doClear() {
    if (!confirm('确定清空全部数据？\n所有图片与设置都会删除且无法恢复（建议先导出备份）。')) return;
    if (!confirm('再次确认：真的要清空吗？此操作不可恢复。')) return;
    const btn = $('#btnClear');
    btn.disabled = true;
    setStatus('clear', '正在清空…');
    try {
      await idb.clearImages();
      const keys = store.keys();
      keys.forEach((k) => store.remove(k));
      setStatus('clear', `已清空：${keys.length} 项配置与全部图片。`, 'new');
    } catch (e) {
      console.error('[io] 清空失败', e);
      setStatus('clear', '清空失败：' + (e.message || e), 'err');
    } finally {
      btn.disabled = false;
      refreshOverview();
    }
  }

  /* ---------------- 事件 ---------------- */

  $('#btnExport').addEventListener('click', doExport);
  $('#btnImport').addEventListener('click', () => {
    const f = $('#fileZip').files[0];
    if (!f) return setStatus('import', '请先选择一个 .zip 文件', 'err');
    doImport(f);
  });
  $('#fileZip').addEventListener('change', () => {
    const f = $('#fileZip').files[0];
    if (f) $('#importName').textContent = f.name;
  });
  $('#btnReload').addEventListener('click', () => location.reload());
  $('#btnClear').addEventListener('click', doClear);

  // 这个脚本也会被非「数据」页引入；没有对应元素时直接跳过，别在控制台抛错
  if (document.getElementById('btnExport') || document.getElementById('btnImport')) {
    refreshOverview();
  } else {
    /* IO_PAGE_ONLY：当前页面没有数据导入导出控件 */
  }
})();
