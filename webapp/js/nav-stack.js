/**
 * nav-stack.js —— 页面切换不打断正在跑的任务
 *
 * 问题：现在点导航是整页跳转，正在等的模型请求 / 出图任务随页面销毁，等于白做。
 * 做法：不真正跳转，而是在当前页面上叠一个全屏 iframe 装目标页面。
 *   - 原页面留在 DOM 里继续跑（请求不中断），只是被新 iframe 盖住
 *   - iframe 里的导航点击通过 postMessage 交给顶层，继续叠新 iframe
 *   - 最多保留 4 层，超出就从最旧的一层回收，避免内存无限涨
 *   - 浏览器后退：撤销最上面一层
 *
 * 这不是「真 SPA」，但能在不改各页面内部逻辑的前提下做到：切换不中断、切回来还在。
 */
(function () {
  'use strict';
  if (window.__navStackLoaded) return;
  window.__navStackLoaded = true;

  var isTop = window.top === window.self;
  var MAX_FRAMES = 4;
  // 栈底 = 当前这个真实页面；导航回它时把叠加的 iframe 全撤掉
  var BASE_ROUTE = (function () {
    var p = location.pathname.replace(/\/index\.html$/, '/');
    return (p || '/') + location.search;
  })();
  var FRAME_ATTR = 'data-nav-frame';

  function routeOf(href) {
    try {
      var u = new URL(href, location.href);
      var p = u.pathname.replace(/\/index\.html$/, '/');
      return (p || '/') + u.search;
    } catch (e) {
      return null;
    }
  }

  function frames() {
    return Array.prototype.slice.call(document.querySelectorAll('iframe[' + FRAME_ATTR + ']'));
  }

  function topFrame() {
    var f = frames();
    return f.length ? f[f.length - 1] : null;
  }

  function closeTop() {
    var f = topFrame();
    if (!f) return false;
    f.remove();
    return true;
  }

  /* ---------------- iframe 里：把导航请求交给顶层 ---------------- */
  if (!isTop) {
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[data-nav]') : null;
      if (!a) return;
      e.preventDefault();
      var href = a.getAttribute('href');
      if (!href) return;
      try { window.top.postMessage({ __navStack: 'push', href: href }, location.origin); } catch (err) { location.href = href; }
    }, true);
    // 让顶层知道 iframe 里滚到哪儿、以及运行状态（可选）
    window.addEventListener('message', function () {});
    return;
  }

  /* ---------------- 顶层：维护 iframe 栈 ---------------- */
  function openHref(href, opts) {
    var route = routeOf(href);
    if (!route) return false;
    // 回到栈底页面：撤掉所有叠加层
    if (route === BASE_ROUTE) {
      frames().forEach(function (f) { f.remove(); });
      return true;
    }
    var stack = frames();
    var idx = -1;
    for (var i = 0; i < stack.length; i++) {
      if (stack[i].getAttribute(FRAME_ATTR) === route) idx = i;
    }
    if (idx >= 0) {
      // 目标页已在栈里：把它上面的层撤掉，再做最上面一层（保留它的运行状态）
      stack.slice(idx + 1).forEach(function (f) { f.remove(); });
      return true;
    }
    var f = document.createElement('iframe');
    f.setAttribute(FRAME_ATTR, route);
    f.src = href;
    f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:#0b0b0f;z-index:' + (9000 + frames().length);
    document.body.appendChild(f);
    if (!opts || !opts.silentHistory) {
      try { history.pushState({ navStack: frames().length }, '', href); } catch (e) {}
    }
    while (frames().length > MAX_FRAMES) {
      var old = frames()[0];
      old.remove();
    }
    return true;
  }

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-nav]') : null;
    if (!a) return;
    e.preventDefault();
    var href = a.getAttribute('href');
    if (!href) return;
    openHref(href);
  }, true);

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data || {};
    if (d.__navStack === 'push' && d.href) openHref(d.href);
  });

  window.addEventListener('popstate', function () {
    // 后退：撤掉最上面一层；如果撤完只剩一层，说明回到最初页面
    if (frames().length) closeTop();
  });

  // 暴露给调试
  window.__navStack = { frames: frames, open: openHref, close: closeTop };
})();
