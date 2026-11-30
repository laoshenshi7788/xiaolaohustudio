// 帖子 API + 图片读取

import { badRequest, clampText, fail, forbidden, json, notFound, requireText, unauthorized } from "./http.js";

const PAGE_SIZE = 20;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const LIMITS = {
  title: 120,
  content: 4000,
  prompt: 4000,
  negative: 2000,
  artists: 1000,
  note: 1000,
  model: 60,
};

// 题材专区：发帖时必选，列表可筛选
const CATEGORIES = ["character", "scenery", "creature", "scifi", "fantasy", "other"];
const CAT_LABEL = { character: "人物", scenery: "风景", creature: "兽人", scifi: "科幻", fantasy: "幻想", other: "其他" };
export { CATEGORIES, CAT_LABEL };

export function rowToPost(row, likedSet) {
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    avatar: row.avatar || "",
    type: row.type,
    category: row.category || "other",
    title: row.title || "",
    content: row.content || "",
    prompt: row.prompt || "",
    negative: row.negative || "",
    artists: row.artists || "",
    note: row.note || "",
    model: row.model || "",
    imageUrl: row.image_key ? `/img/${encodeUriKey(row.image_key)}` : null,
    likes: Number(row.likes) || 0,
    liked: likedSet ? likedSet.has(row.id) : false,
    createdAt: Number(row.created_at) || 0,
  };
}

function encodeUriKey(key) {
  return key.split("/").map(encodeURIComponent).join("/");
}

// GET /api/posts?page=1&type=all|recipe|image
export async function listPosts(request, env, user) {
  const url = new URL(request.url);
  const type = url.searchParams.get("type") || "all";
  if (!["all", "recipe", "image"].includes(type)) throw badRequest("无效的筛选类型");

  let page = parseInt(url.searchParams.get("page") || "1", 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  if (page > 1000) page = 1000;
  const offset = (page - 1) * PAGE_SIZE;

  const cat = CATEGORIES.includes(String(category || "")) ? String(category) : "all";
  const where = [];
  const binds = [];
  if (type !== "all") { where.push(`type = ?${binds.length + 1}`); binds.push(type); }
  if (cat !== "all") { where.push(`category = ?${binds.length + 1}`); binds.push(cat); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")} ` : "";
  const stmt = env.DB.prepare(
    `SELECT * FROM posts ${whereSql}ORDER BY created_at DESC, rowid DESC LIMIT ?${binds.length + 1} OFFSET ?${binds.length + 2}`
  ).bind(...binds, PAGE_SIZE + 1, offset);

  const { results } = await stmt.all();
  const rows = results || [];
  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;

  let likedSet = new Set();
  if (user && pageRows.length) {
    const placeholders = pageRows.map((_, i) => `?${i + 2}`).join(",");
    const liked = await env.DB.prepare(
      `SELECT post_id FROM likes WHERE user_id = ?1 AND post_id IN (${placeholders})`
    )
      .bind(user.id, ...pageRows.map((r) => r.id))
      .all();
    likedSet = new Set((liked.results || []).map((r) => r.post_id));
  }

  return json({
    ok: true,
    page,
    hasMore,
    posts: pageRows.map((row) => rowToPost(row, likedSet)),
  });
}

// POST /api/posts   （JSON=配方，multipart=图片）
export async function createPost(request, env, user) {
  if (!user) throw unauthorized("请先用 Discord 登录");

  const contentType = request.headers.get("Content-Type") || "";
  if (contentType.includes("multipart/form-data")) {
    return createImagePost(request, env, user);
  }
  return createRecipePost(request, env, user);
}

async function createRecipePost(request, env, user) {
  let body;
  try {
    body = await request.json();
  } catch {
    throw badRequest("请求格式不正确");
  }
  if (!body || typeof body !== "object") throw badRequest("请求格式不正确");

  const title = requireText(body.title, LIMITS.title, "标题");
  const prompt = requireText(body.prompt, LIMITS.prompt, "提示词");
  const negative = clampText(body.negative, LIMITS.negative, "负向提示词");
  const artists = clampText(body.artists, LIMITS.artists, "画师标签");
  const note = clampText(body.note, LIMITS.note, "备注");
  const model = clampText(body.model, LIMITS.model, "模型名");

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO posts (id, user_id, username, avatar, type, title, content, prompt, negative, artists, note, model, image_key, likes, created_at)
     VALUES (?1, ?2, ?3, ?4, 'recipe', ?5, '', ?6, ?7, ?8, ?9, ?10, NULL, 0, ?11)`
  )
    .bind(id, user.id, user.name, user.avatar, title, prompt, negative, artists, note, model, now)
    .run();

  return json({
    ok: true,
    post: rowToPost({
      id,
      user_id: user.id,
      username: user.name,
      avatar: user.avatar,
      type: "recipe",
      title,
      content: "",
      prompt,
      negative,
      artists,
      note,
      model,
      image_key: null,
      likes: 0,
      created_at: now,
    }),
  });
}

async function createImagePost(request, env, user) {
  let form;
  try {
    form = await request.formData();
  } catch {
    throw badRequest("表单格式不正确");
  }

  const title = requireText(form.get("title"), LIMITS.title, "标题");
  const note = clampText(form.get("content") || form.get("note"), LIMITS.note, "说明");
  const file = form.get("file");

  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    throw badRequest("请选择要上传的图片");
  }
  if (!ALLOWED_IMAGE_TYPES[file.type]) {
    throw badRequest("只支持 PNG / JPEG / WebP 图片");
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw badRequest("图片不能超过 8MB");
  }
  if (file.size === 0) throw badRequest("图片是空文件");

  const ext = ALLOWED_IMAGE_TYPES[file.type];
  const key = `${user.id}/${crypto.randomUUID()}.${ext}`;

  try {
    await env.BUCKET.put(key, file.stream(), {
      httpMetadata: { contentType: file.type },
      customMetadata: { userId: user.id },
    });
  } catch {
    throw badRequest("图片上传失败，请稍后重试");
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO posts (id, user_id, username, avatar, type, title, content, prompt, negative, artists, note, model, image_key, likes, created_at)
       VALUES (?1, ?2, ?3, ?4, 'image', ?5, ?6, '', '', '', ?7, '', ?8, 0, ?9)`
    )
      .bind(id, user.id, user.name, user.avatar, title, note, note, key, now)
      .run();
  } catch (err) {
    await env.BUCKET.delete(key).catch(() => {});
    throw err;
  }

  return json({
    ok: true,
    post: rowToPost({
      id,
      user_id: user.id,
      username: user.name,
      avatar: user.avatar,
      type: "image",
      title,
      content: note,
      prompt: "",
      negative: "",
      artists: "",
      note,
      model: "",
      image_key: key,
      likes: 0,
      created_at: now,
    }),
  });
}

// DELETE /api/posts/:id
export async function deletePost(env, user, id) {
  if (!user) throw unauthorized("请先登录");
  const row = await env.DB.prepare("SELECT * FROM posts WHERE id = ?1").bind(id).first();
  if (!row) throw notFound("帖子不存在");
  if (String(row.user_id) !== String(user.id)) throw forbidden("只能删除自己发布的帖子");

  await env.DB.batch([
    env.DB.prepare("DELETE FROM likes WHERE post_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM posts WHERE id = ?1").bind(id),
  ]);
  if (row.image_key) {
    await env.BUCKET.delete(row.image_key).catch(() => {});
  }
  return json({ ok: true });
}

// POST /api/posts/:id/like
export async function toggleLike(env, user, id) {
  if (!user) throw unauthorized("请先登录");

  const post = await env.DB.prepare("SELECT id FROM posts WHERE id = ?1").bind(id).first();
  if (!post) throw notFound("帖子不存在");

  const existing = await env.DB.prepare(
    "SELECT 1 AS hit FROM likes WHERE post_id = ?1 AND user_id = ?2"
  )
    .bind(id, user.id)
    .first();

  if (existing) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM likes WHERE post_id = ?1 AND user_id = ?2").bind(id, user.id),
      env.DB.prepare("UPDATE posts SET likes = MAX(likes - 1, 0) WHERE id = ?1").bind(id),
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO likes (post_id, user_id, created_at) VALUES (?1, ?2, ?3)").bind(
        id,
        user.id,
        Date.now()
      ),
      env.DB.prepare("UPDATE posts SET likes = likes + 1 WHERE id = ?1").bind(id),
    ]);
  }

  const updated = await env.DB.prepare("SELECT likes FROM posts WHERE id = ?1").bind(id).first();
  return json({ ok: true, liked: !existing, likes: updated ? Number(updated.likes) : 0 });
}

// GET /img/:key
export async function serveImage(env, key, headOnly = false) {
  if (!key || key.includes("..")) return fail("图片不存在", 404);
  const object = await env.BUCKET.get(key);
  if (!object) return fail("图片不存在", 404);

  const headers = new Headers();
  headers.set("Content-Type", object.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", object.httpEtag);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(headOnly ? null : object.body, { headers });
}
