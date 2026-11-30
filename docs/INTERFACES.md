# st-chatu8（智绘姬）对外接口逆向清单

> 逆向对象：`E:/迅雷下载/st-chatu8-main.zip` → `index.js`（esbuild 打包产物，119101 行 / 5.3 MB，SillyTavern 扩展）
> 方法：全量提取 `fetch(` / 模板字符串 URL / API 路径字面量，再逐个回到源码上下文核对用途、鉴权与配置键。
> 目的：为 nai-studio 的「多出图后端」选型提供依据。用户要求「不只是 SD，插件里有什么接口都放上去」，故本表同时收录 LLM / 翻译 / TTS / ASR / 词库 / 宿主内部 API。
>
> 约定：`{base}` 表示用户可配置的服务地址；`ST` 表示 SillyTavern 服务端（插件运行在酒馆里，很多调用是打给宿主的 `/api/*` 代理，而非直接打给第三方）。

---

## A. 出图 —— 主生成接口

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| NovelAI 官方生图 | 文生图 / 图生图 / Vibe Transfer，返回 zip（内含 `image_0.png`） | `POST https://image.novelai.net/ai/generate-image` | `Authorization: Bearer <pst-...>` | `novelaiApi`、`novelaimode`、`novelai_sampler`、`novelai_width/height/steps/seed`、`nai3Scale`、`cfg_rescale`、`sm`、`dyn`、`Schedule` | 出图 | **已接入（默认）**。nai-studio 原本就直连此端点，本次原样迁入 `backends.js` 的 `novelai` 分支 |
| NovelAI 第三方站点 | 同一协议的镜像 / 中转，带多候选 URL 自动回退与缓存 | `POST {novelaiOtherSite}/ai/generate-image`（也允许站点本身已含路径） | 同上 | `novelaisite` 选「第三方」、`novelaiOtherSite`（默认 `http://localhost:9696/get-new-token` 风格的 token 服务） | 出图 | **待接入**。nai-studio 的 `cfg.proxy` 已能覆盖代理场景；第三方站点只要允许覆盖 baseUrl 即可，未做多候选回退 |
| NovelAI 额度查询 | 开跑前置探活 / 查 tier、点数、Anlas | `GET https://image.novelai.net/user/subscription` | `Authorization: Bearer` | `novelaiApi` | 出图（辅助） | **已接入**。对应 nai-studio 的 `ACCOUNT_URL` 与 `preflight()`、`/api/account` |
| NovelAI Vibe 编码 | 把参考图编码成 vibe 向量，供生图时传入 | `POST {base}/ai/encode-vibe` | `Authorization: Bearer` | 同 NovelAI 主接口 | 出图（辅助） | 待接入。nai-studio 的 `references` 目前直接把 base64 塞进 `reference_image_multiple`，由 NovelAI 服务端编码，不需要单独调用 |
| NovelAI 酒馆代理 | 走 SillyTavern 服务端转发，绕过浏览器跨域 | `POST {ST}/api/novelai/generate-image` | ST CSRF token（`getRequestHeaders(window.token)`） | `client = "jiuguan"`、酒馆自身已配好 NAI key | 出图 | **不适用**。nai-studio 是独立 Node 服务，不在酒馆进程内，没有 `/api/novelai/*` 这个宿主；等价能力已由直连分支覆盖 |
| NovelAI token 获取 | 本地小工具换取 access token | `GET {novelaiOtherSite}`（默认 `http://localhost:9696/get-new-token`） | 通常无 | `novelaiOtherSite` | 出图（辅助） | 待接入。属于第三方站点配套工具，与出图主链路可解耦 |
| SD WebUI / A1111 / Forge 直连 | 文生图，响应 `images[0]` 为 base64 PNG | `POST {sdUrl}/sdapi/v1/txt2img` | `Authorization: Basic base64(st_chatu8_sd_auth)`（可空） | `sdUrl`（默认 `http://localhost:7860`）、`st_chatu8_sd_auth`、`sd_cwidth/cheight/csteps/cseed`、`sdCfgScale`、`sd_cchatu_8_samplerName`、`sd_cchatu_8_model`（走 `override_settings.sd_model_checkpoint`）、`client = "browser"` | 出图 | **已接入（`sd-webui`）**。参数可完整映射 prompt / negative_prompt / width / height / steps / cfg_scale / sampler_name / seed / 模型 |
| SD WebUI 酒馆代理 | 同上，但由酒馆服务端转发 | `POST {ST}/api/sd/generate`（body 内带 `url`、`auth`） | ST CSRF token | `client = "jiuguan"` | 出图 | 不适用，同上；`sd-webui` 分支直接打目标地址，无需宿主 |
| ComfyUI 提交 / 轮询 / 取图 | 提交 workflow 并轮询结果 | `POST {comfyuiUrl}/prompt` → `GET {comfyuiUrl}/history/{prompt_id}`（或 `/mgpu/history/{id}`）→ `GET {comfyuiUrl}/view?filename=...&subfolder=...&type=...` | 无（可选自定义 header） | `comfyuiUrl`（默认 `http://localhost:8188`）、`workers` / `worker` / `workerid`（内置 workflow JSON）、`MODEL_NAME`、`comfyuisamplerName`、`comfyui_scheduler`、`comfyui_vae`、`comfyuiCLIPName`、`comfyui_width/height/steps/seed`、`cfg_comfyui`、`comfyui_timeout` | 出图 | **已接入（`comfyui` 最小版）**。插件自带完整 workflow（`KSampler` / `CheckpointLoaderSimple` / `CLIPTextEncode` / `EmptyLatentImage` / `VAEDecode` / `SaveImage`），但默认工作流依赖 `WeiLinComfyUIPromptToLorasOnly` 等第三方节点，故本次改用等价的纯内置节点精简版，并支持 `/object_info` 自动挑 checkpoint |
| ComfyUI 图片上传 / 状态 / 中断 | 图生图上传、探活、取消 | `POST {comfyuiUrl}/upload/image`、`GET {comfyuiUrl}/system_stats`、`GET {comfyuiUrl}/object_info`、`POST {comfyuiUrl}/queue`、`POST {comfyuiUrl}/interrupt`（`/api/interrupt`）、`GET {comfyuiUrl}/mgpu/status`、`POST {comfyuiUrl}/mgpu/interrupt` | 无 | 同上 | 出图（辅助） | 部分接入。`system_stats` 用于「测试连接」、`object_info` 用于自动取 checkpoint；上传 / 中断 / 多卡 mgpu 未接，nai-studio 暂无图生图队列与多卡调度 |
| 酒馆 ComfyUI 代理 | 宿主侧转发与元数据 | `POST {ST}/api/sd/comfy/generate`、`/api/sd/comfy/ping`、`/api/sd/comfy/models`、`/api/sd/comfy/samplers`、`/api/sd/comfy/vaes`、`/api/sd/comfy/schedulers` | ST CSRF token | 酒馆开启 SD 扩展 | 出图（辅助） | 不适用。`comfyui` 分支直连 ComfyUI 自带 `/object_info`，信息更全 |
| Banana / Gemini 图像生成 | 多模态对话式出图（Gemini / Imagen），支持参考图、多轮会话、修图 | `POST {banana.apiUrl}/v1/chat/completions`（Gemini 路径）、`POST {banana.apiUrl}/v1beta/models/{model}`（Imagen `predict` 风格，body `instances[].prompt` + `parameters.sampleCount/aspectRatio`） | `Authorization: Bearer <banana.apiKey>` | `banana.apiUrl`（默认 `http://localhost:8008`，文档示例 `https://generativelanguage.googleapis.com`）、`banana.apiKey`、`banana.model` / `editModel` / `videoModel`、`banana.aspectRatio`、`banana.imageSize`、`banana.conversationPresets` | 出图 | **待接入（已留占位）**。响应是 `candidates[].content.parts[].inline_data` 结构，且强依赖多轮会话预设，与 nai-studio 的「提示词 → 图片 Buffer」契约差异较大；但 apiUrl 可指向任意 OpenAI 兼容网关，后续可扩展 |
| Grok / OpenAI 原生图像接口 | DALL·E 风格的纯文生图 / 修图 | `POST {base}/v1/images/generations`、`POST {base}/v1/images/edits`（multipart 或 JSON，可带 `response_format`） | `Authorization: Bearer` | `banana.useGrokFormat = "true"`、`banana.grokGenerationsEndpoint` / `grokEditsEndpoint` / `grokCustomEndpoint`、`banana.grokResponseFormat`、`banana.grokRefImageParam` | 出图 | **已接入（`openai-image`）**。响应 `data[0].b64_json` 或 `url` 可直接解成图片 Buffer，尺寸 / 提示词 / 模型可映射；修图 / 参考图参数未接 |
| RunningHub 云端 ComfyUI | 提交云端 workflow、轮询、下载产物、账户状态 | `POST https://www.runninghub.ai/openapi/v2/run/workflow/{workflowId}`、`POST https://www.runninghub.ai/openapi/v2/query`、`GET https://www.runninghub.ai/openapi/v2/queue/status`、`POST https://www.runninghub.ai/task/openapi/upload`、`POST https://www.runninghub.ai/task/openapi/cancel`、`POST https://www.runninghub.ai/uc/openapi/accountStatus` | `Authorization: Bearer <runninghub_apiKey>`（body / header 中带 apiKey） | `runninghub_apiKey`、`runninghub_workflowId`、`runninghub_model`、`runninghub_sampler_name`、`runninghub_scheduler`、`runninghub_vae`、`runninghub_clip_name`、`runninghub_size/width/height/steps/seed/cfg`、`runninghub_instance_type`、`runninghub_workers` | 出图 | **待接入（已留占位）**。异步任务模型 + 素材上传 + 自定义节点映射，改造量最大；且需要云端账号 |
| Google Vertex AI（Imagen 类） | 用服务账号换 token 后调 Gemini / Imagen | `POST https://oauth2.googleapis.com/token`（JWT bearer grant）、`POST https://{loc}-aiplatform.googleapis.com/v1/projects/{project}/locations/{loc}/publishers/google/models/{model}:generateContent`（或 `streamGenerateContent?alt=sse`，`global` 时用 `https://aiplatform.googleapis.com`） | OAuth2 service account JWT（RS256，`client_email` + `private_key`）→ Bearer | `llm_profiles[].channel_type = "vertex"`、`vertex_credentials`、`vertex_location`、`vertex_model`（默认 `gemini-2.5-flash`） | 出图 / LLM | 待接入。签名要用 WebCrypto / RSA，nai-studio 服务端可用 `crypto.createSign` 实现，但当前仅做 LLM 编排，未做出图 |
| 云端排队（HF Space） | 多人共享同一 NAI key 时排队取锁 | `POST {cloudQueueUrl}/join-queue`、`GET {cloudQueueUrl}/my-turn?key_hash=&user_id=&task_id=`、`POST {cloudQueueUrl}/complete`、`POST {cloudQueueUrl}/leave-queue` | `key_hash` / `user_id` / `task_id` / `lock_token`（无标准鉴权） | `enableCloudQueue`、`cloudQueueUrl`（默认 `https://st-chatu-novelai-queue.hf.space`）、`cloudQueueTimeout`、`cloudQueueGreeting` | 出图（辅助） | 待接入。nai-studio 是单人本地工作站，自带节流队列（`intervalSeconds`），不需要共享 key 排队 |

## B. 出图 —— 元数据 / 模型切换类

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| SD WebUI 选项 / 进度 | 读当前 checkpoint、切换模型后等加载完成 | `GET/POST {sdUrl}/sdapi/v1/options`、`GET {sdUrl}/sdapi/v1/progress` | `Authorization: Basic`（部分实现漏带） | `sdUrl`、`st_chatu8_sd_auth` | 出图（辅助） | 部分接入。`sd-webui` 用 `override_settings.sd_model_checkpoint` 单次请求内切模型；`/sdapi/v1/options` 用于「测试连接」 |
| SD WebUI 元数据 | 拉模型 / 采样器 / VAE / 调度器 / 放大器 / LoRA 列表 | `{sdUrl}/sdapi/v1/sd-models`、`/samplers`、`/sd-vae`、`/schedulers`、`/upscalers`、`/latent-upscale-modes`、`/loras` | `Authorization: Basic` | 同上 | 出图（辅助） | 待接入。设置页目前用手工输入模型 / 采样器；后续可做成下拉自动拉取 |
| 酒馆 SD 元数据代理 | 宿主侧同源转发 | `{ST}/api/sd/get-model`、`/api/sd/set-model`、`/api/sd/models`、`/api/sd/samplers`、`/api/sd/vaes`、`/api/sd/schedulers`、`/api/sd/upscalers` | ST CSRF token | 酒馆 SD 扩展 | 出图（辅助） | 不适用，同 A 节宿主代理 |

## C. LLM（文本生成 / 编排）

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| OpenAI 兼容 Chat Completions | 提示词扩写 / 角色设计 / 标签修改 / 总结 / 助手 / 视材准备 / 视频脚本 | `POST {api_url}/chat/completions`（`api_url` 去尾斜杠后拼接；另有固定 `/v1/chat/completions` 路径） | `Authorization: Bearer <api_key>`（可空，本地模型） | `llm_profiles[].api_url`（示例 `https://api.openai.com/v1`）、`api_key`、`model`、`temperature`、`top_p`、`max_tokens`、`stream`、`bypass_proxy`、`custom_headers`、`custom_body_params`、`channel_type`；另有 `chatu8_ai_assistant.api_url/api_key/model` 与 `llm_request_type_configs` 按任务类型分派 profile | LLM | **可复用（不强制实现）**。nai-studio 已有 `cfg.llm.baseUrl` + `/api/llm/models` + `/api/llm/test` + `agent.js` / `workflow.js` / `scheduler.js` 全套编排，填同一个 baseUrl 即可；插件的「按任务类型分派多个 profile」是可扩展点 |
| OpenAI 兼容模型列表 | 拉取可用模型，填设置页下拉 | `GET {api_url}/models`（代码里有「直连」与「酒馆代理」两条路径） | Bearer | 同上；`bypass_proxy` 决定直连还是走 `{ST}/api/backends/chat-completions/status` | LLM | **已复用**。对应 nai-studio 的 `GET /api/llm/models` |
| 酒馆 Chat Completions 后端 | 宿主侧转发与状态探测 | `{ST}/api/backends/chat-completions/generate`、`GET {ST}/api/backends/chat-completions/status` | ST CSRF token | `bypass_proxy = false` 时 | LLM | 不适用。nai-studio 无宿主，统一走 `netFetch` 直连 |
| Token 计数 | 估算上下文长度 | `GET {ST}/api/tokenizers/openai/count?model=...` | ST CSRF token | — | LLM | 待接入。nai-studio 目前不裁上下文 |
| Vertex AI Gemini | OpenAI 格式转 Gemini `contents` 后调用 | `POST https://{loc}-aiplatform.googleapis.com/v1/projects/{project}/locations/{loc}/publishers/google/models/{model}:generateContent` | OAuth2 Bearer | `vertex_credentials` / `vertex_location` / `vertex_model` | LLM | 待接入。见 A 节 Vertex 行；若接了 RSA 签名，可直接把 `cfg.llm` 扩出 `channel_type: "vertex"` |

## D. 翻译

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 标签 / 字段翻译 | 把英文 Danbooru tag 批量翻成中文（要求模型只回 JSON 字典） | **无独立端点**，复用 C 节 `{api_url}/chat/completions` | Bearer | `translation_model`（默认 `mistral`）、`translation_system_prompt`、`llm_request_type_configs.translation.api_profile` | 翻译 | **可复用**。nai-studio 的 `cfg.llm` + `/api/vocab/*` 已具备同等能力；把 `translation_system_prompt` 那条系统提示词配置化即可，不需要新 HTTP 接口 |
| 图片编辑框内翻译 | 编辑器里选中 tag → 翻译 | 同上（`callTranslation()`） | Bearer | 同上 | 翻译 | 可复用，同上 |

## E. TTS（语音合成）

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| Parrot / Chat TTS | 文本转语音，SSE 流式返回音频 URL 或 data URI | `POST {chatBase}/api/chat`（multipart：`audio` / `history` / `systemPrompt` / `voice` / `temperature` / `topP` / `enableAudio` / `inlineAudio`） | `X-TOTP-Code`（由 `TOTP_SECRET` 本地生成 TOTP） | `TTS_CONFIG.chatServerUrls`、`TTS_CONFIG.TOTP_SECRET`、`voice`、`systemPrompt`、`temperature`、`topP`、`inlineAudio` | TTS | 待接入。nai-studio 无语音播放 / SSE 消费链路，且依赖作者私有 TOTP 服务 |
| TTS 负载均衡 | 按延迟挑一个可用节点 | `GET https://st-chatu-load-balancer.hf.space/api/pick-server` | `X-TOTP-Code` | `TTS_CONFIG.lbServerUrl`（默认同上）、`TOTP_SECRET` | TTS（辅助） | 待接入，同上 |
| Edge TTS 代理 | 免费 Edge 语音 | `POST https://edge.damoshen123.workers.dev/tts`、`POST http://5.45.99.149:8075/tts` | 无（代理自带） | `EDGE_TTS_CONFIG.proxyServers`、`voice`（默认 `zh-CN-XiaoxiaoNeural`）、`style` / `rate` / `pitch` / `volume` / `format` | TTS | 待接入。接口最简单，若将来要做朗读，这是首选；但属于作者公共服务，稳定性不由己 |

## F. ASR / 语音输入

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen3-ASR（Gradio） | 麦克风 / 录音转文字（VAD 或按住说话） | `POST {asrBase}/gradio_api/upload`、`POST {asrBase}/gradio_api/call/asr_inference`、`GET {asrBase}/gradio_api/call/asr_inference/{event_id}`（SSE 取结果） | 无（公共 Gradio Space） | `asr.asrServerUrl`（默认 `https://qwen-qwen3-asr-demo.ms.show`）、`asr.mode`、`asr.language`、`asr.silenceTimeout`、`asr.vadThreshold`、`asr.maxKeepDuration` | 其它（ASR） | 待接入。浏览器录音 / VAD 是前端能力，nai-studio 无麦克风采集链路 |

## G. 词库 / 宿主内部 / 其它

| 接口名 | 用途 | 端点 / URL | 鉴权方式 | 需要的配置 | 类别 | 能否直接接进 nai-studio 及原因 |
| --- | --- | --- | --- | --- | --- | --- |
| Danbooru tag 词库 | 标签联想、热度、中文翻译 | nai-studio 侧：`GET https://danbooru.donmai.us/tags.json`；插件侧：`GET {extensionFolderPath}/tagData/{fileName}`（本地静态 JSON，如 `danbooru_tag`） | 无 | 插件：`TAG_DATA_PATH`、`vocabulary_search_*`；nai-studio：`DANBOORU_URL` | 其它（词库） | **已复用**。nai-studio 的 `/api/vocab/*` + `/api/artists/verify/:tag` 已覆盖；插件用的是随包静态词库，无外部 HTTP 依赖 |
| 密钥托管 | 把 NAI key 存到酒馆 secrets | `{ST}/api/secrets/read`、`/write`、`/delete`、`/rotate` | ST CSRF token | — | 其它 | 不适用。nai-studio 自己用 `data/config.json` 存 `cfg.apiKey` / `cfg.backends.*.apiKey` |
| 图片库 | 作品上传 / 列表 / 删除 | `{ST}/api/images/upload`、`/api/images/list`、`/api/images/delete` | ST CSRF token | — | 其它 | 不适用。nai-studio 有自己的 `data/images` + `/api/gallery*` |
| 静图读取 | 读本地图片 / 缩略图 / 用户图片目录 | `GET /{imagePath}`、`{ST}/user/images/{CONFIG_FOLDER}/{file}` | ST CSRF token | — | 其它 | 不适用。nai-studio 用 `/images/*` 静态路由 |
| CSRF / 扩展更新 / 安装 | 宿主运维 | `GET {ST}/csrf-token`、`POST {ST}/api/extensions/update`（`REINSTALL_GIT_URL = https://github.com/damoshen123/st-chatu8.git`） | CSRF token | — | 其它 | 不适用，宿主专属 |
| 版本更新检查 | 比对 manifest 提示升级 | `GET https://raw.githubusercontent.com/damoshen123/st-chatu8/master/manifest.json?t=...`、本地 `{extensionFolderPath}/manifest.json` | 无 | — | 其它 | 部分对应。nai-studio 有 `GET /api/update-check` 与 `GET /api/app-info`，但检查的是自身版本，来源不同 |
| CDN 依赖 | 动态加载 Markdown 渲染器 | `GET https://cdn.jsdelivr.net/npm/marked@11.1.1/marked.min.js` | 无 | — | 其它 | 不需要。SEA 单文件打包要求零外部运行时依赖 |
| 设置页 / 文档静态资源 | 插件 UI 分片 | `{extensionFolderPath}/settings.html`、`{extensionFolderPath}/html/settings/{tabId}.html` | — | — | 其它 | 不适用 |

---

## 核实结论：常见猜测里哪些真的存在

逆向时按用户提示逐个查证，结论如下（避免照抄猜测）：

- **AI Horde**：全文未出现 `stablehorde` / `aihorde` / `/v2/generate/async` 等，**未接入**。
- **DALL·E**：没有 `api.openai.com/v1/images/generations` 的硬编码直连；但存在**通用 OpenAI 兼容图像接口** `/v1/images/generations` 与 `/v1/images/edits`（`banana.useGrokFormat` 开关，可指向任意网关，文档里叫「Grok / OpenAI 原生图像接口」）。nai-studio 据此实现了 `openai-image` 后端。
- **Claude**：无 Anthropic 官方端点；仅在文档字符串里以「模型名示例」出现 `claude-3-opus`。任意 Claude 中转要走 OpenAI 兼容 `/chat/completions`。
- **Gemini**：**确实存在两条路径** —— ① `banana.apiUrl` 可填 `https://generativelanguage.googleapis.com`，走 `/v1/chat/completions` 与 `/v1beta/models/{model}`；② `llm_profiles[].channel_type = "vertex"` 走 `oauth2.googleapis.com/token` + `*-aiplatform.googleapis.com`。
- **Ollama / vLLM / LM Studio**：插件里无硬编码地址（全部靠 `llm_profiles[].api_url` 自定义）；nai-studio 的 `LLM_PRESETS` 反而内置了 ollama / vllm / lmstudio 三个预设。
- **ComfyUI / SD WebUI / NovelAI / OpenAI 兼容 LLM / 翻译 / TTS / Danbooru 词库**：全部确认存在，与用户线索一致。
- **额外发现（线索之外）**：RunningHub 云端 ComfyUI、Google Vertex AI、HF Space 云端排队、TTS 负载均衡、Qwen3-ASR Gradio、Grok 图像接口、酒馆 secrets / images 代理。这些是本清单相对猜测新增的部分。

---

## 已接入 / 待接入 总结

### 已接入（本次实现，可在 `/backends` 页面切换）

| 后端 id | 对应插件接口 | 说明 |
| --- | --- | --- |
| `novelai`（默认） | A 节 NovelAI 官方 `/ai/generate-image` + `/user/subscription` | 从 `server.js` 原样迁移，请求头 / 超时 / 429 退避 / zip 解码 / 落盘行为不变 |
| `sd-webui` | A 节 `/sdapi/v1/txt2img` | 映射 prompt / negative_prompt / width / height / steps / cfg_scale / sampler_name / seed / `override_settings.sd_model_checkpoint`，解 `images[0]` base64 PNG |
| `comfyui` | A 节 `/prompt` + `/history/{id}` + `/view`（`/system_stats`、`/object_info` 辅助） | 基于插件内置 workflow 的纯内置节点精简版，自动挑首个 checkpoint |
| `openai-image` | A 节 `/v1/images/generations`（Grok / OpenAI 原生图像接口） | 解 `data[0].b64_json` 或下载 `data[0].url` |

已复用（无需新增 HTTP 调用）：OpenAI 兼容 LLM / 翻译（`cfg.llm.baseUrl` + `/api/llm/*` + `agent.js` / `workflow.js` / `scheduler.js`）、Danbooru 词库（`DANBOORU_URL` + `/api/vocab/*`）。

### 待接入（含原因）

- **RunningHub**：异步任务 + 素材上传 + 自定义节点映射，改造量最大，且需云端账号；`backends.js` 的 `CATALOG` 里已留 `implemented: false` 占位。
- **Banana / Gemini / Imagen**：响应为 `candidates[].content.parts[].inline_data`，且强依赖多轮会话预设；已留占位，后续可作为 `cfg.llm` 的扩展或独立后端。
- **Google Vertex AI**：需要 RSA 签名换 OAuth2 token；LLM 侧扩展 `channel_type: "vertex"` 即可，出图侧未做。
- **云端排队 / TTS 负载均衡 / TTS / ASR**：依赖作者私有公共服务、TOTP、浏览器录音与 SSE 播放，与本地出图工作站定位不符。
- **NovelAI 第三方站点多候选回退 / 酒馆宿主代理类（`/api/novelai/*`、`/api/sd/*`、`/api/sd/comfy/*`、`/api/backends/chat-completions/*`）**：前者可后续用 `baseUrl` 覆盖解决，后者在独立 Node 服务里没有宿主，等价能力已由直连分支覆盖。
- **SD WebUI 元数据下拉 / ComfyUI 上传与中断 / Token 计数**：属于体验增强，不影响主链路。

### 配置与界面

- 配置落在 `data/config.json` 的 `backend`（默认 `novelai`）与 `backends.{id}`（每个后端独立 `baseUrl` / `apiKey` / `model` / `sampler` / `steps` / `cfgScale` / `scheduler` / `size`）。
- `GET /api/backends` 只回显 `keyHint`，`PUT /api/backends` 合并写入，`POST /api/backends/test` 做连通性探测。
- 界面：`/backends`（`public/backends.html`），每个后端卡片标注参数说明与本文档对应小节。
