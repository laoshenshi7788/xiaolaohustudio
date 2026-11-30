// 广场数据 API：会话校验 + Supabase REST 代理（读用 anon key，写用 service_role）
// 所有响应带 CORS；写操作额外校验 Origin 防 CSRF。

import {
  HttpError,
  badRequest,
  clampText,
  forbidden,
  json,
  notFound,
  requireText,
  unauthorized,
} from "./http.js";
import { getUser } from "./session.js";

const SUPABASE_URL = "https://iqrofvyvazdwxuohcfsd.supabase.co";
const REST_BASE = `${SUPABASE_URL}/rest/v1`;
const PAGE_SIZE = 24;

const ALLOWED_ORIGINS = new Set([
  "https://xiaolaohustudio.cc.cd",
  "https://plaza-sb.pages.dev",
  "http://127.0.0.1:7788",
]);

// 题材白名单：没有「兽人 / creature」
const CATEGORIES = ["character", "scenery", "scifi", "fantasy", "other"];
const RATINGS = ["sfw", "nsfw"];
const TYPES = ["recipe", "image"];

const LIMITS = {
  title: 120,
  content: 4000,
  prompt: 4000,
  negative: 2000,
  artists: 1000,
  note: 1000,
  model: 60,
  imageUrl: 2000,
};

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function selfOrigin(request) {
  return new URL(request.url).origin;
}

function originAllowed(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true; // 同源请求 / 非浏览器客户端
  return ALLOWED_ORIGINS.has(origin) || origin === selfOrigin(request);
}

function corsHeaders(request) {
  const headers = { Vary: "Origin" };
  const origin = request.headers.get("Origin");
  if (origin && (ALLOWED_ORIGINS.has(origin) || origin === selfOrigin(request))) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return headers;
}

function reply(request, data, status = 200) {
  return json(data, status, corsHeaders(request));
}

function readKey(env) {
  return (env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE || "").trim();
}

function writeKey(env) {
  // anon key 已配套 RLS 策略（服务端专用，不外泄），优先用可用的那个
  return (env.SUPABASE_ANON_KEY || env.SUPABASE_SERVICE_ROLE || "").trim();
}

// 统一调 PostgREST；query 走 URLSearchParams 编码，避免过滤器注入
async function rest(env, table, opts = {}) {
  const apikey = opts.key !== undefined ? opts.key : writeKey(env);
  if (!apikey) throw new HttpError(500, "服务器未配置数据库凭据");
  const headers = {
    apikey,
    Authorization: `Bearer ${apikey}`,
    Accept: "application/json",
  };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.prefer) headers.Prefer = opts.prefer;
  const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";

  let res;
  try {
    res = await fetch(`${REST_BASE}/${table}${qs}`, {
      method: opts.method || "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new HttpError(502, "数据库请求失败");
  }
  if (!res.ok) {
    // 不透传上游错误体，避免把数据库细节暴露给客户端
    throw new HttpError(res.status >= 500 ? 502 : 400, `数据库操作失败（${res.status}）`);
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(502, "数据库响应异常");
  }
}

// 从 discord id 稳定派生 user_id：同一个 Discord 账号永远是同一个 uuid
export async function userUuid(discordId) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("plaza:" + String(discordId))
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  const chars = hex.split("");
  chars[12] = "5"; // UUID version 5
  chars[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16); // RFC4122 variant
  const h = chars.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function requireUser(request, env, verified = false) {
  const user = await getUser(request, env);
  if (!user) throw unauthorized("未登录");
  if (verified && !user.verified) throw forbidden("未通过服务器验证");
  return user;
}

function pick(value, allowed, field) {
  const v = typeof value === "string" ? value.trim() : "";
  if (!allowed.includes(v)) throw badRequest(`${field}不合法`);
  return v;
}

function postId(raw) {
  const id = raw || "";
  if (!UUID_RE.test(id)) throw notFound("帖子不存在");
  return id;
}

// GET /api/me
async function apiMe(request, env) {
  const user = await getUser(request, env);
  if (!user) return reply(request, { ok: false, message: "未登录" }, 401);
  return reply(request, {
    ok: true,
    user: {
      id: await userUuid(user.discordId),
      name: user.name || "匿名",
      avatar: user.avatar || "",
      discordId: String(user.discordId),
      verified: user.verified === true,
    },
  });
}

// GET /api/posts?page=1&type=all|recipe|image&cat=all|...&rating=sfw|nsfw|all
async function apiListPosts(request, env, url) {
  const type = url.searchParams.get("type") || "all";
  const cat = url.searchParams.get("cat") || "all";
  const rating = url.searchParams.get("rating") || "sfw";
  if (type !== "all" && !TYPES.includes(type)) throw badRequest("无效的筛选类型");
  if (cat !== "all" && !CATEGORIES.includes(cat)) throw badRequest("无效的题材");
  if (rating !== "all" && !RATINGS.includes(rating)) throw badRequest("无效的内容分级");
  let page = parseInt(url.searchParams.get("page") || "1", 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  if (page > 1000) page = 1000;

  const query = {
    select: "*",
    order: "created_at.desc",
    limit: String(PAGE_SIZE + 1), // 多取一条判断是否还有下一页
    offset: String((page - 1) * PAGE_SIZE),
  };
  if (type !== "all") query.type = `eq.${type}`;
  if (cat !== "all") query.category = `eq.${cat}`;
  if (rating !== "all") query.rating = `eq.${rating}`;

  const rows = await rest(env, "posts", { query, key: readKey(env) });
  const list = Array.isArray(rows) ? rows : [];
  const items = list.slice(0, PAGE_SIZE);

  // liked 状态：一次 IN 查询，避免 N+1
  let likedSet = new Set();
  const user = await getUser(request, env);
  const serviceKey = writeKey(env);
  if (user && user.verified && items.length && serviceKey) {
    const uuid = await userUuid(user.discordId);
    const liked = await rest(env, "likes", {
      key: serviceKey,
      query: {
        select: "post_id",
        user_id: `eq.${uuid}`,
        post_id: `in.(${items.map((r) => String(r.id)).join(",")})`,
      },
    });
    if (Array.isArray(liked)) likedSet = new Set(liked.map((r) => String(r.post_id)));
  }

  return reply(request, {
    ok: true,
    items: items.map((r) => ({ ...r, liked: likedSet.has(String(r.id)) })),
    page,
    done: list.length <= PAGE_SIZE,
  });
}

// POST /api/posts
async function apiCreatePost(request, env) {
  if (!originAllowed(request)) throw forbidden("请求来源不被允许");
  const user = await requireUser(request, env, true);

  let body;
  try {
    body = await request.json();
  } catch {
    throw badRequest("请求格式不正确");
  }
  if (!body || typeof body !== "object") throw badRequest("请求格式不正确");

  const title = requireText(body.title, LIMITS.title, "标题");
  const type = pick(body.type, TYPES, "类型");
  const category = pick(body.category, CATEGORIES, "题材");
  const rating = pick(body.rating, RATINGS, "内容分级");
  const anonymous = body.anonymous === true;
  const content = clampText(body.content, LIMITS.content, "内容");
  const prompt = clampText(body.prompt, LIMITS.prompt, "正面提示词");
  const negative = clampText(body.negative, LIMITS.negative, "负面提示词");
  const artists = clampText(body.artists, LIMITS.artists, "画师串");
  const note = clampText(body.note, LIMITS.note, "备注");
  const model = clampText(body.model, LIMITS.model, "模型");

  let imageUrl = clampText(body.image_url, LIMITS.imageUrl, "图片地址");
  if (imageUrl) {
    let parsed;
    try {
      parsed = new URL(imageUrl);
    } catch {
      throw badRequest("图片地址必须是 http(s) 外链");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw badRequest("图片地址必须是 http(s) 外链");
    }
    imageUrl = parsed.toString();
  } else {
    imageUrl = null;
  }

  const row = {
    user_id: await userUuid(user.discordId),
    discord_id: anonymous ? null : String(user.discordId),
    // 匿名时服务端再兜一次，不信任前端传来的 username / avatar
    username: anonymous ? "匿名用户" : (user.name || "匿名"),
    avatar: anonymous ? "" : (user.avatar || ""),
    anonymous,
    type,
    category,
    rating,
    title,
    content: content || "",
    prompt: prompt || "",
    negative: negative || "",
    artists: artists || "",
    note: note || "",
    model: model || "",
    image_url: imageUrl,
    likes: 0,
  };

  const created = await rest(env, "posts", {
    method: "POST",
    body: row,
    prefer: "return=representation",
  });
  const post = Array.isArray(created) ? created[0] : created;
  return reply(request, { ok: true, post: post ? { ...post, liked: false } : null });
}

// DELETE /api/posts/:id
async function apiDeletePost(request, env, id) {
  if (!originAllowed(request)) throw forbidden("请求来源不被允许");
  const user = await requireUser(request, env);
  const uuid = await userUuid(user.discordId);

  const rows = await rest(env, "posts", { query: { select: "user_id", id: `eq.${id}` } });
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) throw notFound("帖子不存在");
  if (String(row.user_id) !== uuid) throw forbidden("只能删除自己发布的帖子");

  // likes 由外键 ON DELETE CASCADE 自动清理
  await rest(env, "posts", {
    method: "DELETE",
    query: { id: `eq.${id}` },
    prefer: "return=minimal",
  });
  return reply(request, { ok: true });
}

// POST /api/posts/:id/like
async function apiToggleLike(request, env, id) {
  if (!originAllowed(request)) throw forbidden("请求来源不被允许");
  const user = await requireUser(request, env);
  const uuid = await userUuid(user.discordId);

  const posts = await rest(env, "posts", { query: { select: "id", id: `eq.${id}` } });
  if (!Array.isArray(posts) || !posts.length) throw notFound("帖子不存在");

  const existing = await rest(env, "likes", {
    query: { select: "post_id", post_id: `eq.${id}`, user_id: `eq.${uuid}` },
  });
  const liked = !(Array.isArray(existing) && existing.length);

  if (liked) {
    await rest(env, "likes", {
      method: "POST",
      body: { post_id: id, user_id: uuid },
      prefer: "return=minimal",
    });
  } else {
    await rest(env, "likes", {
      method: "DELETE",
      query: { post_id: `eq.${id}`, user_id: `eq.${uuid}` },
      prefer: "return=minimal",
    });
  }

  // 以 likes 表实际行数为准重置计数，避免并发下计数漂移
  const all = await rest(env, "likes", { query: { select: "post_id", post_id: `eq.${id}` } });
  const likes = Array.isArray(all) ? all.length : 0;
  await rest(env, "posts", {
    method: "PATCH",
    query: { id: `eq.${id}` },
    body: { likes },
    prefer: "return=minimal",
  });
  return reply(request, { ok: true, liked, likes });
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

// 统一入口：index.js 把所有 /api/* 交给它
export async function handleSbApi(request, env) {
  const cors = corsHeaders(request);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "600",
        "Cache-Control": "no-store",
      },
    });
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  try {
    if (path === "/api/me") {
      if (method !== "GET") return reply(request, { ok: false, message: "方法不允许" }, 405);
      return await apiMe(request, env);
    }

    if (path === "/api/posts") {
      if (method === "GET") return await apiListPosts(request, env, url);
      if (method === "POST") return await apiCreatePost(request, env);
      return reply(request, { ok: false, message: "方法不允许" }, 405);
    }

    const likeMatch = path.match(/^\/api\/posts\/([^/]+)\/like$/);
    if (likeMatch) {
      if (method !== "POST") return reply(request, { ok: false, message: "方法不允许" }, 405);
      return await apiToggleLike(request, env, postId(safeDecode(likeMatch[1])));
    }

    const postMatch = path.match(/^\/api\/posts\/([^/]+)$/);
    if (postMatch) {
      if (method !== "DELETE") return reply(request, { ok: false, message: "方法不允许" }, 405);
      return await apiDeletePost(request, env, postId(safeDecode(postMatch[1])));
    }

    return reply(request, { ok: false, message: "接口不存在" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return reply(request, { ok: false, message: err.message }, err.status);
    console.error("sb-api error", err && err.stack ? err.stack : err);
    return reply(request, { ok: false, message: "服务器内部错误" }, 500);
  }
}
