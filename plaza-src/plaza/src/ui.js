// 前端页面：全部内联在一个响应里（CSS / JS 都内嵌）

const CSS = `
:root{
  --bg:#09090c; --panel:#14141a; --panel-2:#191920; --line:#23232c; --line-2:#2e2e3a;
  --text:#eae8e4; --muted:#8b8b96; --dim:#5d5d69;
  --gold:#d8a95f; --gold-dim:#a8813f; --gold-soft:rgba(216,169,95,.12);
  --red:#e0705e; --green:#6fbf8b; --radius:14px;
  --shadow:0 18px 40px -18px rgba(0,0,0,.9);
}
*{box-sizing:border-box;margin:0;padding:0}
[hidden]{display:none !important}
html,body{height:100%}
body.embedded .brand{display:none}
body.embedded .topbar{position:sticky;top:0;z-index:9}
body{min-height:100%}
body{
  background:
    radial-gradient(900px 520px at 84% -10%, rgba(216,169,95,.08), transparent 62%),
    radial-gradient(720px 460px at 2% 104%, rgba(110,140,200,.06), transparent 60%),
    var(--bg);
  color:var(--text);
  font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
  overflow-x:hidden;
}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer;border:none;background:none}
a{color:inherit;text-decoration:none}
::-webkit-scrollbar{width:9px;height:9px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:#2a2a34;border-radius:9px;border:2px solid transparent;background-clip:content-box}
::-webkit-scrollbar-thumb:hover{background:#3a3a48;background-clip:content-box}

/* ---------- 顶栏 ---------- */
.topbar{
  position:sticky;top:0;z-index:30;display:flex;align-items:center;gap:18px;
  height:62px;padding:0 20px;border-bottom:1px solid var(--line);
  background:rgba(9,9,12,.82);backdrop-filter:blur(12px);
}
.brand{display:flex;align-items:center;gap:11px;flex:0 0 auto}
.brand-mark{
  width:34px;height:34px;border-radius:9px;display:grid;place-items:center;
  background:linear-gradient(150deg,#e8c07a,#b8893f);color:#1a1305;
  font-weight:800;font-size:15px;letter-spacing:.5px;
  box-shadow:0 4px 14px -4px rgba(216,169,95,.5);
}
.brand-text h1{font:600 15px/1.2 "Songti SC","Noto Serif SC",Georgia,serif;letter-spacing:.4px}
.brand-text p{font-size:11px;color:var(--dim);letter-spacing:.6px}
.tabs{display:flex;gap:4px;padding:3px;border:1px solid var(--line);border-radius:999px;background:#101016;margin-left:6px}
.tabs button{
  padding:5px 14px;border-radius:999px;font-size:12.5px;color:var(--muted);
  transition:.16s;white-space:nowrap;
}
.tabs button:hover{color:var(--text)}
.tabs button.on{background:var(--gold-soft);color:var(--gold);box-shadow:inset 0 0 0 1px rgba(216,169,95,.28)}
.top-right{margin-left:auto;display:flex;align-items:center;gap:10px}
.whoami{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);max-width:180px}
.whoami img{width:26px;height:26px;border-radius:50%;border:1px solid var(--line-2);object-fit:cover}
.whoami span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  height:34px;padding:0 15px;border-radius:9px;font-size:13px;font-weight:500;
  border:1px solid var(--line-2);color:var(--text);background:#17171e;transition:.16s;
}
.btn:hover{border-color:#3b3b49;background:#1d1d26}
.btn.gold{
  background:linear-gradient(160deg,#e0b471,#c1924a);color:#1c1406;border-color:#e0b471;
  font-weight:600;box-shadow:0 6px 18px -10px rgba(216,169,95,.9);
}
.btn.gold:hover{filter:brightness(1.05)}
.btn.ghost{background:transparent}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn.sm{height:30px;padding:0 12px;font-size:12.5px}

/* ---------- 列表 ---------- */
.wrap{max-width:1180px;margin:0 auto;padding:26px 20px 80px}
.page-hd{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:20px;flex-wrap:wrap}
.page-hd h2{font:600 22px/1.3 "Songti SC","Noto Serif SC",Georgia,serif;letter-spacing:.6px}
.page-hd p{color:var(--dim);font-size:12.5px;margin-top:4px}
.grid{columns:3;column-gap:16px}
@media (max-width:1080px){.grid{columns:2}}
@media (max-width:660px){.grid{columns:1}}
.card{
  break-inside:avoid;-webkit-column-break-inside:avoid;page-break-inside:avoid;
  display:inline-block;width:100%;margin:0 0 16px;
  background:linear-gradient(180deg,var(--panel-2),var(--panel));
  border:1px solid var(--line);border-radius:var(--radius);
  padding:14px 15px 12px;box-shadow:var(--shadow);
  transition:border-color .18s,transform .18s;
}
.card:hover{border-color:#34343f}
.card-hd{display:flex;align-items:center;gap:9px}
.ava{width:30px;height:30px;border-radius:50%;object-fit:cover;border:1px solid var(--line-2);background:#1b1b22}
.who{display:flex;flex-direction:column;min-width:0}
.uname{font-size:12.5px;font-weight:600;color:#dcd9d3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.time{font-size:11px;color:var(--dim)}
.kind{
  margin-left:auto;flex:0 0 auto;font-size:11px;padding:2px 9px;border-radius:999px;
  border:1px solid var(--line-2);color:var(--muted);
}
.kind.recipe{color:var(--gold);border-color:rgba(216,169,95,.3);background:var(--gold-soft)}
.kind.image{color:#8fb4e8;border-color:rgba(120,160,220,.28);background:rgba(120,160,220,.1)}
.ttl{font-size:14.5px;font-weight:600;line-height:1.5;margin:11px 0 9px;color:#f1eee8;word-break:break-word}
.block{margin:9px 0}
.blabel{font-size:10.5px;letter-spacing:1.2px;text-transform:uppercase;color:var(--dim);margin-bottom:5px}
.pcode{
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.62;
  color:#d5cfc4;background:#0d0d12;border:1px solid var(--line);border-radius:9px;
  padding:9px 11px;max-height:190px;overflow:auto;white-space:pre-wrap;word-break:break-word;
}
.pcode.neg{color:#c9b0a8}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:9px 0 2px}
.chip{
  font-size:11.5px;padding:2px 9px;border-radius:999px;color:#cfc3ad;
  background:#1c1a17;border:1px solid #2e2a22;
}
.chip.model{color:#9fd3b4;background:rgba(111,191,139,.08);border-color:rgba(111,191,139,.22)}
.note{font-size:12.5px;color:var(--muted);margin-top:9px;white-space:pre-wrap;word-break:break-word}
.thumb{
  display:block;width:100%;border-radius:10px;margin-top:10px;cursor:zoom-in;
  border:1px solid var(--line);background:#0c0c11;max-height:520px;object-fit:cover;
}
.card-ft{display:flex;align-items:center;gap:6px;margin-top:12px;padding-top:10px;border-top:1px solid #1f1f27}
.act{
  display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:8px;
  font-size:12px;color:var(--muted);transition:.15s;
}
.act:hover{background:#1e1e26;color:var(--text)}
.act.on{color:var(--red)}
.act.del{margin-left:auto;color:var(--dim)}
.act.del:hover{color:var(--red);background:rgba(224,112,94,.1)}
.empty,.loading{
  text-align:center;color:var(--dim);font-size:13px;padding:50px 12px;
}
.empty b{display:block;color:var(--muted);font-size:14px;margin-bottom:6px;font-weight:500}
.sentinel{height:64px;display:grid;place-items:center;color:var(--dim);font-size:12px}

/* ---------- 弹窗 ---------- */
.modal{
  position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;
  padding:20px;background:rgba(4,4,7,.72);backdrop-filter:blur(6px);
}
.sheet{
  width:min(620px,100%);max-height:calc(100vh - 40px);overflow:auto;
  background:linear-gradient(180deg,#191920,#121218);border:1px solid var(--line-2);
  border-radius:16px;box-shadow:0 30px 80px -30px #000;padding:20px 20px 18px;
}
.sheet-hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}
.sheet-hd h3{font:600 17px/1.3 "Songti SC","Noto Serif SC",Georgia,serif;letter-spacing:.5px}
.x{width:30px;height:30px;border-radius:8px;color:var(--muted);font-size:18px;line-height:1}
.x:hover{background:#22222b;color:var(--text)}
.seg{display:flex;gap:4px;padding:3px;border:1px solid var(--line);border-radius:10px;background:#0f0f14;margin-bottom:16px}
.seg button{flex:1;height:32px;border-radius:7px;font-size:13px;color:var(--muted)}
.seg button.on{background:var(--gold-soft);color:var(--gold);box-shadow:inset 0 0 0 1px rgba(216,169,95,.25)}
.field{margin-bottom:13px}
.field label{display:block;font-size:12px;color:var(--muted);margin-bottom:6px}
.field .hint{font-size:11px;color:var(--dim);margin-top:5px}
.inp,textarea.inp{
  width:100%;height:38px;padding:0 12px;border-radius:9px;
  background:#0d0d12;border:1px solid var(--line-2);color:var(--text);
  outline:none;transition:.16s;
}
textarea.inp{height:auto;min-height:86px;padding:10px 12px;resize:vertical;line-height:1.6;font-size:13px}
.inp:focus,textarea.inp:focus{border-color:var(--gold-dim);box-shadow:0 0 0 3px rgba(216,169,95,.1)}
.inp::placeholder,textarea.inp::placeholder{color:#4d4d59}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:560px){.row{grid-template-columns:1fr}}
.drop{
  border:1px dashed #35353f;border-radius:12px;padding:22px 14px;text-align:center;
  color:var(--dim);font-size:12.5px;background:#0d0d12;transition:.16s;cursor:pointer;
}
.drop:hover,.drop.over{border-color:var(--gold-dim);color:var(--muted);background:rgba(216,169,95,.05)}
.drop b{display:block;color:var(--muted);font-size:13px;margin-bottom:4px;font-weight:500}
.preview{position:relative;margin-top:10px}
.preview img{width:100%;max-height:260px;object-fit:contain;border-radius:10px;border:1px solid var(--line);background:#0b0b0f}
.preview .rm{
  position:absolute;top:8px;right:8px;width:26px;height:26px;border-radius:7px;
  background:rgba(10,10,14,.8);border:1px solid var(--line-2);color:var(--muted);font-size:15px;line-height:1;
}
.preview .rm:hover{color:var(--red)}
.sheet-ft{display:flex;justify-content:flex-end;gap:10px;margin-top:18px;padding-top:14px;border-top:1px solid #20202a}

/* ---------- 登录 / 拒绝页 ---------- */
.center{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px 20px;gap:22px}
.badge-logo{
  width:56px;height:56px;border-radius:15px;display:grid;place-items:center;
  background:linear-gradient(150deg,#e8c07a,#b8893f);color:#1a1305;font-weight:800;font-size:22px;
  box-shadow:0 10px 30px -10px rgba(216,169,95,.7);
}
.panel{
  width:min(420px,100%);background:linear-gradient(180deg,var(--panel-2),var(--panel));
  border:1px solid var(--line);border-radius:16px;padding:26px 24px;box-shadow:var(--shadow);
  text-align:center;
}
.panel h2{font:600 19px/1.35 "Songti SC","Noto Serif SC",Georgia,serif;margin-bottom:8px;letter-spacing:.5px}
.panel p{font-size:13px;color:var(--muted);line-height:1.75}
.panel .btn{width:100%;height:42px;margin-top:18px;font-size:14px}
.panel .btn.ghost{margin-top:0;height:38px;font-size:13px;color:var(--muted)}
.divider{display:flex;align-items:center;gap:10px;margin:16px 0 12px;color:var(--dim);font-size:11.5px;letter-spacing:.5px}
.divider::before,.divider::after{content:"";flex:1;height:1px;background:var(--line)}
.panel .foot{font-size:11.5px;color:var(--dim);margin-top:14px}
.discord-mark{width:18px;height:18px;fill:currentColor}
.deny-reason{
  margin-top:16px;padding:12px 14px;border-radius:10px;font-size:12.5px;text-align:left;
  background:rgba(224,112,94,.08);border:1px solid rgba(224,112,94,.22);color:#e0a397;line-height:1.7;
}
.deny-reason b{color:#e9b6ac}

/* ---------- toast / 大图 ---------- */
#toast{
  position:fixed;left:50%;bottom:34px;transform:translate(-50%,14px);z-index:90;
  padding:9px 18px;border-radius:10px;font-size:13px;background:#1d1d26;
  border:1px solid var(--line-2);color:var(--text);box-shadow:0 16px 40px -16px #000;
  opacity:0;pointer-events:none;transition:.22s;max-width:86vw;text-align:center;
}
#toast.show{opacity:1;transform:translate(-50%,0)}
#toast.err{border-color:rgba(224,112,94,.45);color:#f0b4a8;background:#231619}
.lightbox{position:fixed;inset:0;z-index:80;background:rgba(3,3,6,.92);display:grid;place-items:center;padding:24px;cursor:zoom-out}
.lightbox img{max-width:100%;max-height:100%;border-radius:8px;box-shadow:0 30px 80px -20px #000}

/* ---------- 移动端 ---------- */
@media (max-width:760px){
  .topbar{flex-wrap:wrap;height:auto;padding:10px 14px 9px;gap:9px}
@media (max-width:760px){body.embedded .brand{display:none}body.embedded .topbar{padding:8px 12px;gap:8px}}
  .brand{flex:1 1 auto;min-width:0}
  .brand-mark{width:30px;height:30px;font-size:13px}
  .brand-text h1{font-size:14px}
  .brand-text p{display:none}
  .top-right{gap:7px}
  .whoami{max-width:84px}
  .whoami span{font-size:12px}
  .whoami img{width:24px;height:24px}
  .btn.sm{height:32px;padding:0 11px;font-size:12.5px}
  .tabs{order:3;flex:1 1 100%;margin-left:0;justify-content:space-between}
  .tabs button{flex:1;padding:6px 0;text-align:center;font-size:13px}
  .wrap{padding:18px 14px 56px}
  .page-hd{margin-bottom:14px}
  .page-hd h2{font-size:18px}
  .page-hd p{font-size:12px}
  #count{display:none}
  .card{padding:13px 13px 11px;margin-bottom:13px}
  .ttl{font-size:14px}
  .pcode{font-size:11.5px;max-height:160px}
  .modal{padding:10px;align-items:flex-start;overflow:auto}
  .sheet{max-height:none;margin:auto 0;padding:16px;border-radius:14px}
  .sheet-hd h3{font-size:16px}
  .seg button{font-size:12.5px}
  .sheet-ft{position:sticky;bottom:0;background:linear-gradient(180deg,rgba(18,18,24,0),#121218 40%);padding-top:12px;margin-top:14px}
  .panel{padding:22px 18px}
}
@media (max-height:520px){
  .sheet{max-height:none;margin:0}
  .center{justify-content:flex-start;padding-top:24px}
}
`;

const ICON_DISCORD = `<svg class="discord-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.36.72a14.6 14.6 0 0 1 4.3 1.4 15.6 15.6 0 0 0-4.6-1.44 17.4 17.4 0 0 0-3.48 0A15.6 15.6 0 0 0 6.66 5.1a14.6 14.6 0 0 1 4.3-1.4L10.6 3a19.8 19.8 0 0 0-4.9 1.4C2.7 9 2 13.5 2.3 17.9a19.9 19.9 0 0 0 6 3l1.2-1.7a12.9 12.9 0 0 1-1.9-.9l.46-.36a14.2 14.2 0 0 0 12 0l.46.36a12.9 12.9 0 0 1-1.9.9l1.2 1.7a19.9 19.9 0 0 0 6-3c.36-5.1-.6-9.6-3.5-13.5ZM8.9 15.3c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm6.2 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z"/></svg>`;

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#d8a95f"/><text x="32" y="44" font-family="Georgia,serif" font-size="34" font-weight="bold" text-anchor="middle" fill="#1a1305">广</text></svg>'
  );

function shell({ title, body, script, user }) {
  const userJson = JSON.stringify(user || null).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#09090c">
<meta name="description" content="分享画师串配方与生成作品的广场">
<title>${title}</title>
<link rel="icon" href="${FAVICON}">
<style>${CSS}</style>
</head>
<body>
${body}
<div id="toast" role="status" aria-live="polite"></div>
<script>window.__USER__ = ${userJson};</script>
<script>${script || ""}</script>
</body>
</html>`;
}

export function loginPage() {
  return shell({
    title: "登录 · 广场",
    user: null,
    script: "",
    body: `
<div class="center">
  <div class="badge-logo">广</div>
  <div class="panel">
    <h2>画师串广场</h2>
    <p>这里只对指定 Discord 服务器成员开放。<br>登录后即可浏览、发帖和点赞。</p>
    <a class="btn gold" href="/auth/discord">${ICON_DISCORD}<span>用 Discord 登录</span></a>
    <div class="divider"><span>或继续使用</span></div>
    <a class="btn ghost" href="/">先随便逛逛（只看不发）</a>
    <div class="foot">仅读取你的用户名、头像和在指定服务器里的成员信息</div>
  </div>
</div>`,
  });
}

const DENY_TEXT = {
  not_in_guild: {
    title: "你不在指定服务器里",
    text: "当前 Discord 账号没有加入本站开放的服务器，所以暂时无法进入。加入后重新登录即可。",
  },
  no_role: {
    title: "缺少访问身份组",
    text: "你在服务器里，但还没有获得所需的身份组。请联系管理员开通，或在自己身上确认身份组后再试一次。",
  },
  pending_verification: {
    title: "还没完成服务器验证",
    text: "你已经在服务器里，但还没通过成员筛选（问卷或规则确认）。去 Discord 里把验证做完，再回来登录一次。",
  },
  cancelled: {
    title: "已取消授权",
    text: "你在 Discord 页面点了取消。想进来的话重新授权一次就好。",
  },
  state_mismatch: {
    title: "登录状态已过期",
    text: "授权请求与本地记录不匹配（可能是页面停留太久）。请重新点一次登录。",
  },
  server_misconfigured: {
    title: "站点还没配置好",
    text: "管理员尚未填写服务器 ID，暂时无法校验成员身份。",
  },
  member_check_failed: {
    title: "成员校验失败",
    text: "读取你在服务器里的成员信息时出错了，可能是授权已过期或 Discord 接口限流。请重新登录一次。",
  },
  oauth_failed: {
    title: "授权失败",
    text: "与 Discord 通信时出现问题，请稍后重试。",
  },
};

export function deniedPage(reason) {
  const info = DENY_TEXT[reason] || DENY_TEXT.oauth_failed;
  return shell({
    title: info.title + " · 广场",
    user: null,
    script: "",
    body: `
<div class="center">
  <div class="badge-logo">广</div>
  <div class="panel">
    <h2>${info.title}</h2>
    <p>${info.text}</p>
    <div class="deny-reason"><b>提示：</b>需要用<b>已加入该服务器</b>的 Discord 账号登录；如果刚刚加入，请重新登录刷新成员信息。</div>
    <a class="btn gold" href="/auth/discord">${ICON_DISCORD}<span>重新用 Discord 登录</span></a>
    <div class="foot"><a href="/login">返回登录页</a></div>
  </div>
</div>`,
  });
}

export function homePage(user) {
  const whoami = user
    ? `<div class="whoami"><img src="${user.avatar}" alt=""><span>${user.name.replace(/[<>&"]/g, "")}</span></div>
       <button class="btn ghost sm" id="logout-btn">退出</button>`
    : `<a class="btn ghost sm" href="/login">登录</a>`;

  const postBtn = user
    ? `<button class="btn gold sm" id="new-post">＋ 发帖</button>`
    : `<a class="btn gold sm" href="/login">登录后发帖</a>`;

  return shell({
    title: "广场 · 画师串配方与作品",
    user,
    script: CLIENT_JS,
    body: `
<header class="topbar">
  <a class="brand" href="/">
    <div class="brand-mark">广</div>
    <div class="brand-text"><h1>广场</h1><p>画师串 · 配方 · 作品</p></div>
  </a>
  <nav class="tabs" id="tabs">
    <button data-type="all" class="on">全部</button>
    <button data-type="recipe">配方</button>
    <button data-type="image">图片</button>
  </nav>
  <div class="top-right">
    ${whoami}
    ${postBtn}
  </div>
</header>

<main class="wrap">
  <div class="page-hd">
    <div>
      <h2>大家的配方与作品</h2>
      <p>把好用的画师串贴出来，顺手附上前后的对比图。</p>
    </div>
    <div id="count" style="font-size:12px;color:var(--dim)"></div>
  </div>
  <div class="grid" id="grid"></div>
  <div class="empty" id="empty" hidden><b>这里还很安静</b>成为第一个发帖的人吧。</div>
  <div class="sentinel" id="sentinel" hidden>加载中…</div>
</main>

<div class="modal" id="composer" hidden>
  <form class="sheet" id="composer-form">
    <div class="sheet-hd">
      <h3>发一条内容</h3>
      <button type="button" class="x" id="close-composer" aria-label="关闭">×</button>
    </div>
    <div class="seg" id="type-seg">
      <button type="button" data-t="recipe" class="on">画师串配方</button>
      <button type="button" data-t="image">生成图片</button>
    </div>

    <div class="field">
      <label for="f-title">标题</label>
      <input class="inp" id="f-title" maxlength="120" placeholder="一句话说清这条配方/这张图的特点">
    </div>

    <div id="recipe-fields">
      <div class="field">
        <label for="f-prompt">正向提示词 <span style="color:var(--red)">*</span></label>
        <textarea class="inp" id="f-prompt" maxlength="4000" placeholder="1girl, solo, ..."></textarea>
      </div>
      <div class="field">
        <label for="f-negative">负向提示词</label>
        <textarea class="inp" id="f-negative" maxlength="2000" placeholder="lowres, bad anatomy, ..."></textarea>
      </div>
      <div class="row">
        <div class="field">
          <label for="f-artists">画师标签</label>
          <input class="inp" id="f-artists" maxlength="1000" placeholder="artist:xxx, artist:yyy">
        </div>
        <div class="field">
          <label for="f-model">模型</label>
          <input class="inp" id="f-model" maxlength="60" placeholder="例如 NAI V4 / V4.5">
        </div>
      </div>
      <div class="field">
        <label for="f-note">备注</label>
        <input class="inp" id="f-note" maxlength="1000" placeholder="权重、叠法、踩过的坑…">
      </div>
    </div>

    <div id="image-fields" hidden>
      <div class="field">
        <label>图片 <span style="color:var(--red)">*</span></label>
        <div class="drop" id="drop">
          <b>点击选择，或把图片拖进来</b>
          PNG / JPEG / WebP，最大 8MB
        </div>
        <input type="file" id="f-file" accept="image/png,image/jpeg,image/webp" hidden>
        <div class="preview" id="preview" hidden>
          <img id="preview-img" alt="预览">
          <button type="button" class="rm" id="remove-file" aria-label="移除">×</button>
        </div>
      </div>
      <div class="field">
        <label for="f-content">说明</label>
        <textarea class="inp" id="f-content" maxlength="1000" placeholder="用了什么配方、参数、工具"></textarea>
      </div>
    </div>

    <div class="sheet-ft">
      <button type="button" class="btn" id="cancel-composer">取消</button>
      <button type="submit" class="btn gold" id="submit-post">发布</button>
    </div>
  </form>
</div>`,
  });
}

const CLIENT_JS = String.raw`
(function () {
  // 被 studio 以 iframe 嵌入时，收起品牌区，只留筛选与登录状态
  try {
    if (new URLSearchParams(location.search).has('embed')) {
      document.body.classList.add('embedded');
      // Discord 授权页禁止被 iframe 嵌套，嵌入模式下登录必须开新窗口
      document.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a[href="/login"], a[href="/auth/discord"]');
        if (a) { e.preventDefault(); window.open(a.getAttribute('href'), '_blank', 'noopener'); }
      }, true);
    }
  } catch (e) {}
  var USER = window.__USER__ || null;
  var state = { type: 'all', page: 0, loading: false, done: false };
  var composerType = 'recipe';
  var pickedFile = null;

  var grid = document.getElementById('grid');
  var emptyEl = document.getElementById('empty');
  var sentinel = document.getElementById('sentinel');
  var countEl = document.getElementById('count');
  var toastEl = document.getElementById('toast');
  var toastTimer = null;
  var AVATAR_FALLBACK = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#1b1b22"/>' +
    '<circle cx="20" cy="15" r="7" fill="#3c3c4a"/><path d="M6 40c0-8 6.5-13 14-13s14 5 14 13z" fill="#3c3c4a"/></svg>'
  );

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg, isErr) {
    toastEl.textContent = msg;
    toastEl.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.className = ''; }, 2600);
  }

  function timeAgo(ts) {
    var diff = Date.now() - ts;
    if (!ts || diff < 0) return '刚刚';
    var m = Math.floor(diff / 60000);
    if (m < 1) return '刚刚';
    if (m < 60) return m + ' 分钟前';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' 小时前';
    var d = Math.floor(h / 24);
    if (d < 30) return d + ' 天前';
    var dt = new Date(ts);
    return dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2);
  }

  function splitArtists(s) {
    return String(s || '').split(/[,，;；\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
  }

  function cardHtml(p) {
    var head = '<header class="card-hd">' +
      '<img class="ava" src="' + esc(p.avatar || AVATAR_FALLBACK) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.src=\'' + AVATAR_FALLBACK + '\'">' +
      '<div class="who"><span class="uname">' + esc(p.username) + '</span><span class="time">' + timeAgo(p.createdAt) + '</span></div>' +
      '<span class="kind ' + (p.type === 'recipe' ? 'recipe' : 'image') + '">' + (p.type === 'recipe' ? '配方' : '图片') + '</span>' +
      '</header>';

    var inner = '';
    if (p.title) {
      inner += '<h3 class="ttl">' + esc(p.title) + '</h3>';
    }

    if (p.type === 'recipe') {
      if (p.prompt) {
        inner += '<div class="block"><div class="blabel">提示词</div><div class="pcode">' + esc(p.prompt) + '</div></div>';
      }
      if (p.negative) {
        inner += '<div class="block"><div class="blabel">负向</div><div class="pcode neg">' + esc(p.negative) + '</div></div>';
      }
      var arts = splitArtists(p.artists);
      if (arts.length) {
        inner += '<div class="chips">' + arts.map(function (a) { return '<span class="chip">' + esc(a) + '</span>'; }).join('') + '</div>';
      }
      if (p.model) {
        inner += '<div class="chips"><span class="chip model">' + esc(p.model) + '</span></div>';
      }
      if (p.note) inner += '<div class="note">' + esc(p.note) + '</div>';
    } else {
      if (p.imageUrl) {
        inner += '<img class="thumb" src="' + esc(p.imageUrl) + '" alt="' + esc(p.title || '作品') + '" loading="lazy">';
      }
      if (p.content) inner += '<div class="note">' + esc(p.content) + '</div>';
    }

    var mine = USER && String(p.userId) === String(USER.id);
    var foot = '<footer class="card-ft">' +
      '<button class="act' + (p.liked ? ' on' : '') + '" data-act="like" aria-pressed="' + (p.liked ? 'true' : 'false') + '">' +
        '<span class="heart">' + (p.liked ? '♥' : '♡') + '</span><span class="cnt">' + p.likes + '</span>' +
      '</button>' +
      (p.type === 'recipe' ? '<button class="act" data-act="copy">复制提示词</button>' : '') +
      (mine ? '<button class="act del" data-act="del">删除</button>' : '') +
      '</footer>';

    return '<article class="card" data-id="' + esc(p.id) + '">' + head + inner + foot + '</article>';
  }

  function updateCount(n) {
    countEl.textContent = n ? '共加载 ' + n + ' 条' : '';
  }

  function getPost(id) {
    return state.items.filter(function (x) { return x.id === id; })[0];
  }

  function load(append) {
    if (state.loading) return;
    if (append && state.done) return;
    state.loading = true;
    state.page = append ? state.page + 1 : 1;
    sentinel.hidden = false;
    sentinel.textContent = '加载中…';

    fetch('/api/posts?type=' + encodeURIComponent(state.type) + '&page=' + state.page, {
      headers: { 'Accept': 'application/json' },
      credentials: 'same-origin'
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        if (!res.ok || !res.data.ok) throw new Error(res.data.message || '加载失败');
        var posts = res.data.posts || [];
        if (!append) {
          state.items = [];
          grid.innerHTML = '';
        }
        state.items = (state.items || []).concat(posts);
        grid.insertAdjacentHTML('beforeend', posts.map(cardHtml).join(''));
        state.done = !res.data.hasMore;
        emptyEl.hidden = state.items.length > 0;
        sentinel.hidden = state.done && state.items.length === 0;
        sentinel.textContent = state.done ? (state.items.length ? '没有更多了' : '') : '向下滚动加载更多';
        updateCount(state.items.length);
      })
      .catch(function (err) {
        sentinel.hidden = true;
        toast(err.message || '加载失败', true);
      })
      .then(function () {
        state.loading = false;
      });
  }

  function reload() {
    state.done = false;
    load(false);
  }

  // 筛选
  document.getElementById('tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-type]');
    if (!btn) return;
    Array.prototype.forEach.call(this.children, function (b) { b.classList.toggle('on', b === btn); });
    state.type = btn.getAttribute('data-type');
    reload();
  });

  // 卡片交互（事件委托）
  grid.addEventListener('click', function (e) {
    var card = e.target.closest('.card');
    if (!card) return;
    var id = card.getAttribute('data-id');
    var post = getPost(id);

    var img = e.target.closest('.thumb');
    if (img) {
      openLightbox(img.getAttribute('src'));
      return;
    }

    var actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    var act = actEl.getAttribute('data-act');

    if (act === 'like') {
      if (!USER) { location.href = '/login'; return; }
      actEl.disabled = true;
      fetch('/api/posts/' + encodeURIComponent(id) + '/like', { method: 'POST', credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
        .then(function (res) {
          if (!res.ok || !res.data.ok) throw new Error(res.data.message || '操作失败');
          if (post) { post.liked = res.data.liked; post.likes = res.data.likes; }
          actEl.classList.toggle('on', !!res.data.liked);
          actEl.setAttribute('aria-pressed', res.data.liked ? 'true' : 'false');
          actEl.querySelector('.heart').textContent = res.data.liked ? '♥' : '♡';
          actEl.querySelector('.cnt').textContent = res.data.likes;
        })
        .catch(function (err) { toast(err.message, true); })
        .then(function () { actEl.disabled = false; });
      return;
    }

    if (act === 'copy') {
      if (!post) return;
      var text = post.prompt || '';
      if (post.negative) text += '\n\nNegative prompt: ' + post.negative;
      copyText(text).then(function () { toast('提示词已复制'); })
        .catch(function () { toast('复制失败，请手动选择文本', true); });
      return;
    }

    if (act === 'del') {
      if (!confirm('确定删除这条内容？图片也会一并删除。')) return;
      fetch('/api/posts/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'same-origin' })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
        .then(function (res) {
          if (!res.ok || !res.data.ok) throw new Error(res.data.message || '删除失败');
          card.remove();
          state.items = state.items.filter(function (x) { return x.id !== id; });
          emptyEl.hidden = state.items.length > 0;
          updateCount(state.items.length);
          toast('已删除');
        })
        .catch(function (err) { toast(err.message, true); });
    }
  });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('copy failed'));
    });
  }

  function openLightbox(src) {
    var box = document.createElement('div');
    box.className = 'lightbox';
    box.innerHTML = '<img alt="">';
    box.querySelector('img').src = src;
    box.addEventListener('click', function () { box.remove(); });
    document.body.appendChild(box);
  }

  // 无限滚动
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting && !state.loading && !state.done && state.items && state.items.length) {
        load(true);
      }
    }, { rootMargin: '700px 0px' }).observe(sentinel);
  } else {
    window.addEventListener('scroll', function () {
      if (window.innerHeight + window.scrollY > document.body.offsetHeight - 500) load(true);
    });
  }

  // ---------- 发帖 ----------
  var composer = document.getElementById('composer');
  var form = document.getElementById('composer-form');
  var newBtn = document.getElementById('new-post');
  var seg = document.getElementById('type-seg');
  var recipeFields = document.getElementById('recipe-fields');
  var imageFields = document.getElementById('image-fields');
  var drop = document.getElementById('drop');
  var fileInput = document.getElementById('f-file');
  var preview = document.getElementById('preview');
  var previewImg = document.getElementById('preview-img');
  var submitBtn = document.getElementById('submit-post');

  function openComposer() {
    composer.hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(function () { document.getElementById('f-title').focus(); }, 40);
  }
  function closeComposer() {
    composer.hidden = true;
    document.body.style.overflow = '';
  }
  function setType(t) {
    composerType = t;
    Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('on', b.getAttribute('data-t') === t); });
    recipeFields.hidden = t !== 'recipe';
    imageFields.hidden = t !== 'image';
  }
  function setFile(file) {
    if (!file) return;
    var allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (allowed.indexOf(file.type) < 0) { toast('只支持 PNG / JPEG / WebP', true); return; }
    if (file.size > 8 * 1024 * 1024) { toast('图片不能超过 8MB', true); return; }
    pickedFile = file;
    previewImg.src = URL.createObjectURL(file);
    preview.hidden = false;
    drop.hidden = true;
  }
  function clearFile() {
    if (previewImg.src) URL.revokeObjectURL(previewImg.src);
    pickedFile = null;
    previewImg.removeAttribute('src');
    preview.hidden = true;
    drop.hidden = false;
    fileInput.value = '';
  }

  if (newBtn) newBtn.addEventListener('click', openComposer);
  document.getElementById('close-composer').addEventListener('click', closeComposer);
  document.getElementById('cancel-composer').addEventListener('click', closeComposer);
  composer.addEventListener('click', function (e) { if (e.target === composer) closeComposer(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !composer.hidden) closeComposer(); });

  seg.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-t]');
    if (b) setType(b.getAttribute('data-t'));
  });

  drop.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () { setFile(this.files && this.files[0]); });
  document.getElementById('remove-file').addEventListener('click', clearFile);
  ['dragenter', 'dragover'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); });
  });
  drop.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var title = document.getElementById('f-title').value.trim();
    if (!title) { toast('请填写标题', true); return; }

    var req;
    if (composerType === 'recipe') {
      var prompt = document.getElementById('f-prompt').value.trim();
      if (!prompt) { toast('请填写正向提示词', true); return; }
      req = fetch('/api/posts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'recipe',
          title: title,
          prompt: prompt,
          negative: document.getElementById('f-negative').value.trim(),
          artists: document.getElementById('f-artists').value.trim(),
          note: document.getElementById('f-note').value.trim(),
          model: document.getElementById('f-model').value.trim()
        })
      });
    } else {
      if (!pickedFile) { toast('请选择图片', true); return; }
      var fd = new FormData();
      fd.append('title', title);
      fd.append('content', document.getElementById('f-content').value.trim());
      fd.append('file', pickedFile);
      req = fetch('/api/posts', { method: 'POST', credentials: 'same-origin', body: fd });
    }

    submitBtn.disabled = true;
    submitBtn.textContent = '发布中…';
    req
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        if (!res.ok || !res.data.ok) throw new Error(res.data.message || '发布失败');
        closeComposer();
        form.reset();
        clearFile();
        toast('发布成功');
        state.type = 'all';
        Array.prototype.forEach.call(document.getElementById('tabs').children, function (b) {
          b.classList.toggle('on', b.getAttribute('data-type') === 'all');
        });
        reload();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      })
      .catch(function (err) { toast(err.message, true); })
      .then(function () {
        submitBtn.disabled = false;
        submitBtn.textContent = '发布';
      });
  });

  var logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) logoutBtn.addEventListener('click', function () { location.href = '/auth/logout'; });

  state.items = [];
  load(false);
})();
`;
