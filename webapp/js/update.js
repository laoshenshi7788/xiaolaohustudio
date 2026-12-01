/**
 * update.js — 网页版自动更新检查
 *
 * 纯静态站点没有服务端推送，所以用「版本文件 + 轮询」：
 *   1. 页面加载时拉一次 ./version.json（no-store，绕过一切缓存）
 *   2. 和 localStorage 里上次看到的 build 比对
 *   3. build 变了就在底部弹一条「已发布新版本」，点一下清掉 Service Worker 缓存并硬刷新
 *
 * 另外每 30 分钟、以及标签页重新可见时各查一次，避免挂着的页面永远用旧版。
 * 不采集任何数据，只发一个 GET version.json。
 */
(function () {
  'use strict';
  if (window.__xlUpdateLoaded) return;
  window.__xlUpdateLoaded = true;

  var VERSION_URL = './version.json';
  var KEY = 'xls_build';
  var POLL_MS = 30 * 60 * 1000;

  function getStored() {
    try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; }
  }
  function setStored(v) {
    try { localStorage.setItem(KEY, String(v || '')); } catch (e) { /* 隐私模式写不进去就算了 */ }
  }

  function banner(build) {
    if (document.getElementById('xlUpdBanner')) return;
    var el = document.createElement('div');
    el.id = 'xlUpdBanner';
    el.setAttribute('role', 'status');
    el.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:18px', 'transform:translateX(-50%)', 'z-index:9999',
      'display:flex', 'align-items:center', 'gap:10px', 'max-width:calc(100vw - 24px)',
      'padding:9px 14px', 'border-radius:10px', 'font-size:12.5px', 'line-height:1.5',
      'background:#1c1c24', 'color:#efe6d6', 'border:1px solid rgba(216,169,95,.45)',
      'box-shadow:0 12px 30px -14px rgba(0,0,0,.9)'
    ].join(';');
    el.innerHTML = '<span>已发布新版本（' + String(build).slice(0, 8) + '）</span>';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '立即刷新';
    btn.style.cssText = [
      'background:linear-gradient(150deg,#e8bd77,#d8a95f)', 'color:#17130c', 'border:0',
      'border-radius:7px', 'padding:5px 11px', 'font-size:12px', 'font-weight:700', 'cursor:pointer'
    ].join(';');
    btn.onclick = function () { hardReload(); };
    var close = document.createElement('button');
    close.type = 'button';
    close.textContent = '✕';
    close.title = '稍后';
    close.style.cssText = 'background:transparent;border:0;color:#8b8b96;font-size:12px;cursor:pointer;padding:0 2px';
    close.onclick = function () { el.remove(); };
    el.appendChild(btn);
    el.appendChild(close);
    document.body.appendChild(el);
  }

  /** 清 SW 缓存 + 硬刷新，确保拿到的是新构建 */
  async function hardReload() {
    try {
      if ('caches' in window) {
        var keys = await caches.keys();
        await Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }
      if ('serviceWorker' in navigator) {
        var regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(function (r) { return r.unregister(); }));
      }
    } catch (e) {
      /* 清不掉也照常刷新 */
    }
    try { sessionStorage.setItem('xls_updated_at', String(Date.now())); } catch (e) {}
    location.reload();
  }

  var checking = false;
  async function check() {
    if (checking || !navigator.onLine) return;
    checking = true;
    try {
      var r = await fetch(VERSION_URL + '?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      var j = await r.json();
      var build = String(j.build || j.version || '').trim();
      if (!build) return;
      var seen = getStored();
      if (!seen) { setStored(build); return; } // 第一次访问只记下来
      if (seen !== build) banner(build);
    } catch (e) {
      /* 离线或静态托管没有 version.json 就算了 */
    } finally {
      checking = false;
    }
  }

  function boot() {
    check();
    setInterval(check, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') check();
    });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (getStored() && getStored() !== window.__xlBuild) banner(window.__xlBuild || '');
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
