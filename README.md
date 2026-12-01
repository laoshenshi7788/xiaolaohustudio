# 小老虎studio

NovelAI 出图工作站：画风配方 + 节流队列 + 内置词库 + 图片逆向 + 对话助手 + 五步提示词工作流。

两种形态：

- **桌面版**：打包成单个 `小老虎studio.exe`，双击启动本机服务并自动打开浏览器界面，不需要装 Node。
- **网页版**：纯静态站点，打开即用，Key / 图片 / 配置全部留在你自己的浏览器里，服务器不采集、不存储。

![版本](https://img.shields.io/badge/version-1.0.0-d8a95f) ![平台](https://img.shields.io/badge/platform-Windows-lightgrey) ![许可](https://img.shields.io/badge/license-MIT-blue)

- 网页版：https://xiaolaohu-web.pages.dev
- 广场：https://xiaolaohustudio.cc.cd （Discord 登录后分享配方与作品，可匿名发布）
- 使用说明：`使用说明.md`
- 交付说明：`docs/交付说明.md`
- 未完成清单：`docs/未完成清单.md`
- 发布流程：`docs/版本与发布流程.md`

---

## 功能

**出图**
- 46 组画风配方（3D 写实 / 官方立绘 / 低饱和 / 厚涂 / 赛璐璐 / photorealism 等），一键套用
- 内置画师库（`artists.js` 50 位）+ 自定义画师导入：支持关键词与风格筛选，也能批量粘贴 / 上传 txt、json、csv 导入画师串（自动识别 `1.75::Artist:xxx::` 这类格式），自带 58 位自定义画师的开发机上合计 108 位
- 49,856 条 danbooru 词库（11 大类 / 132 子类，含「成人 → 成人向」），支持搜索、分类浏览、提示词模板
- 节流队列：按 NovelAI 的速率限制排队，出多少张都不用盯着
- 作品墙 / 图库：看大图、提示词、负面、种子、步数、CFG、采样器，批量下载 ZIP、批量删除
- 图片逆向：拖入 NovelAI 原始 PNG，读回完整参数；元数据被抹掉时可用本地视觉模型反推
- 运行统计：成功 / 失败计数、最近失败明细、队列状态

**多后端**
- 已接入：NovelAI 官方 / SD WebUI（A1111、Forge）/ ComfyUI / OpenAI 兼容图像接口（DALL·E、Grok）
- 实验性接入：RunningHub 云端 ComfyUI、Banana / Gemini / Imagen（代码与桩测试完成，未真机验证；日常出图用 NovelAI 或 OpenAI 兼容接口）
- 切换后端后，出图台的参数项会跟着变

**五步提示词工作流**（桌面版与网页版同一套规则）
- 链路：选配方 → 抽主体 → 定镜头 → 配负面 → 拼接
- 三种模式：遵循 / 发散 / 简洁
- 按 22 张 NovelAI 原图学到的 **15 个权重块**结构（配方前 6 块 + 样本后 9 块）
- token 区间 32–512，默认 220–280，优先填到样本中位 246
- 双版本：V4.5 用 `1.5::tag::`，V5 用 `1.5:tag`，按当前模型自动切换
- 规则本体在 `workflow-core.js`，桌面版 `workflow.js` 与网页版 `webapp/js/shim-workflow.js` 共用一份，两端输出逐字符一致（`tests/test-workflow-parity.js` 校验）

**成人词维度**
- 名单 `data/vocab/adult.json`，由 `scripts/build-adult-vocab.js` 从词库扫描生成：**允许 1,638 条，仅排除未成年相关 95 条**（按用户要求取消了近亲 / 非自愿 / 猎奇题材过滤；未成年是唯一保留的排除项）
- 分类树里对应「成人 → 成人向」1,638 条，词库页可按类浏览
- 开关：工作流页「成人词」下拉三档 —— 跟随描述（默认，描述里出现成人词才启用）/ 总是启用 / 关闭
- 与其他维度同一套规则：进检索候选、进维度候选展示、参与 token 补齐，排序时排在最后；关闭时连模板自带的成人权重块一起过滤

**其他**
- 自动探测本地代理（10808 / 7890 / 7897 等常见端口）
- PWA 支持，手机可添加到主屏
- 深色界面，支持窄屏

---

## 快速开始

### 方式一：直接用 exe

1. 下载并解压 `小老虎studio-v1.0.0-win64.zip`，**exe 和 `data/vocab/` 要放在一起**，只拿 exe 会让词库页和工作流的 tag 匹配变空
2. 双击 `小老虎studio.exe`，浏览器会自动打开 `http://127.0.0.1:7788`
3. 右上角「设置」→「出图后端」→ 选「NovelAI 官方」→ 填入 `pst-` 开头的持久化令牌
4. 国内网络要先有可用代理（见下文「代理」）

> **exe 无 Authenticode 签名**，Windows SmartScreen 首次运行会拦一下：点「更多信息」→「仍要运行」即可。

关闭浏览器窗口后，后台服务会自行退出。

### 方式二：从源码运行

```bash
git clone https://github.com/laoshenshi7788/xiaolaohustudio.git
cd nai-studio
npm install
node server.js
```

默认监听 `http://127.0.0.1:7788`。

### 方式三：网页版

打开 https://xiaolaohu-web.pages.dev 即用。Key、配置、图片全部存在浏览器 `localStorage` / `IndexedDB`，换设备时用「数据」页导出 / 导入 ZIP。

网页版源码在 `webapp/`，也可以自己部署：

```bash
npx wrangler pages deploy webapp --project-name=xiaolaohu-web --branch=main
```

Token 不要写进仓库，`webapp/.wrangler/` 已在 `.gitignore` 里。

---

## 配置

桌面版配置文件在 exe 同级 `data/config.json`，也可以直接在界面「设置」里改。

| 项 | 说明 |
|---|---|
| `apiKey` | NovelAI 持久化令牌，`pst-` 开头 |
| `proxy` | 代理地址，如 `http://127.0.0.1:10808` |
| `model` | 默认出图模型，`nai-diffusion-4-5-full` / `nai-diffusion-5-full` |
| `intervalSeconds` | 出图间隔（秒），默认 50，用于避开限速 |
| `llm.baseUrl` | 本地模型地址，如 `http://localhost:1235/v1` |
| `llm.model` | 本地模型名；视觉反推需要多模态模型 |
| `backend` | 当前出图后端：`novelai` / `sd-webui` / `comfyui` / `openai-image` |

网页版配置存在浏览器 `localStorage`（key 统一带 `xls_` 前缀），通过「设置」或「数据」页管理。

### 代理

NovelAI 在国内需要代理。程序启动时按顺序探测，谁通用谁：

- 配置里手动填的 `proxy`
- 环境变量 `HTTPS_PROXY` / `HTTP_PROXY`
- 常见端口：10808、7890、7897、10809、1080、8080

**代理要对本机进程全局生效**（v2rayN 用「系统代理」或 TUN 模式）。

---

## 构建

```bash
node build-exe.js
```

产出 `小老虎studio.exe`（约 88 MB，内含 Node 运行时，单文件免安装）。原理是 esbuild 把服务端打成单文件，再用 Node SEA 注入 node.exe，前端静态资源作为 assets 内嵌。

---

## 提示词增强（这轮新增）

- **打标模型（可选）**：设置里多一个「打标模型」输入框。填了模型名（例如自带 `### Input / ### Tags` 模板的 tag 专用小模型）后，抽主体这一步改走 `/completions`，描述直接变 tag 列表，程序只做词库校验、去冲突和维度补齐；留空则仍用通用模型按 JSON 作答。桌面版写在 `data/config.json` 的 `llm.taggerModel`，网页版存在 localStorage。
- **Danbooru 别名 / 蕴含**：`scripts/fetch-danbooru-meta.js` 从官方 `tag_aliases` / `tag_implications` 拉取，裁成 `data/vocab/tagmeta.json`（当前 11,150 条别名 / 10,949 条蕴含，797 KB）。别名把 `longhair` 这类写法映射回 `long_hair`；蕴含把 `kimono → japanese_clothes`、`bamboo_forest → bamboo` 这类「画到就该带」的词补齐，只在 token 有余量时补，并遵守成人词开关。
- **NSFW 分级 tag**：NSFW 模式会自动补 `nsfw`，对应 NovelAI V5 指南里「按画面内容显式标分级」的做法。
- **结构化输出**：本地端点若是 Ollama（11434 端口）会自动带 `response_format: json_schema`，减少「模型不吐 JSON」的失败；也可以用配置项 `llm.structured` 强制开关（LM Studio 这类对 schema 支持不稳的端点建议关）。
- **严格候选约束（默认开）**：抽主体时模型只能从候选里原样复制，候选外的词（girl、clothes 这类散文词）直接丢弃并通过 `outOfCandidates` 回报；要放宽可设 `llm.strictCandidates = false`。
- **快速模式（配打标模型时默认开）**：镜头/光线/构图与负面词不再调通用模型，改由程序按描述稳定挑选 + 官方 heavy 负面词，一次出图能省 10 秒以上；可用 `llm.fastDetails` 强制开关。
- **被丢弃的 tag 会回报**：抽主体接口返回 `dropped` / `droppedTags`，模型给出但词库里没有的词不再静默消失。

## 测试与检查

```bash
npm test     # 跑 tests/ 下所有 test-*.js + 静态资源完整性检查
npm run check # 全仓库 .js/.mjs 跑 node --check
```

`tests/run-all.js` 按顺序执行各测试并汇总 PASS / SKIP / FAIL，任一失败退出码为 1。

词库（`webapp/data/vocab/`、`data/vocab/`）被 `.gitignore` 排除，所以 CI 里通常没有。缺词库时相关测试会打印 `SKIP 缺词库` 并跳过断言、以 0 退出；本地有词库时断言照旧严格。

| 测试 | 覆盖 |
|---|---|
| `test-shim-core.js` | 网页版核心端点（bootstrap / config / backends / jobs / account / update-check / 404） |
| `test-shim-data.js` | 词库 / 画师 / 配方端点，与 `server.js` 逐字段对照 |
| `test-gallery.mjs` | zip 写读往返（CRC / EOCD）+ 图库端点冒烟 + 导入映射 |
| `test-v5-dual.js` | 46 条配方的 V4.5 → V5 权重转换 |
| `test-workflow-learned.js` | 学到的 token / tag / 15 权重块结构 |
| `test-workflow-adult.js` | 成人词名单、排除规则、分类树、检索放行、auto 判定 |
| `test-workflow-parity.js` | 桌面版与网页版 `assemble` 输出逐字符一致（V4.5/V5 × 成人词开/关） |
| `asset-check.js` | `public/` 与 `webapp/` 页面引用的本地 js / css 是否都存在 |

`tests/run-all.js` 会自动收进 `tests/` 下所有 `test-*.js` / `test-*.mjs`，新加测试不用改脚本（例如后端视图的 `test-backends.js`）。

CI 在 `.github/workflows/ci.yml`：ubuntu + Node 20/22 矩阵，跑语法检查、全部测试、静态资源检查。测试只用 Node 内置模块，仓库没有 lockfile 时跳过装依赖。

---

## 目录结构

```
nai-studio/
├── server.js          # 后端主文件（Express：出图队列、代理探测、词库/画师/配方接口）
├── agent.js           # 对话助手的 LLM 调用与工具定义
├── workflow.js        # 桌面版五步提示词流水线（调用 workflow-core）
├── workflow-core.js   # 工作流规则内核，桌面版与网页版共用一份
├── scheduler.js       # 定时任务调度
├── recipes.js         # 46 组画风配方（V4.5 串；V5 由 workflow-core 的 toV5Prompt() 现转）
├── artists.js         # 内置画师库（50 位 + 风格分组）
├── presets.js         # 模型列表、尺寸预设、提示词模板
├── quality-presets.js # 按模型版本区分的质量词 / 负面词
├── compose.js         # 提示词拼接与权重处理
├── methodology.js     # 方法论文本
├── build-exe.js       # 打包脚本（esbuild + Node SEA）
├── sea-config.json    # 打包内嵌清单
├── scripts/
│   └── build-adult-vocab.js   # 扫描词库生成 adult.json + 追加分类树
├── tests/             # 自测：run-all / syntax-check / asset-check + 各 test-*.js
├── docs/              # 交付说明、未完成清单、广场对接评估、版本与发布流程、接口文档
├── .github/workflows/ci.yml   # GitHub Actions
├── public/            # 桌面版前端页面（由 server.js 提供）
│   ├── index.html     # 出图主界面
│   ├── app.js         # 主逻辑
│   ├── style.css      # 全局样式
│   ├── workflow.html  # 五步工作流
│   ├── artists.html   # 画师库
│   ├── inspire.html   # 灵感（配方封面浏览）
│   ├── recipes.html   # 配方库
│   ├── gallery.html   # 图库（批量下载 / 删除）
│   ├── vocab.html     # 词库
│   ├── inspect.html   # 图片逆向
│   ├── agent.html     # 对话助手
│   ├── stats.html     # 运行统计
│   ├── backends.html  # 出图后端设置
│   ├── about.html     # 关于
│   └── docs.html      # API 文档
└── webapp/            # 纯前端网页版（静态部署，见 webapp/README.md）
```

桌面版运行时数据在 exe 同级 `data/`：`config.json`（含 Key）、`images/`、`vocab/`、`jobs.json`、`artists.custom.json`、`nai-studio.log`。

> 词库数据（`data/vocab/`）不随仓库发布。没有词库时「词库」页与工作流的 tag 匹配为空，其余功能不受影响。

---

## API

程序暴露一套本地 HTTP API，启动后访问 `/docs` 查看完整文档。请求需带 `Authorization: Bearer <令牌>`，令牌在设置页可查看。

---

## 更新检查

`server.js` 顶部的 `APP_INFO.repo` 指向本仓库，「设置 → 关于 → 检查更新」会读 GitHub Releases 的最新版本号做比对。发新版本时同步改 `version` 并打 tag（步骤见 `docs/版本与发布流程.md`）；fork 后请把 `repo` 改成你自己的 `用户名/仓库名`。

---

## 说明与限制

- 本工具只是各家出图 API 的本地客户端，**需要你自己的订阅和令牌**
- 请遵守 [NovelAI 服务条款](https://novelai.net/terms)：仅限个人使用，禁止转售、共享令牌、绕过限速
- 出图速度受官方速率限制，默认 50 秒间隔是保守值，不要调太低
- 国内网络必须先有可用代理，否则连不上
- 桌面版仅支持 Windows（打包依赖 Node SEA）；网页版跨平台，但视觉反推、部分桌面接口不可用，定时任务只在页面打开期间生效
- 网页版导出的 ZIP 含配置（可能含 Key），不要发到公开群
- **exe 无 Authenticode 签名**，首次运行 SmartScreen 会提示「未知发布者」，选「仍要运行」
- token 数是浏览器内近似估算，不是 NovelAI 真实的 T5 分词，实际消耗以官方返回为准

## 许可

MIT
