# 小老虎studio · 纯前端网页版

线上地址：https://xiaolaohu-web.pages.dev
完整使用说明见 `../nai-studio/docs/交付说明.md`。

## 提示词工作流

`js/shim-workflow.js` 在浏览器内实现 `POST /api/workflow/step` 与 `GET /api/workflow/options`：五步链（选配方 / 抽主体 / 定镜头 / 配负面 / 拼接），token 区间 32–512，按 22 张 NovelAI 样本学到 15 个权重块结构，V4.5 / V5 权重语法自动切换。

规则本体在 `js/workflow-core.js`（桌面版 `workflow-core.js` 的同一份副本），桌面版 `workflow.js` 也调它，所以两边输出一致。加载顺序：`workflow-core.js → shim-workflow.js`，否则 `shim-workflow.js` 会直接报错退出。改动规则时两个副本要一起改，并跑仓库根目录的 `test-workflow-parity.js`。

## 数据类页面（词库 / 画师库 / 配方 / 灵感）

由 `js/shim-data.js`（依赖公共契约层 `js/shim-base.js`）在浏览器内本地实现 `/api/vocab/*`、`/api/artists*`、`/api/recipes*` 端点，响应结构与桌面版 `server.js` 逐字段一致。页面脚本加载顺序：`shim-base.js → shim-data.js → lib-bundle.js → 页面内联脚本`。

### 数据来源

| 数据 | 来源 | 位置 |
| --- | --- | --- |
| danbooru 标签（49,856 条，3.2MB） | 桌面版词库导出 | `data/vocab/danbooru.json`，首次访问 fetch + JSON.parse（本机实测约 50–300ms），随后常驻内存缓存 |
| 分类树 | 桌面版词库导出 | `data/vocab/tree.json`（11 个大类，含「成人 → 成人向」） |
| 成人词名单 | `scripts/build-adult-vocab.js` 生成 | `data/vocab/adult.json`（允许 1,634 / 排除 99），工作流 adult 开关读它 |
| 提示词模板 | 桌面版词库导出 | `data/vocab/templates.json` |
| 内置画师 CATALOG / 风格分组 | nai-studio/artists.js | `js/lib-bundle.js`（`window.__libs.artists`） |
| 成品配方 RECIPES / 分类 | nai-studio/recipes.js | `js/lib-bundle.js`（`window.__libs.recipes`） |
| 自定义画师 | 用户在画师库页导入 | `localStorage`（见下表） |

### localStorage key 清单

所有 key 由 shim-base 统一加前缀 `xls_`：

| key（含前缀） | 内容 | 写入时机 |
| --- | --- | --- |
| `xls_artists.custom` | 自定义画师数组（tag/cn/style/desc/kw/weight/hot） | 画师库页「导入画师串」确认后 |
| `xls_artists.verify-cache` | Danbooru 画师核验结果缓存（6 小时 TTL） | 画师卡片点「校验」后 |

### 端点实现清单

- `GET /api/vocab/stats` / `tree` / `templates` / `search?q&mode&limit&offset&minHot` —— 检索逻辑与 server.js 完全一致（精确 5 分 > 前缀 4 分 > 包含 3 分 > 多词兜底 1 分，热度次序排序）
- `GET /api/recipes?category=` / `GET /api/recipes/:id?subject=` —— id 端点会把 subject 拼到配方串尾部
- `GET /api/artists?q&style&limit&offset` —— 内置 + 自定义合并，同 tag 自定义覆盖内置；返回带 danbooru/safebooru/pixiv 外链
- `POST /api/artists/import`（mode: append/replace，上限 2000 条）—— 存 localStorage，无文件备份机制
- `GET /api/artists/verify/:tag` —— 浏览器直连 `danbooru.donmai.us/tags.json`（无后端代理，依赖该站 CORS 与本机网络），失败返回明确提示
- `GET /api/artists/import-template` —— 网页版由页面本地 Blob 生成下载
- `POST /api/vision-tags` —— **浏览器直连** OpenAI 兼容多模态接口（配置复用 `llm.baseUrl` / `llm.model` / `llm.apiKey`，默认 `http://localhost:11434/v1` + `qwen2.5vl`）；要求模型输出 `{"tags":[...]}`，CORS / 45 秒超时 / 非 JSON 均返回中文可操作提示

### 已知限制

- 词库 JSON 每次页面刷新重新加载（内存缓存不跨页面刷新；如需持久可后续加 IndexedDB）
- 画师「校验」在无法直连 Danbooru 的网络环境会失败（桌面版走本机代理则可用）
- 灵感页封面为 `images/cover-*.webp`（520px / q74，约 0.5 MB）；没有封面的配方回退渐变
- `POST /api/vision-tags` 依赖本机多模态服务：Ollama 需设 `OLLAMA_ORIGINS=*` 并重启，LM Studio 需开启 CORS；HTTPS 页面不能直连 `http://` 本地接口（混合内容会拦截）
