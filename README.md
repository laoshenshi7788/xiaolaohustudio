# 小老虎studio

NovelAI 本地出图工作站：画师串配方 + 节流队列 + 内置词库 + 图片逆向 + 对话助手 + 五步提示词工作流。

打包成单个 exe，双击即用，不需要装 Node、不需要开命令行窗口；同时提供纯前端网页版，数据全部留在浏览器本地。

![版本](https://img.shields.io/badge/version-1.0.0-d8a95f) ![平台](https://img.shields.io/badge/platform-Windows-lightgrey) ![许可](https://img.shields.io/badge/license-MIT-blue)

- 网页版：https://xiaolaohu-web.pages.dev
- 使用说明：`使用说明.md`
- 交付说明：`docs/交付说明.md`
- 未完成清单：`docs/未完成清单.md`

---

## 功能

**出图**
- 46 组现成画风配方（3D 写实 / 官方立绘 / 低饱和 / 厚涂 / 赛璐璐 /  photorealism 等），一键套用
- 画师串预设 + 手动微调，实时看到最终提示词
- 节流队列：自动按 NovelAI 的速率限制排队，开多少张都不用盯着
- 实时作品墙，点击看大图、参数、种子
- 多后端：NovelAI 官方 / SD WebUI / ComfyUI / OpenAI 兼容图像接口，设置里切换

**工作流**
- 五步链：选配方 → 抽主体 → 定镜头 → 配负面 → 拼接
- 三种模式：遵循 / 发散 / 简洁
- token 区间 32–512，默认 220–280；按 22 张样本学到 15 个权重块结构
- V4.5 / V5 权重语法自动切换

**素材**
- 内置 danbooru 词库 49,856 条（10 大类 / 131 子类），支持搜索、分类浏览、提示词模板
- 画师库 108 位内置画师，支持关键词、风格筛选
- 画师串导入：批量粘贴、上传 txt/json/csv、自动识别 `1.75::Artist:xxx::` 等格式

**辅助**
- 图片逆向：拖入 NovelAI 原始 PNG，读回提示词、负面、种子、步数、CFG、采样器
- AI 视觉反推：图片被抹掉元数据时，用本地视觉模型（LM Studio / Ollama）反推提示词
- 对话助手：自然语言改提示词、挑配方、调参数、直接出图（LLM function calling）
- 运行统计：成功/失败计数、最近失败明细

**其他**
- 自动检测本地代理（10808 / 7890 / 7897 等常见端口）
- PWA 支持，手机/模拟器可添加到主屏
- 深色界面，支持窄屏

---

## 快速开始

### 方式一：直接用 exe

1. 下载 `小老虎studio.exe`
2. 双击运行，浏览器会自动打开界面
3. 在设置里填入 NovelAI API Key
4. **国内网络必须先开代理**，程序会自动探测

关闭浏览器窗口即停止服务。

### 方式二：从源码运行

```bash
git clone <repo-url>
cd nai-studio
npm install
node server.js
```

默认监听 `http://127.0.0.1:7788`。

### 方式三：网页版

打开 https://xiaolaohu-web.pages.dev 即用；Key、配置、图片全部存在浏览器 `localStorage` / `IndexedDB`，服务器不采集、不存储。换设备用「数据」页导出 / 导入 ZIP。

网页版源码在 `webapp/`，可直接部署到任意静态服务器：

```bash
npx wrangler pages deploy webapp --project-name=xiaolaohu-web --branch=main
```

---

## 配置

配置文件在 exe 同级的 `data/config.json`，也可以在界面「设置」里改。

| 项 | 说明 |
|---|---|
| `apiKey` | NovelAI 的持久化令牌（设置页可获取） |
| `proxy` | 代理地址，如 `http://127.0.0.1:10808` |
| `model` | 默认出图模型，`nai-diffusion-4-5-full` / `nai-diffusion-5-full` |
| `intervalSeconds` | 出图间隔（秒），默认 50，用于避开限速 |
| `llm.baseUrl` | 本地模型地址，如 `http://localhost:1235/v1` |
| `llm.model` | 本地模型名，视觉反推需要多模态模型 |

### 代理

NovelAI 在国内需要代理。程序启动时会自动探测以下地址，谁通用谁：

- 配置里手动填的 `proxy`
- 环境变量 `HTTPS_PROXY` / `HTTP_PROXY`
- 常见端口：10808、7890、7897、10809、1080、8080

**必须让代理对本机进程全局生效**（v2rayN 用「系统代理」模式，或 TUN 模式）。

---

## 打包

```bash
node build-exe.js
```

产出 `小老虎studio.exe`（约 86 MB，内含 Node 运行时，单文件免安装）。

原理：esbuild 把服务端打成单文件，再用 Node SEA 注入到 node.exe 里，静态资源作为 assets 内嵌。

---

## 目录结构

```
nai-studio/
├── server.js          # 后端主文件（Express，含出图队列、代理探测、词库接口）
├── agent.js           # 对话助手与工作流的 LLM 调用与工具定义
├── workflow.js        # 五步提示词流水线（选配方→挑tag→定镜头→配负面→拼接）
├── workflow-core.js   # 工作流规则内核（桌面版与网页版共用：权重块模板/token/排序）
├── scheduler.js       # 定时任务调度
├── recipes.js         # 46 组画风配方
├── artists.js         # 108 位内置画师
├── presets.js         # 模型列表、尺寸预设、提示词模板
├── quality-presets.js # 按模型版本区分的质量词 / 负面词
├── compose.js         # 提示词拼接与权重处理
├── methodology.js     # 方法论文本
├── build-exe.js       # 打包脚本
├── sea-config.json    # 打包内嵌清单
└── public/            # 前端页面
    ├── index.html     # 出图主界面
    ├── app.js         # 主逻辑
    ├── style.css      # 全局样式
    ├── artists.html   # 画师库
    ├── inspire.html   # 灵感（配方封面浏览）
    ├── recipes.html   # 配方库
    ├── gallery.html   # 图库（批量下载 / 批量删除）
    ├── vocab.html     # 词库
    ├── inspect.html   # 图片逆向
    ├── agent.html     # 对话助手（三模式 + 定时任务）
    ├── stats.html     # 运行统计
    ├── about.html     # 关于
    └── docs.html      # API 文档
```

运行时数据在 exe 同级 `data/`：`config.json`、`images/`、`vocab/`、`jobs.json`、`artists.custom.json`、`nai-studio.log`。

> 词库数据（`data/vocab/`）不随仓库发布。没有词库时「词库」页与工作流的 tag 匹配为空，其余功能不受影响。

---

## API

程序暴露了一套本地 HTTP API，可以给外部程序或模型调用。启动后访问 `/docs` 查看完整文档，请求需带 `Authorization: Bearer <令牌>`。

---

## 更新检查

`server.js` 顶部的 `APP_INFO.repo` 已指向本仓库，「设置 → 关于 → 检查更新」会读取 GitHub Releases 最新版本号做比对。发布新版本时同步改 `version` 并打 tag；fork 后请把 `repo` 改成你自己的 `用户名/仓库名`。

---

## 说明与限制

- 本工具只是 NovelAI 官方 API 的本地客户端，**需要你自己的付费订阅和 API 令牌**
- 请遵守 [NovelAI 服务条款](https://novelai.net/terms)：仅限个人使用，禁止转售、共享令牌、绕过限速
- 出图速度受官方速率限制，默认间隔 50 秒是保守值，不要调太低
- 国内网络环境必须先有可用代理，否则一切功能都连不上
- 桌面版仅支持 Windows（打包依赖 Node SEA）；网页版跨平台，但部分桌面接口不可用
- exe 未做代码签名，首次运行可能被 SmartScreen 提示「未知发布者」

## 许可

MIT
