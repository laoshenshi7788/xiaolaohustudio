// 通用工具：JSON 响应、错误、入参校验

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export function fail(message, status = 400) {
  return json({ ok: false, message }, status);
}

// 带状态码的错误，路由层统一捕获后返回 {ok:false,message}
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function badRequest(message) {
  return new HttpError(400, message);
}

export function unauthorized(message = "请先登录") {
  return new HttpError(401, message);
}

export function forbidden(message = "没有权限") {
  return new HttpError(403, message);
}

export function notFound(message = "页面不存在") {
  return new HttpError(404, message);
}

// 截断到指定长度（按字符）
export function clampText(value, max, field) {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length > max) throw badRequest(`${field}最多 ${max} 个字符`);
  return s;
}

export function requireText(value, max, field) {
  const s = clampText(value, max, field);
  if (!s) throw badRequest(`${field}不能为空`);
  return s;
}

export function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy":
        "default-src 'self'; " +
        "img-src 'self' data: blob: https: ; " +
        "style-src 'self' 'unsafe-inline'; " +
        // 前端不再引 supabase-js，esm.sh 从 script-src 去掉
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
        "connect-src 'self' https://xiaolaohustudio.cc.cd https://plaza-sb.pages.dev http://127.0.0.1:7788; " +
        // 允许被 studio（本地或主域）以 iframe 内嵌，其他来源一律拒绝
        "frame-ancestors 'self' https://xiaolaohustudio.cc.cd http://127.0.0.1:7788 http://localhost:7788; " +
        "base-uri 'none'; form-action 'self'",
    },
  });
}

export function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { Location: location, ...headers } });
}

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
