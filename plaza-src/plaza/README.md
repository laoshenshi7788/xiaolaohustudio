# 广场 · 画师串配方与作品分享

一个只对指定 Discord 服务器成员开放的分享广场：贴画师串配方、贴生成图，互相点赞。

- 运行时：Cloudflare Workers（纯 JS，无构建步骤、无 npm 运行时依赖）
- 数据：D1（帖子 / 点赞）+ R2（图片）
- 登录：Discord OAuth2（`identify guilds`），校验「是否在指定服务器」+「是否有所需身份组」
- 前端：Worker 内联返回单文件 HTML，深色主题（`#09090c` / 金 `#d8a95f` / 面板 `#14141a`）

---

## 一、目录结构

```
plaza/
├─ wrangler.toml      # Worker 配置：D1 / R2 绑定、GUILD_ID 等变量、自定义域名
├─ schema.sql         # D1 建表语句（posts / likes + 索引）
├─ package.json       # 只有 scripts（type: module），无任何依赖
├─ README.md
├─ .gitignore
├─ test/
│  └─ smoke.mjs       # 冒烟测试：内存 D1(sqlite)+R2 桩，跑一遍路由/OAuth/发帖/点赞
└─ src/
   ├─ index.js        # 入口：路由分发 + 统一错误处理 + 404/500 页面
   ├─ auth.js         # Discord OAuth2：授权跳转、回调换 token、服务器/身份组校验、登出
   ├─ session.js      # HMAC-SHA256 签名会话 cookie、cookie 解析、state cookie
   ├─ api.js          # 帖子列表/发布/删除、点赞、R2 图片读取与校验
   ├─ http.js         # json/fail/HttpError 等响应工具 + HTML 响应安全头
   └─ ui.js           # 全部页面：广场、登录、拒绝页，内联 CSS 与前端 JS
```

## 二、准备工作（需要你提供的值）

| 值 | 从哪里拿 | 是否必需 |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | Discord Developer Portal → 你的 Application → OAuth2 → Client ID | 必需 |
| `DISCORD_CLIENT_SECRET` | 同上 → OAuth2 → Reset Secret 后复制 | 必需 |
| `SESSION_SECRET` | 自己生成，例如 `openssl rand -hex 32` 或 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` | 必需 |
| `GUILD_ID` | Discord 开启开发者模式 → 服务器图标右键「复制服务器 ID」 | 必需 |
| `REQUIRED_ROLE_ID` | 服务器设置 → 身份组 → 右键「复制身份组 ID」 | 可选，留空=只要在服务器里就能进 |
| D1 `database_id` | `wrangler d1 create plaza` 的输出 | 必需（填进 wrangler.toml） |
| `PUBLIC_BASE_URL` | 例如 `https://plaza.xxx.workers.dev` 或自定义域名 | 可选，不填按请求 host 推断 |

## 三、部署步骤

```bash
cd plaza

# 0) 登录 Cloudflare
npx wrangler login

# 1) 建 D1，把输出的 database_id 填进 wrangler.toml
npx wrangler d1 create plaza

# 2) 建 R2 桶（名字要与 wrangler.toml 里的 bucket_name 一致）
npx wrangler r2 bucket create plaza-images

# 3) 建表（注意 --remote，不加只会写本地 sqlite）
npx wrangler d1 execute plaza --remote --file=schema.sql

# 4) 写 secrets（会交互式提示粘贴，不会进 git）
npx wrangler secret put SESSION_SECRET
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET

# 5) 在 wrangler.toml 的 [vars] 里填 GUILD_ID（和可选的 REQUIRED_ROLE_ID）

# 6) 部署
npx wrangler deploy
```

部署完会得到一个 `https://plaza.<你的子域>.workers.dev` 地址。

### 3.1 配置 Discord 回调地址

Developer Portal → 你的 Application → **OAuth2 → Redirects** → Add Redirect：

```
https://<你的域名>/auth/discord/callback
```

必须**逐字符一致**（https、没有结尾斜杠、路径全小写）。多个环境就加多条。

### 3.2 关于身份组校验（不需要机器人）

登录用的是用户自己的 access token + `guilds.members.read` 权限，调 `GET /users/@me/guilds/{GUILD_ID}/member` 就能读到角色，**不需要创建 bot、也不要把 bot 邀请进服务器**。

要卡身份组时，把身份组 ID 填到 `wrangler.toml` 的 `REQUIRED_ROLE_ID` 即可；留空表示「只要在这个服务器里就能进」。

> 注意：`guilds.members.read` 是读取成员信息的权限，属敏感 scope。应用没验证 / 服务器数较少时，上线前建议先用你自己的账号走一遍真机登录，确认能拿到成员数据。

### 3.3 绑定自定义域名（如 xiaolaohustudio.cc.cd）

Cloudflare Dashboard → Workers & Pages → plaza → **Settings → Domains & Routes → Add → Custom Domain**，填域名即可（域名需在同一账号下托管，Cloudflare 会自动加 CNAME）。

或者取消 `wrangler.toml` 末尾的 `[[routes]]` 注释再 `npx wrangler deploy`。

绑定后记得把 `PUBLIC_BASE_URL` 改成 `https://xiaolaohustudio.cc.cd`（或直接删掉这个变量让它自动推断），并把这个域名加到 Discord 的 Redirects 里，否则 OAuth 会因为 redirect_uri 不一致失败。

## 四、本地开发

```bash
# 写一个 .dev.vars（已在 .gitignore 里），内容：
#   DISCORD_CLIENT_ID=...
#   DISCORD_CLIENT_SECRET=...
#   SESSION_SECRET=dev-secret
#   GUILD_ID=...
#   REQUIRED_ROLE_ID=

npx wrangler d1 execute plaza --local --file=schema.sql
npx wrangler dev
```

本地回调地址要另外加到 Discord Redirects：`http://localhost:8787/auth/discord/callback`。

> 注意：会话 cookie 带 `Secure`。Chrome / Edge 把 `http://localhost` 视为安全上下文，可以正常写入；用 `127.0.0.1` 或局域网 IP 访问时可能存不下 cookie，表现为「登录后又变回未登录」。

## 五、本地自测（不需要 Cloudflare 账号）

```bash
node test/smoke.mjs     # 或 npm test
```

用 `node:sqlite` 在内存里模拟 D1、用 Map 模拟 R2，跑 35 项检查：页面渲染、OAuth 回调（Discord API 打桩）、进服务器/缺身份组判定、发帖校验、点赞幂等、删除权限、R2 取图头、状态码等。需要 Node 22+。

## 六、接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 广场页面（登录态直接渲染在 HTML 里） |
| GET | `/login` | 未登录引导页，已登录自动跳 `/` |
| GET | `/denied?reason=` | 被拒绝的原因页 |
| GET | `/auth/discord` | 跳 Discord 授权（scope: `identify guilds guilds.members.read`，带 state cookie） |
| GET | `/auth/discord/callback` | 换 token、校验服务器/身份组、签发会话 |
| GET | `/auth/logout` | 清 cookie 并回 `/login` |
| GET | `/api/me` | 当前登录用户（未登录返回 `user: null`） |
| GET | `/api/posts?page=1&type=all\|recipe\|image` | 列表，每页 20 条，按时间倒序，含 `liked` |
| POST | `/api/posts` | 发帖：`application/json`=配方；`multipart/form-data`=图片 |
| DELETE | `/api/posts/:id` | 删除自己的帖子（同时删 R2 图片和点赞记录） |
| POST | `/api/posts/:id/like` | 点赞 / 取消（同一用户幂等） |
| GET | `/img/:key` | 读 R2 图片，`Cache-Control: public, max-age=31536000, immutable` |

发帖字段：

- 配方（JSON）：`{ type:"recipe", title, prompt, negative, artists, note, model }`
- 图片（form-data）：`title`、`content`、`file`（PNG / JPEG / WebP，≤ 8MB）

长度上限：标题 120、内容/提示词 4000、负向 2000、画师标签 1000、备注 1000、模型 60。

错误响应统一 `{ "ok": false, "message": "..." }`，前端会 toast 出来。

## 七、部署时容易踩的坑

1. **`database_id` 没替换** → `wrangler deploy` 直接报错。必须先 `d1 create`。
2. **建表忘了 `--remote`** → 线上 500 `no such table: posts`。本地和远端是两套库。
3. **redirect_uri 不一致** → Discord 返回 `invalid_grant` 或直接 400。协议、域名、路径、结尾斜杠都要一致；换域名后 Discord 那边也要加。
4. **R2 桶名不一致** → 上传时报 `No such bucket`。
5. **只在 wrangler.toml 里写 secret** → 无效。`DISCORD_CLIENT_SECRET` 这类必须 `wrangler secret put`（或 `.dev.vars`），`[vars]` 里写的东西是明文可被任何人看到的。
6. **改了 `[vars]` 要重新 deploy 才生效**；secrets 是即时生效的。
7. **`guilds.members.read` 没在授权页勾上**（比如自己手拼 URL 漏了 scope）→ 成员接口返回 403/401，登录会跳到 `/denied?reason=member_check_failed`。
8. **不在服务器里** → 成员接口返回 404，跳到 `/denied?reason=not_in_guild`，这是正常判定，不是报错。
9. **Discord 的 guilds 列表有缓存**（会话内），刚加入服务器后可能要重新授权一次才能通过。
10. **Workers 请求体限制**：免费版 100MB，R2 上传时文件会进 Worker 内存（128MB 上限），所以前端限制 8MB 是安全的，别把上限调太大。
11. **图片是 immutable 缓存**：删帖后 R2 对象已删，但浏览器 / CDN 上的旧图可能还会显示一阵。
12. **`/denied` 返回 403** 是故意的，方便排查；如果你接了监控，注意别把它算成故障。
13. **没有做限流**：公开站点被刷发帖只受 D1 写入量限制。如果担心，可以在 Cloudflare 后台加 WAF 速率限制规则（例如 `POST /api/posts` 每分钟 10 次）。
14. **D1 免费额度**：每天 10 万行读、10 万行写；R2 免费 10GB 存储 + 免费出网。个人小站够用。

## 八、后续可加的东西（没做）

- 楼中楼评论 / 收藏
- 按画师标签搜索、按模型筛选
- 发帖频率限制（D1 计数 + 时间窗）
- 图片压缩 / 自动生成缩略图（Workers 里可用 `Image Resizing`，但需要付费计划）
- 举报与管理员删帖（现在删帖只能作者自己删）
