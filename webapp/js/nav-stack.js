/**
 * nav-stack.js —— 零刷新导航（真·单页切换）
 *
 * 之前是整页跳转（正在跑的请求被销毁），再之前试过叠 iframe（能续跑但体验别扭）。
 * 现在改成文档不换、只换内容：
 *   1. 拦掉导航点击，fetch 目标页面
 *   2. 用 DOMParser 解析，把 body 内容和页面私有 <style> 换进来
 *   3. 按顺序重新执行该页的脚本（共享的 shim 只加载一次，不重复跑）
 *   4. history.pushState 更新地址，浏览器后退也能用
 *
 * 顶层文档从头到尾没被卸载，所以模型请求、出图队列、表单状态都不会丢。
 */
(function () {
  'use strict';
  if (window.__spaBoot) return;
  window.__spaBoot = String(Date.now());

  var GLOBAL_SCRIPTS = [
    'shim-base.js', 'zip.js', 'lib-bundle.js', 'shim-core.js', 'shim-data.js',
    'shim-gallery.js', 'shim-workflow.js', 'nav-stack.js'
  ];
  var loadedPageScripts = [];

  // ---- 性能相关：源码缓存 + 旧节点回收 ----
  var spaScriptCache = Object.create(null);   // src -> 源码
  var spaHtmlCache = Object.create(null);     // url -> { html, at }
  var HTML_TTL = 30000;
  var SPA_MAX_SCRIPTS = 40;

  function recallHtml(url) {
    var hit = spaHtmlCache[url];
    if (hit && Date.now() - hit.at < HTML_TTL) return hit.html;
    return null;
  }
  function keepHtml(url, html) {
    spaHtmlCache[url] = { html: html, at: Date.now() };
  }
  /** 把上一次导航注入的页面脚本节点摘掉，避免 DOM 里越堆越多 */
  function dropOldScripts() {
    var nodes = Array.prototype.slice.call(document.querySelectorAll('script[data-spa-script]'));
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
    }
  }
  function markScript(el) {
    el.setAttribute('data-spa-script', '1');
    return el;
  }
  function countSpaScripts() {
    return document.querySelectorAll('script[data-spa-script]').length;
  }
  window.__spaStats = function () {
    return { d: 0, cachedHtml: Object.keys(spaHtmlCache).length, cachedSrc: Object.keys(spaScriptCache).length, liveScripts: countSpaScripts() };
  };


  // ---- 页面实例缓存：第二次访问直接把原来的 DOM 装回去 ----
  // 为什么这么做：每次导航都重跑页面脚本会重复绑定事件、重复请求接口，
  // 用得越久越卡；缓存 DOM 后回访等于零成本。
  var pageCache = Object.create(null);   // route -> { nodes:[], title, styles:[] }
  var CACHE_MAX = 6;
  var cacheOrder = [];

  function routeKey() {
    return location.pathname + location.search;
  }

  function saveCurrentPage() {
    var key = routeKey();
    var nodes = [];
    for (var i = 0; i < document.body.childNodes.length; i++) {
      var n = document.body.childNodes[i];
      if (n.nodeType === 1 && n.tagName === 'SCRIPT') continue;
      nodes.push(n);
    }
    if (!nodes.length) return;
    pageCache[key] = { nodes: nodes, title: document.title, styles: Array.prototype.slice.call(document.querySelectorAll('style[data-spa-page]')) };
    if (cacheOrder.indexOf(key) < 0) cacheOrder.push(key);
    while (cacheOrder.length > CACHE_MAX) {
      var old = cacheOrder.shift();
      delete pageCache[old];
    }
  }

  function restorePage(key) {
    var hit = pageCache[key];
    if (!hit) return false;
    dropOldScripts();
    document.body.innerHTML = '';
    for (var i = 0; i < hit.nodes.length; i++) document.body.appendChild(hit.nodes[i]);
    document.title = hit.title || document.title;
    return true;
  }

  // ---- 空闲预取：首屏之后把常用页面提前拉进缓存，切换时就不用等网络 ----
  var prefetchRoutes = ['/agent', '/', '/gallery', '/recipes', '/workflow', '/artists', '/inspire', '/vocab', '/inspect', '/stats', '/about', '/method', '/docs', '/io', '/backends'];
  function prefetch() {
    prefetchRoutes.forEach(function (route) {
      if (pageCache[route] || spaHtmlCache[route]) return;
      fetch(route, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.text() : ''; })
        .then(function (html) {
          if (!html) return;
          keepHtml(route, html);
          var doc = new DOMParser().parseFromString(html, 'text/html');
          Array.prototype.slice.call(doc.querySelectorAll('script[src]')).forEach(function (el) {
            var src = el.getAttribute('src');
            if (!src || isGlobal(src) || spaScriptCache[src]) return;
            fetch(src, { credentials: 'same-origin' })
              .then(function (r) { return r.text(); })
              .then(function (code) { if (code) spaScriptCache[src] = code; })
              .catch(function () {});
          });
        })
        .catch(function () {});
    });
  }
  function isGlobal(src) {
    return GLOBAL_SCRIPTS.some(function (g) { return src.indexOf(g) >= 0; });
  }

  function currentScripts() {
    return Array.prototype.slice.call(document.querySelectorAll('script[src]')).map(function (s) {
      return s.getAttribute('src');
    });
  }

  /* ---------------- 进度条 ---------------- */
  var bar = null;
  function progress(on) {
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'spaBar';
      bar.style.cssText = 'position:fixed;left:0;top:0;height:2px;width:0;background:linear-gradient(90deg,#e8bd77,#d8a95f);z-index:99999;transition:width .18s,opacity .25s;opacity:0';
      document.body.appendChild(bar);
    }
    if (on) { bar.style.opacity = '1'; bar.style.width = '35%'; }
    else { bar.style.width = '100%'; setTimeout(function () { bar.style.opacity = '0'; bar.style.width = '0'; }, 180); }
  }

  // 页面脚本统一包一层 IIFE 再执行：不然反复导航会让顶层的 const/let 重复声明直接报错
  function wrapIIFE(code) {
    return '(function(){\n' + code + '\n})();';
  }

  /** 共享 shim 只加载一次；新页面需要的、但还没在文档里的，按需补上 */
  function scriptName(src) {
    return String(src || '').split('?')[0].split('/').pop();
  }
  function hasScript(src) {
    var name = scriptName(src);
    return Array.prototype.slice.call(document.querySelectorAll('script[src]')).some(function (el) {
      return (el.getAttribute('src') || '').indexOf(name) >= 0;
    });
  }

  /**
   * 按页面里的原始顺序执行脚本：
   *   - 共享 shim：没加载过就正常加载（它们之间有依赖顺序，不能提前跑）
   *   - 页面脚本：取源码包一层 IIFE 再执行，避免顶层 const/let 重复声明
   */
  function runScripts(scripts) {
    return scripts.reduce(function (p, s) {
      return p.then(function () {
        if (s.src) {
          if (isGlobal(s.src)) {
            if (hasScript(s.src)) return null;
            return new Promise(function (resolve) {
              var el = document.createElement('script');
              el.src = s.src;
              el.onload = el.onerror = function () { resolve(); };
              document.body.appendChild(el);
              setTimeout(resolve, 2500);
            });
          }
          var cached = spaScriptCache[s.src];
          var load = cached ? Promise.resolve(cached) : fetch(s.src, { credentials: 'same-origin' })
            .then(function (r) { return r.text(); })
            .catch(function () { return ''; })
            .then(function (code) { if (code) spaScriptCache[s.src] = code; return code; });
          return load.then(function (code) {
            if (!code) return;
            var el = markScript(document.createElement('script'));
            el.textContent = '(function(){\n' + code + '\n})();';
            document.body.appendChild(el);
          });
        }
        if (!s.text) return null;
        var inline = markScript(document.createElement('script'));
        inline.textContent = '(function(){\n' + s.text + '\n})();';
        document.body.appendChild(inline);
        return null;
      });
    }, Promise.resolve());
  }

  function navigate(href, opts) {
    var url = new URL(href, location.href);
    if (url.origin !== location.origin) { location.href = href; return; }
    if (url.pathname === location.pathname && url.search === location.search) return Promise.resolve();

    progress(true);
    // 回访：直接装回缓存的 DOM（不重跑脚本、不重新请求）
    if (pageCache[url.href] || pageCache[url.pathname + url.search]) {
      var keyHit = pageCache[url.href] ? url.href : (url.pathname + url.search);
      saveCurrentPage();
      restorePage(keyHit);
      if (!opts || !opts.replace) { try { history.pushState({ spa: 1 }, '', url.href); } catch (e) {} }
      progress(false);
      return Promise.resolve();
    }
    saveCurrentPage();
    dropOldScripts();
    var cachedHtml = recallHtml(url.href);
    var pageFetch = cachedHtml ? Promise.resolve(cachedHtml) : fetch(url.href, { credentials: 'same-origin' })
      .then(function (r) {
        if (typeof r === 'string') return r;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text().then(function (t) { keepHtml(url.href, t); return t; });
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');

        // 1) 页面私有样式：换掉上一页的
        Array.prototype.slice.call(document.querySelectorAll('style[data-spa-page]')).forEach(function (el) { el.remove(); });
        Array.prototype.slice.call(doc.querySelectorAll('style')).forEach(function (el) {
          var copy = document.createElement('style');
          copy.setAttribute('data-spa-page', '1');
          copy.textContent = el.textContent;
          document.head.appendChild(copy);
        });

        // 2) 收集脚本（按页面出现顺序），并从要插入的 HTML 里剔除
        // 脚本可能在 head 也可能在 body，按文档顺序全收
        var allScripts = Array.prototype.slice.call(doc.querySelectorAll('script'));
        var scripts = allScripts.map(function (s) {
          return { src: s.getAttribute('src') || '', text: s.getAttribute('src') ? '' : (s.textContent || '') };
        });
        allScripts.forEach(function (s) { s.remove(); });

        // 3) 换 body 属性 + 内容
        Array.prototype.slice.call(document.body.attributes).forEach(function (a) { document.body.removeAttribute(a.name); });
        Array.prototype.slice.call(doc.body.attributes).forEach(function (a) { document.body.setAttribute(a.name, a.value); });
        document.body.innerHTML = doc.body.innerHTML;
        document.title = doc.title;

        // 4) 更新地址
        if (!opts || !opts.replace) {
          try { history.pushState({ spa: 1 }, '', url.href); } catch (e) {}
        }

        // 5) 执行脚本：全局 shim 跳过，页面脚本全部重跑
        loadedPageScripts = scripts.filter(function (s) { return s.src && !isGlobal(s.src); }).map(function (s) { return s.src; });
        return runScripts(scripts).then(function () {
          loadedPageScripts = scripts.filter(function (s) { return s.src; }).map(function (s) { return s.src; });
          progress(false);
        });
      })
      .catch(function (e) {
        progress(false);
        console.warn('[spa] 切换失败，退回整页跳转：', e && e.message);
        location.href = href;
      });
  }

  // 拦截导航点击
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-nav]') : null;
    if (!a) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;
    e.preventDefault();
    var href = a.getAttribute('href');
    if (href) navigate(href);
  }, true);

  window.addEventListener('popstate', function () {
    navigate(location.href, { replace: true });
  });

  if (window.requestIdleCallback) requestIdleCallback(prefetch, { timeout: 2500 });
  else setTimeout(prefetch, 1500);

  window.__spa = { navigate: navigate, boot: window.__spaBoot };
})();
