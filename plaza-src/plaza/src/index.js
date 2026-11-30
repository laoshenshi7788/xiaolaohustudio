// 广场 Worker 入口：路由分发

import { authCallback, authLogout, authStart } from "./auth.js";
import { serveImage } from "./api.js";
import { HttpError, escapeHtml, fail, htmlResponse, redirect } from "./http.js";
import { getUser } from "./session.js";
import { deniedPage, loginPage } from "./ui.js";
import { SB_PAGE } from "./sb-page.js";
import { handleSbApi } from "./sb-api.js";

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function notFoundPage() {
  return htmlResponse(
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>404 · 广场</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#09090c;color:#eae8e4;
font:14px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center}
a{color:#d8a95f;text-decoration:none}h1{font:600 20px/1.4 "Songti SC",Georgia,serif;margin:0 0 8px}
p{color:#8b8b96;margin:0 0 18px}</style></head>
<body><div><h1>这里什么都没有</h1><p>页面不存在，或者已经被删掉了。</p><a href="/">回到广场</a></div></body></html>`,
    404
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      // ---- 静态图片 ----
      if (path.startsWith("/img/")) {
        if (method !== "GET" && method !== "HEAD") return fail("方法不允许", 405);
        const key = safeDecode(path.slice(5));
        if (!key) return fail("图片不存在", 404);
        return await serveImage(env, key, method === "HEAD");
      }

      // ---- OAuth ----
      if (path === "/auth/discord" && method === "GET") return await authStart(request, env);
      if (path === "/auth/discord/callback" && method === "GET") return await authCallback(request, env);
      if (path === "/auth/logout" && method === "GET") return await authLogout(request, env);

      // ---- 页面 ----
      if (path === "/" && method === "GET") {
        // Supabase 版前端：数据、登录、存储都走 Supabase，Worker 只负责发这个页面
        return htmlResponse(SB_PAGE);
      }
      if (path === "/login" && method === "GET") {
        const user = await getUser(request, env);
        if (user) return redirect("/");
        return htmlResponse(loginPage());
      }
      if (path === "/denied" && method === "GET") {
        return htmlResponse(deniedPage(url.searchParams.get("reason") || "not_in_guild"), 403);
      }

      // ---- API：全部走 Supabase 代理，优先于旧的 D1 /api/posts 路由 ----
      if (path.startsWith("/api/")) return await handleSbApi(request, env);

      // ---- 兜底 ----
      return notFoundPage();
    } catch (err) {
      if (err instanceof Response) return err;
      if (err instanceof HttpError) {
        if (path.startsWith("/api/")) return fail(err.message, err.status);
        return htmlResponse(
          `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>出错了 · 广场</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#09090c;color:#eae8e4;
font:14px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;text-align:center;padding:20px}
a{color:#d8a95f;text-decoration:none}h1{font:600 20px/1.4 "Songti SC",Georgia,serif;margin:0 0 8px}
p{color:#8b8b96;margin:0 0 18px}</style></head>
<body><div><h1>${err.status === 404 ? "页面不存在" : "出了点问题"}</h1><p>${escapeHtml(err.message)}</p><a href="/">回到广场</a></div></body></html>`,
          err.status
        );
      }      console.error("unhandled", err && err.stack ? err.stack : err);
      if (path.startsWith("/api/")) return fail("服务器内部错误", 500);
      return htmlResponse(
        `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>500 · 广场</title></head>
<body style="background:#09090c;color:#eae8e4;font-family:sans-serif;padding:40px">
<h1>服务器内部错误</h1><p>请稍后再试。</p><a href="/" style="color:#d8a95f">回到广场</a></body></html>`,
        500
      );
    }
  },
};
