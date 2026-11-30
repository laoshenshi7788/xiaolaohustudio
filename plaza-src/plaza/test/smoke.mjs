// 冒烟测试：用 node:sqlite + 内存 D1/R2 桩跑一遍 worker
// 运行：node test/smoke.mjs（需要 Node 22+，node:sqlite 目前是实验特性）
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import worker from "../src/index.js";
import { signToken } from "../src/session.js";

const schemaSql = fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const db = new DatabaseSync(":memory:");
db.exec(schemaSql.replace(/--[^\n]*/g, ""));

class Stmt {
  constructor(sql, params = []) {
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Stmt(this.sql, params);
  }
  all() {
    const rows = db.prepare(this.sql).all(...this.params);
    return { results: rows.map((r) => ({ ...r })), success: true };
  }
  first() {
    const row = db.prepare(this.sql).get(...this.params);
    return row ? { ...row } : null;
  }
  run() {
    db.prepare(this.sql).run(...this.params);
    return { success: true };
  }
}

const DB = {
  prepare: (sql) => new Stmt(sql),
  batch: async (stmts) => stmts.map((s) => s.run()),
};

const store = new Map();
const BUCKET = {
  async put(key, body, opts) {
    const buf = new Uint8Array(await new Response(body).arrayBuffer());
    store.set(key, { buf, httpMetadata: opts?.httpMetadata || {}, httpEtag: `"${key}"` });
  },
  async get(key) {
    const item = store.get(key);
    if (!item) return null;
    return { body: item.buf, httpMetadata: item.httpMetadata, httpEtag: item.httpEtag };
  },
  async delete(key) {
    store.delete(key);
  },
};

const env = {
  DB,
  BUCKET,
  SESSION_SECRET: "test-secret",
  DISCORD_CLIENT_ID: "100",
  DISCORD_CLIENT_SECRET: "secret",
  GUILD_ID: "123",
  REQUIRED_ROLE_ID: "",
};
const base = "https://plaza.test";

function cookieFor(user) {
  return signToken({ ...user, exp: Date.now() + 3600000 }, env.SESSION_SECRET).then(
    (t) => `plaza_session=${encodeURIComponent(t)}`
  );
}

const results = [];
function check(name, cond, extra = "") {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  -> " + extra : ""}`);
}

const alice = { id: "u-alice", name: "alice", avatar: "https://cdn/a.png" };
const bob = { id: "u-bob", name: "bob", avatar: "https://cdn/b.png" };
const aliceCookie = await cookieFor(alice);
const bobCookie = await cookieFor(bob);

// 1. 首页
let res = await worker.fetch(new Request(base + "/"), env);
let text = await res.text();
check("GET / 200 + 页面壳", res.status === 200 && text.includes("大家的配方与作品"));

// 2. 空列表
res = await worker.fetch(new Request(base + "/api/posts"), env);
let data = await res.json();
check("GET /api/posts 空列表", data.ok && Array.isArray(data.posts) && data.posts.length === 0);

// 3. 未登录发帖
res = await worker.fetch(
  new Request(base + "/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "recipe", title: "x", prompt: "y" }),
  }),
  env
);
data = await res.json();
check("未登录发帖 401", res.status === 401 && data.ok === false, JSON.stringify(data));

// 4. 登录后发配方
res = await worker.fetch(
  new Request(base + "/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: aliceCookie },
    body: JSON.stringify({
      type: "recipe",
      title: "测试配方",
      prompt: "1girl, artist:foo",
      negative: "lowres",
      artists: "artist:foo, artist:bar",
      note: "权重 0.8",
      model: "NAI V4",
    }),
  }),
  env
);
data = await res.json();
const recipeId = data.post && data.post.id;
check("登录发配方 200", res.ok && data.ok && recipeId, JSON.stringify(data));

// 5. 列表包含
res = await worker.fetch(new Request(base + "/api/posts?type=recipe&page=1", { headers: { Cookie: aliceCookie } }), env);
data = await res.json();
check("列表返回配方 + 分页字段", data.ok && data.posts.length === 1 && data.hasMore === false);
check("列表不带 liked 标记之初为 false", data.posts[0].liked === false);

// 6. 字段超限校验
res = await worker.fetch(
  new Request(base + "/api/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: aliceCookie },
    body: JSON.stringify({ type: "recipe", title: "a".repeat(200), prompt: "p" }),
  }),
  env
);
data = await res.json();
check("标题超长 400", res.status === 400 && !data.ok, JSON.stringify(data));

// 7. 点赞幂等
res = await worker.fetch(new Request(base + "/api/posts/" + recipeId + "/like", { method: "POST", headers: { Cookie: bobCookie } }), env);
data = await res.json();
check("点赞 -> liked true likes 1", data.ok && data.liked === true && data.likes === 1, JSON.stringify(data));
res = await worker.fetch(new Request(base + "/api/posts/" + recipeId + "/like", { method: "POST", headers: { Cookie: bobCookie } }), env);
data = await res.json();
check("取消点赞 -> liked false likes 0", data.ok && data.liked === false && data.likes === 0, JSON.stringify(data));

// 8. 上传图片
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const fd = new FormData();
fd.append("title", "一张图");
fd.append("content", "说明文字");
fd.append("file", new File([png], "a.png", { type: "image/png" }));
res = await worker.fetch(new Request(base + "/api/posts", { method: "POST", headers: { Cookie: aliceCookie }, body: fd }), env);
data = await res.json();
const imagePost = data.post;
check("上传图片 200", res.ok && data.ok && imagePost && imagePost.imageUrl, JSON.stringify(data));

// 9. 非法文件类型
const badFd = new FormData();
badFd.append("title", "坏文件");
badFd.append("file", new File([new Uint8Array([1, 2])], "a.gif", { type: "image/gif" }));
res = await worker.fetch(new Request(base + "/api/posts", { method: "POST", headers: { Cookie: aliceCookie }, body: badFd }), env);
data = await res.json();
check("GIF 被拒绝 400", res.status === 400 && !data.ok, JSON.stringify(data));

// 10. 取图
res = await worker.fetch(new Request(base + imagePost.imageUrl), env);
check("GET /img 200 + 缓存头", res.status === 200 && res.headers.get("Cache-Control").includes("max-age=31536000"));
check("GET /img content-type", res.headers.get("Content-Type") === "image/png", res.headers.get("Content-Type"));

// 11. 类型筛选
res = await worker.fetch(new Request(base + "/api/posts?type=image"), env);
data = await res.json();
check("type=image 只返回图片帖", data.posts.length === 1 && data.posts[0].type === "image");

// 12. 删除权限
res = await worker.fetch(new Request(base + "/api/posts/" + recipeId, { method: "DELETE", headers: { Cookie: bobCookie } }), env);
check("他人删除 403", res.status === 403);
res = await worker.fetch(new Request(base + "/api/posts/" + recipeId, { method: "DELETE", headers: { Cookie: aliceCookie } }), env);
data = await res.json();
check("自己删除 200", res.ok && data.ok);
res = await worker.fetch(new Request(base + "/api/posts"), env);
data = await res.json();
check("删除后列表只剩图片帖", data.posts.length === 1);

// 13. 删除图片帖会清 R2
const keysBefore = store.size;
res = await worker.fetch(new Request(base + "/api/posts/" + imagePost.id, { method: "DELETE", headers: { Cookie: aliceCookie } }), env);
check("删图片帖清 R2", res.ok && store.size === keysBefore - 1, `${keysBefore} -> ${store.size}`);

// 14. 图片不存在
res = await worker.fetch(new Request(base + "/img/nope.png"), env);
check("不存在图片 404", res.status === 404);

// 15. 页面路由
for (const [p, want] of [["/login", 200], ["/denied?reason=no_role", 403], ["/nope", 404]]) {
  res = await worker.fetch(new Request(base + p), env);
  check(`GET ${p} -> ${want}`, res.status === want, String(res.status));
}

// 16. OAuth 起始跳转
res = await worker.fetch(new Request(base + "/auth/discord"), env);
const loc = res.headers.get("Location") || "";
check(
  "GET /auth/discord 302 + scope 含 guilds.members.read",
  res.status === 302 &&
    loc.startsWith("https://discord.com/oauth2/authorize") &&
    loc.includes("scope=identify+guilds+guilds.members.read") &&
    loc.includes("response_type=code") &&
    !!res.headers.get("Set-Cookie")
);

// 17. 伪造 cookie 拒绝
res = await worker.fetch(new Request(base + "/api/me", { headers: { Cookie: "plaza_session=abc.def" } }), env);
data = await res.json();
check("伪造会话被拒", data.ok && data.user === null);

// 18. 首页带登录态渲染（含恶意显示名）
const evilCookie = await cookieFor({ id: "u-evil", name: "x</script><b>", avatar: "https://cdn/e.png" });
res = await worker.fetch(new Request(base + "/", { headers: { Cookie: evilCookie } }), env);
text = await res.text();
check("首页注入用户信息", text.includes("__USER__") && text.includes("u-evil"));
const payload = text.split("window.__USER__ = ")[1].split(";</script>")[0];
check("用户 JSON 已转义 <", !payload.includes("<"), payload.slice(0, 80));

// 18.5 已登录访问 /login 应跳回首页
res = await worker.fetch(new Request(base + "/login", { headers: { Cookie: aliceCookie } }), env);
check("已登录 /login -> 302 /", res.status === 302 && res.headers.get("Location") === "/");

// 19. OAuth 回调（打桩 Discord API）
const realFetch = globalThis.fetch;
let mode = "in_guild";
globalThis.fetch = async (input, init) => {
  const u = String(input);
  const jsonRes = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  if (u.includes("/oauth2/token")) return jsonRes({ access_token: "at", token_type: "Bearer" });
  if (u.includes("/users/@me/guilds/123/member")) {
    if (mode === "not_in_guild") return jsonRes({ message: "Unknown Guild" }, 404);
    if (mode === "member_error") return jsonRes({ message: "boom" }, 500);
    if (mode === "no_role") return jsonRes({ roles: ["1", "2"], nick: null, joined_at: "2024-01-01T00:00:00" });
    return jsonRes({ roles: ["1", "999"], nick: "tester", joined_at: "2024-01-01T00:00:00" });
  }
  if (u.includes("/users/@me")) return jsonRes({ id: "555", username: "tester", global_name: "Tester", avatar: "abc" });
  throw new Error("unexpected fetch " + u);
};

async function callback(state) {
  return worker.fetch(
    new Request(base + "/auth/discord/callback?code=abc&state=" + (state || "st"), {
      headers: { Cookie: "plaza_oauth_state=st" },
    }),
    env
  );
}

res = await callback();
let setCookie = res.headers.get("Set-Cookie") || "";
check("回调成功 -> / + 会话 cookie", res.status === 302 && res.headers.get("Location") === "/" && setCookie.includes("plaza_session=") && setCookie.includes("HttpOnly"));

mode = "not_in_guild";
res = await callback();
check("不在服务器 -> /denied?reason=not_in_guild", (res.headers.get("Location") || "").includes("/denied?reason=not_in_guild"));

mode = "in_guild";
res = await worker.fetch(
  new Request(base + "/auth/discord/callback?code=abc&state=bad", { headers: { Cookie: "plaza_oauth_state=st" } }),
  env
);
check("state 不匹配 -> denied", (res.headers.get("Location") || "").includes("state_mismatch"));

const envRole = { ...env, REQUIRED_ROLE_ID: "999" };
mode = "no_role";
res = await worker.fetch(
  new Request(base + "/auth/discord/callback?code=abc&state=st", { headers: { Cookie: "plaza_oauth_state=st" } }),
  envRole
);
check("缺身份组 -> /denied?reason=no_role", (res.headers.get("Location") || "").includes("reason=no_role"));

mode = "role_ok";
res = await worker.fetch(
  new Request(base + "/auth/discord/callback?code=abc&state=st", { headers: { Cookie: "plaza_oauth_state=st" } }),
  envRole
);
check("有身份组 -> 登录成功", res.status === 302 && res.headers.get("Location") === "/");

mode = "member_error";
res = await worker.fetch(
  new Request(base + "/auth/discord/callback?code=abc&state=st", { headers: { Cookie: "plaza_oauth_state=st" } }),
  envRole
);
check("成员接口 500 -> member_check_failed", (res.headers.get("Location") || "").includes("member_check_failed"));

// 回调响应应清掉 state cookie
check(
  "回调清理 state cookie",
  (res.headers.get("Set-Cookie") || "").includes("plaza_oauth_state=;") &&
    (res.headers.get("Set-Cookie") || "").includes("Max-Age=0")
);

globalThis.fetch = realFetch;

// 19. 方法不允许
res = await worker.fetch(new Request(base + "/api/posts/xxx", { method: "PUT", headers: { Cookie: aliceCookie } }), env);
check("不支持的方法 405", res.status === 405);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
