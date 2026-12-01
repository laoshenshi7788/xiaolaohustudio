/**
 * shim-core.js — 网页版「出图全链路」分片
 *
 * 依赖 shim-base.js（fetch 拦截 + SHIM.register / SHIM.ok / SHIM.bad / SHIM.store / SHIM.idb）
 * 依赖 js/lib-bundle.js（window.__libs：presets / artists / recipes / methodology / compose）
 *
 * 端点（与桌面版 nai-studio/server.js 响应结构一致）：
 *   GET  /api/bootstrap        配置 + 预设（静态库）
 *   GET  /api/app-info         版本信息
 *   GET  /api/state            任务列表 + 队列状态（app.js 1.2s 轮询）
 *   GET  /api/config           配置视图（密钥掩码）
 *   POST /api/config           保存配置
 *   POST /api/jobs             创建出图任务
 *   GET  /api/jobs/:id         查询任务
 *   POST /api/jobs/:id/cancel  取消任务
 *   POST /api/auto             一句话编排 → 入队（LLM 浏览器直连，CORS 不通给明确提示）
 *   GET/PUT/POST /api/backends 后端清单与配置（app.js 用 PUT）
 *   POST /api/backends/test    后端连通性探测（浏览器直连，CORS 失败给提示）
 *   GET  /api/account          NovelAI 订阅校验（CORS 受限时回 mock，注明受限）
 *   GET/POST /api/llm/models   拉取 LLM 模型列表
 *   GET/POST /api/llm/test     LLM 分步诊断
 *   GET  /api/update-check     GitHub release 检查更新
 *   GET  /api/health           健康检查
 *   POST /api/preset-cover     桌面版封面登记（网页版空实现）
 *   DELETE /api/images/:name   删除一张已入库的图
 *
 * 数据存储：
 *   - 配置 → localStorage（SHIM.store，前缀 xls_）
 *   - 任务 → 内存队列（刷新即清空，符合分片约定）
 *   - 图片 → IndexedDB（SHIM.idb.putImage），/api/state 返回 blob: 对象 URL 供 <img> 直接显示
 *   - NovelAI 出图 → 浏览器直连 https://image.novelai.net/ai/generate-image（CORS 已验证放行），
 *     返回 zip 用 js/zip.js（window.NaiZip）在浏览器内解包 PNG
 */
'use strict';

(function () {
  if (!window.SHIM) {
    console.error('[shim-core] 未找到 shim-base.js，请先加载公共契约层');
    return;
  }
  if (window.__shimCoreLoaded) return;
  window.__shimCoreLoaded = true;

  const { ok, bad, store, idb, register, realFetch } = window.SHIM;
  const LIB = window.__libs || {};
  const P = LIB.presets || {};
  const A = LIB.artists || {};
  const R = LIB.recipes || {};
  const M = LIB.methodology || {};
  const C = LIB.compose || {};

  /* ------------------------------------------------------------------ */
  /* 常量                                                                */
  /* ------------------------------------------------------------------ */

  const NAI_IMAGE_URL = 'https://image.novelai.net/ai/generate-image';
  const NAI_ACCOUNT_URL = 'https://image.novelai.net/user/subscription';
  const NAI_ACCOUNT_URL_ALT = 'https://api.novelai.net/user/subscription';
  const GITHUB_RELEASE_URL =
    'https://api.github.com/repos/laoshenshi7788/xiaolaohustudio/releases/latest';

  const APP_INFO = {
    name: '小老虎studio · 网页版',
    version: '1.0.0',
    repo: 'laoshenshi7788/xiaolaohustudio',
    author: '',
    license: 'MIT',
    desc: 'NovelAI 网页版出图工作站：纯前端、无后端、零数据采集',
    flavor: 'web'
  };

  const LLM_PRESETS = [
    { id: 'bios', label: 'BiOS · 聚合接口', baseUrl: 'https://api.runbios.ai/v1', keyHint: 'bios-…（必填）' },
    { id: 'ollama', label: 'Ollama · 本地', baseUrl: 'http://127.0.0.1:11434/v1', keyHint: '本地可空' },
    { id: 'vllm', label: 'vLLM · 本地', baseUrl: 'http://127.0.0.1:8000/v1', keyHint: '本地可空' },
    { id: 'lmstudio', label: 'LM Studio · 本地', baseUrl: 'http://127.0.0.1:1234/v1', keyHint: '本地可空' },
    { id: 'local1235', label: '本地小模型 · 1235', baseUrl: 'http://localhost:1235/v1', keyHint: '本地可空' },
    { id: 'dashscope', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyHint: 'sk-…（必填）' },
    { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', keyHint: 'sk-…（必填）' },
    { id: 'custom', label: '自定义接口', baseUrl: '', keyHint: '按接口要求填' }
  ];

  const DEFAULT_CFG = {
    backend: 'novelai',
    backends: {},
    apiKey: '',
    model: 'nai-diffusion-5-full',
    intervalSeconds: 50,
    timeoutMs: 120000,
    proxy: '',
    apiToken: '',
    llm: { enabled: false, preset: 'ollama', baseUrl: '', apiKey: '', model: '', temperature: 0.8, extraBody: null,
      taggerModel: '',
      taggerBaseUrl: '',
      strictCandidates: true,
      fastDetails: false }
  };

  /* ------------------------------------------------------------------ */
  /* 配置存取（localStorage）                                            */
  /* ------------------------------------------------------------------ */

  let cfg = Object.assign({}, DEFAULT_CFG, store.get('config', {}));
  cfg.backends = cfg.backends && typeof cfg.backends === 'object' && !Array.isArray(cfg.backends) ? cfg.backends : {};
  cfg.llm = Object.assign({}, DEFAULT_CFG.llm, cfg.llm || {});
  if (!cfg.apiToken) {
    cfg.apiToken =
      (crypto.getRandomValues && Array.from(crypto.getRandomValues(new Uint8Array(24)))
        .map((b) => b.toString(16).padStart(2, '0')).join('')) || String(Date.now());
    saveCfg();
  }
  function saveCfg() { store.set('config', cfg); }

  const proxyState = { url: '', source: '', ok: false, checkedAt: '', detail: '网页版由浏览器直连 NovelAI，无需代理' };

  function configView() {
    const key = String(cfg.apiKey || '').trim();
    return {
      backend: normalizeBackend(cfg.backend),
      hasKey: !!key,
      keyHint: key ? `${key.slice(0, 5)}••••${key.slice(-4)}` : '',
      model: cfg.model,
      intervalSeconds: cfg.intervalSeconds,
      apiToken: cfg.apiToken,
      proxy: cfg.proxy || '',
      proxyState: Object.assign({}, proxyState),
      publicBind: false,
      llm: {
        enabled: !!cfg.llm.enabled,
        preset: cfg.llm.preset || 'custom',
        baseUrl: cfg.llm.baseUrl,
        model: cfg.llm.model,
        temperature: cfg.llm.temperature,
        hasKey: !!cfg.llm.apiKey,
        keyHint: (LLM_PRESETS.find((p) => p.id === cfg.llm.preset) || {}).keyHint || '按接口要求填',
        taggerModel: cfg.llm.taggerModel || '',
        taggerBaseUrl: cfg.llm.taggerBaseUrl || '',
        strictCandidates: cfg.llm.strictCandidates === undefined ? true : !!cfg.llm.strictCandidates,
        fastDetails: cfg.llm.fastDetails === undefined ? false : !!cfg.llm.fastDetails,
        promptTier: cfg.llm.promptTier || 'normal',
        retryTries: cfg.llm.retryTries === undefined ? 3 : cfg.llm.retryTries,
        retryDelayMs: cfg.llm.retryDelayMs === undefined ? 1200 : cfg.llm.retryDelayMs,
        retryDeadlineMs: cfg.llm.retryDeadlineMs === undefined ? 180000 : cfg.llm.retryDeadlineMs,
        extraBody: cfg.llm.extraBody ? JSON.stringify(cfg.llm.extraBody) : ''
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 出图后端清单（与桌面版 backends.js 一致）                            */
  /* ------------------------------------------------------------------ */

  const BACKEND_FIELDS = {
    baseUrl: { label: '服务地址 baseUrl', placeholder: '', hint: '接口根地址，末尾不要带斜杠' },
    apiKey: { label: 'API Key / Token', placeholder: '留空表示不修改', hint: '只保存在你的浏览器 localStorage，接口只回显掩码' },
    model: { label: '模型 / checkpoint', placeholder: '', hint: '' },
    sampler: { label: '采样器 sampler', placeholder: '', hint: '' },
    steps: { label: '步数 steps', placeholder: '', hint: '' },
    cfgScale: { label: 'CFG Scale', placeholder: '', hint: '' },
    scheduler: { label: '调度器 scheduler', placeholder: '', hint: '' },
    size: { label: '图片尺寸 size', placeholder: '1024x1024', hint: '' },
    workflowId: {
      label: '工作流 ID workflowId',
      placeholder: '例如 1967904493517053954',
      hint: 'RunningHub 站点里打开工作流，地址栏 /workflow/{id} 的那串数字'
    },
    nodeId: {
      label: '提示词节点 ID nodeId',
      placeholder: '可选，例如 6',
      hint: '把提示词写进该节点的字段；留空则用工作流自带的默认提示词'
    },
    nodeFieldName: {
      label: '节点字段 nodeFieldName',
      placeholder: 'text',
      hint: '提示词写到该节点 inputs 的哪个字段，常见 text / prompt / positive'
    },
    timeoutMs: {
      label: '轮询超时 timeoutMs',
      placeholder: '300000',
      hint: '毫秒。默认 5 分钟（300000），超时会中止轮询并返回明确错误'
    }
  };

  const BACKEND_DEFAULTS = {
    novelai: { baseUrl: 'https://image.novelai.net', apiKey: '', model: '', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' },
    'sd-webui': { baseUrl: 'http://127.0.0.1:7860', apiKey: '', model: '', sampler: 'DPM++ 2M', steps: '28', cfgScale: '7', scheduler: '', size: '' },
    comfyui: { baseUrl: 'http://127.0.0.1:8188', apiKey: '', model: '', sampler: 'euler', steps: '20', cfgScale: '7', scheduler: 'normal', size: '' },
    'openai-image': { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'dall-e-3', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' },
    runninghub: {
      baseUrl: 'https://www.runninghub.ai', apiKey: '', workflowId: '',
      nodeId: '', nodeFieldName: 'text', timeoutMs: '',
      model: '', sampler: '', steps: '', cfgScale: '', scheduler: '', size: ''
    },
    banana: {
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: '', model: 'gemini-2.5-flash-image',
      sampler: '', steps: '', cfgScale: '', scheduler: '', size: ''
    }
  };

  const BACKEND_CATALOG = [
    {
      id: 'novelai', label: 'NovelAI 官方', implemented: true,
      fields: ['apiKey', 'model'],
      source: 'docs/INTERFACES.md · A 节',
      note: '默认后端。浏览器直连 https://image.novelai.net/ai/generate-image，Bearer pst-… 鉴权，返回 zip 后在浏览器内解包。Key 只存本机浏览器；工作台显示 V4.5/V5 专属参数。'
    },
    {
      id: 'sd-webui', label: 'SD WebUI（A1111 / Forge）', implemented: true,
      fields: ['baseUrl', 'apiKey', 'model', 'sampler', 'steps', 'cfgScale'],
      source: 'docs/INTERFACES.md · A 节',
      note: '浏览器直连 {baseUrl}/sdapi/v1/txt2img，解 images[0] 为 PNG。工作台自动切成 SD 参数（checkpoint / 采样器 / 步数 / CFG），隐藏 NovelAI 专属模块。本地服务需开启 CORS；HTTPS 页面访问 http://127.0.0.1 会被混合内容拦截，本地用建议桌面版。以「测试连接」结果为准。'
    },
    {
      id: 'comfyui', label: 'ComfyUI', implemented: true,
      fields: ['baseUrl', 'model', 'sampler', 'scheduler', 'steps', 'cfgScale'],
      source: 'docs/INTERFACES.md · A 节',
      note: '浏览器直连 {baseUrl}/prompt 提交工作流 → 轮询 /history → /view 取图。工作台自动切成 ComfyUI 参数（多一个调度器），隐藏 NovelAI 专属模块。需 ComfyUI 侧允许跨域；本地用建议桌面版。以「测试连接」结果为准。'
    },
    {
      id: 'openai-image', label: 'OpenAI 兼容图像接口（DALL·E / Grok）', implemented: true,
      fields: ['baseUrl', 'apiKey', 'model', 'size'],
      source: 'docs/INTERFACES.md · A 节',
      note: 'POST {baseUrl}/v1/images/generations，取 data[0].b64_json 或 url。工作台只留模型 / 尺寸 / 张数（该接口无种子 / 步数）。需要该接口允许浏览器跨域调用。'
    },
    {
      id: 'runninghub', label: 'RunningHub 云端 ComfyUI', implemented: true,
      fields: ['baseUrl', 'apiKey', 'workflowId', 'nodeId', 'nodeFieldName', 'timeoutMs'],
      source: 'docs/INTERFACES.md · A 节',
      note: '异步任务：POST {baseUrl}/task/openapi/create 建单（apiKey / workflowId / nodeInfoList）→ 每 2.5 秒 POST /task/openapi/status 轮询 → POST /task/openapi/outputs 取 fileUrl → 下载成图片。填了 nodeId 才注入提示词。轮询上限 timeoutMs（默认 5 分钟），可按「取消」中途停。浏览器直连需要 RunningHub 允许跨域（CORS），被拦时用桌面版。'
    },
    {
      id: 'banana', label: 'Banana / Gemini 图像', implemented: true,
      fields: ['baseUrl', 'apiKey', 'model'],
      source: 'docs/INTERFACES.md · A 节',
      note: 'POST {baseUrl}/v1beta/models/{model}:generateContent，提示词放 contents[0].parts[].text，x-goog-api-key 头鉴权；兼容 inline_data / inlineData / fileData.fileUri 三种取图形状。model 默认 gemini-2.5-flash-image。浏览器直连 generativelanguage.googleapis.com 需允许跨域，被拦时用桌面版或换成允许 CORS 的兼容网关。'
    }
  ];
  const BACKEND_IDS = BACKEND_CATALOG.map((b) => b.id);
  const normalizeBackend = (b) => (BACKEND_IDS.includes(b) ? b : 'novelai');

  function backendConf(id) {
    const merged = Object.assign({}, BACKEND_DEFAULTS[id] || {}, (cfg.backends || {})[id] || {});
    if (id === 'novelai') {
      merged.baseUrl = 'https://image.novelai.net';
      merged.apiKey = String(merged.apiKey || '').trim() || String(cfg.apiKey || '').trim();
    }
    return merged;
  }

  function backendsView() {
    return {
      backend: normalizeBackend(cfg.backend),
      fieldDefs: BACKEND_FIELDS,
      backends: BACKEND_CATALOG.map((b) => {
        const c = backendConf(b.id);
        const key = String(c.apiKey || '').trim();
        return {
          ...b,
          config: { ...c, apiKey: '', hasKey: !!key, keyHint: key ? `${key.slice(0, 5)}••••${key.slice(-4)}` : '' }
        };
      })
    };
  }

  /** 连通性探测：浏览器直连目标端点，CORS / 网络失败给可操作提示 */
  async function backendTest(id) {
    const bid = normalizeBackend(id);
    const c = backendConf(bid);
    const bearer = (v) => (v ? { Authorization: `Bearer ${String(v).trim()}` } : {});
    let url = '';
    const opts = {};
    if (bid === 'novelai') {
      url = NAI_ACCOUNT_URL;
      opts.headers = bearer(c.apiKey);
    } else if (bid === 'sd-webui') {
      url = `${String(c.baseUrl || '').replace(/\/+$/, '')}/sdapi/v1/options`;
    } else if (bid === 'comfyui') {
      url = `${String(c.baseUrl || '').replace(/\/+$/, '')}/system_stats`;
    } else if (bid === 'openai-image') {
      const base = String(c.baseUrl || '').replace(/\/+$/, '');
      url = /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
      opts.headers = bearer(c.apiKey);
    } else if (bid === 'runninghub') {
      // 只查账户状态，不建任务
      url = `${String(c.baseUrl || '').replace(/\/+$/, '')}/uc/openapi/accountStatus`;
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify({ apiKey: String(c.apiKey || '').trim() });
    } else if (bid === 'banana') {
      const base = String(c.baseUrl || '').replace(/\/+$/, '');
      url = /\/v1beta$/i.test(base) ? `${base}/models` : `${base}/v1beta/models`;
      opts.headers = String(c.apiKey || '').trim() ? { 'x-goog-api-key': String(c.apiKey).trim() } : {};
    } else {
      return { ok: false, status: 0, message: `[${bid}] 后端尚未实现（待接入）` };
    }
    try {
      const r = await (window.cacheDataFetch || realFetch)(url, opts);
      if (r.status === 401 || r.status === 403) {
        return { ok: true, status: r.status, message: `[${bid}] 服务可达，但鉴权失败（检查 Key）` };
      }
      return { ok: r.ok, status: r.status, message: `[${bid}] HTTP ${r.status}` };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        message: `[${bid}] 连接失败：${err.message}。网页版由浏览器直连，若对方服务未开启跨域（CORS）会被浏览器拦截。`
      };
    }
  }

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const numOr = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const shortId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(5))).map((b) => b.toString(16).padStart(2, '0')).join('');

  async function readBody(init) {
    let raw = init && init.body;
    if (raw && typeof raw !== 'string') {
      try { raw = await new Response(raw).text(); } catch { raw = ''; }
    }
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  }

  function fatalErr(msg) {
    const e = new Error(msg);
    e.fatal = true;
    return e;
  }

  /* ------------------------------------------------------------------ */
  /* 图片入库与对象 URL（/api/state 用 blob: URL 给 <img> 显示）          */
  /* ------------------------------------------------------------------ */

  let imgSeq = 0;
  const urlCache = new Map(); // name -> objectURL

  async function imageUrl(name) {
    if (urlCache.has(name)) return urlCache.get(name);
    const rec = await idb.getImage(name);
    if (!rec || !rec.blob) return '';
    const url = URL.createObjectURL(rec.blob);
    urlCache.set(name, url);
    return url;
  }

  /* ------------------------------------------------------------------ */
  /* 任务队列（内存，全局单并发 + 间隔节流 + 429 退避重试）               */
  /* ------------------------------------------------------------------ */

  let jobs = [];
  let lastRequestAt = 0;
  let workerRunning = false;
  const pace = { recent: [] };

  function recordPace() {
    const now = Date.now();
    pace.recent.push(now);
    pace.recent = pace.recent.filter((t) => now - t < 120000);
  }
  function measuredRate() {
    const now = Date.now();
    const recent = pace.recent.filter((t) => now - t < 60000);
    if (recent.length < 2) return 0;
    const span = (now - recent[0]) / 1000;
    if (span < 1) return recent.length;
    return +((recent.length / span) * 60).toFixed(1);
  }
  function avgIntervalSec() {
    const r = pace.recent;
    if (r.length < 2) return 0;
    const span = (r[r.length - 1] - r[0]) / (r.length - 1) / 1000;
    return +span.toFixed(1);
  }
  function minIntervalMs() {
    return Math.round(Math.max(2, Math.min(600, Number(cfg.intervalSeconds) || 50)) * 1000);
  }

  function createJob(b = {}) {
    const sizes = P.SIZE_PRESETS || [];
    const size = sizes.find((s) => s.id === b.size) || sizes[0] || { w: 832, h: 1216 };
    const model = String(b.model || cfg.model || 'nai-diffusion-5-full');
    const count = Math.max(1, Math.min(20, Number(b.count) || 1));
    const prompt = String(b.prompt || '').trim();
    const parts = [b.artists, b.style, prompt].map((s) => String(s || '').trim()).filter(Boolean);

    const job = {
      id: shortId(),
      createdAt: Date.now(),
      status: 'queued',
      count,
      current: 0,
      items: [],
      error: null,
      canceled: false,
      source: b.source || 'ui',
      params: {
        prompt: parts.join(', '),
        basePrompt: prompt,
        artists: String(b.artists || '').trim(),
        style: String(b.style || '').trim(),
        negative: String(b.negative || '').trim(),
        backend: normalizeBackend(b.backend || cfg.backend),
        model,
        modelText: String(b.modelText || '').trim(),
        width: size.w,
        height: size.h,
        steps: Math.max(1, Math.min(50, Number(b.steps) || 28)),
        guidance: Math.max(0, Math.min(30, Number(b.guidance) || 5.5)),
        sampler: String(b.sampler || 'k_euler_ancestral'),
        scheduler: String(b.scheduler || 'normal'),
        noiseSchedule: String(b.noiseSchedule || 'karras'),
        ucPreset: Number(b.ucPreset != null ? b.ucPreset : 0),
        qualityToggle: b.qualityToggle !== false,
        seed:
          b.seed == null || b.seed === '' || Number.isNaN(Number(b.seed))
            ? -1
            : Math.min(4294967295, Math.max(0, Math.trunc(Number(b.seed)))),
        img2imgImage: typeof b.img2imgImage === 'string' ? b.img2imgImage : '',
        img2img: b.img2img !== false,
        img2imgStrength: numOr(b.img2imgStrength, 0.5, 0, 5),
        img2imgNoise: numOr(b.img2imgNoise, 0, 0, 1),
        img2imgExtraSeed: b.img2imgExtraSeed ?? '',
        img2imgColorCorrect: b.img2imgColorCorrect !== false,
        img2imgAddOriginal: !!b.img2imgAddOriginal,
        references: Array.isArray(b.references) ? b.references.slice(0, 16) : [],
        referenceMode: b.referenceMode === 'precise' ? 'precise' : 'vibe',
        normalizeReferences: !!b.normalizeReferences,
        characters: Array.isArray(b.characters) ? b.characters.slice(0, 16) : [],
        charactersNegative: Array.isArray(b.charactersNegative) ? b.charactersNegative.slice(0, 16) : [],
        transparent: !!b.transparent,
        skipCfgEarlySkip: !!b.skipCfgEarlySkip,
        variationSeed: b.variationSeed ?? '',
        cfgRescale: b.cfgRescale ?? ''
      }
    };
    jobs.push(job);
    if (jobs.length > 200) jobs = jobs.slice(-200);
    runWorker();
    return job;
  }

  /* ---------------- NovelAI 请求体（与桌面版 buildPayload 一致） ---------------- */

  const b64Only = (v) => {
    if (typeof v !== 'string') return '';
    const s = v.trim();
    if (!s) return '';
    const m = s.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([\s\S]*)$/);
    return (m ? m[1] : s).replace(/\s/g, '');
  };

  function charCaptions(list) {
    return (Array.isArray(list) ? list : [])
      .filter((c) => c && String(c.prompt || '').trim())
      .slice(0, 16)
      .map((c) => {
        const item = { char_caption: String(c.prompt).trim() };
        if (Number.isFinite(Number(c.x)) && Number.isFinite(Number(c.y))) {
          item.centers = [{ x: numOr(c.x, 0.5, 0, 1), y: numOr(c.y, 0.5, 0, 1) }];
        }
        return item;
      });
  }

  function buildPayload(p, seed) {
    const input = (p.prompt || '').trim();
    const negative = (p.negative || '').trim();
    const isV3 = String(p.model).startsWith('nai-diffusion-3');

    const parameters = {
      params_version: 3,
      width: p.width,
      height: p.height,
      scale: p.guidance,
      sampler: p.sampler,
      steps: p.steps,
      n_samples: 1,
      ucPreset: p.ucPreset,
      qualityToggle: !!p.qualityToggle,
      dynamic_thresholding: false,
      controlnet_strength: 1,
      legacy: false,
      add_original_image: false,
      cfg_rescale: 0,
      noise_schedule: p.noiseSchedule,
      legacy_v3_extend: false,
      negative_prompt: negative,
      seed
    };

    const i2i = b64Only(p.img2imgImage);
    const useImg2Img = !!i2i && p.img2img !== false;
    if (useImg2Img) {
      parameters.strength = numOr(p.img2imgStrength, 0.5, 0, 5);
      parameters.noise = numOr(p.img2imgNoise, 0, 0, 1);
      parameters.color_correct = p.img2imgColorCorrect !== false;
      parameters.add_original_image = !!p.img2imgAddOriginal;
      if (p.img2imgExtraSeed != null && p.img2imgExtraSeed !== '') {
        parameters.extra_noise_seed = Math.trunc(Number(p.img2imgExtraSeed)) || 0;
      }
    }

    const refs = (Array.isArray(p.references) ? p.references : [])
      .map((r) => ({ ...(r || {}), image: b64Only(r && r.image) }))
      .filter((r) => !!r.image)
      .slice(0, 16);

    if (refs.length && p.referenceMode !== 'precise') {
      parameters.reference_image_multiple = refs.map((r) => r.image);
      parameters.reference_information_extracted_multiple = refs.map((r) => numOr(r.infoExtracted, 0.6, 0, 1));
      parameters.reference_strength_multiple = refs.map((r) => numOr(r.strength, 0.5, -1, 5));
      parameters.normalize_reference_strength_multiple = !!p.normalizeReferences;
    } else if (refs.length && p.referenceMode === 'precise') {
      parameters.director_reference_images = refs.map((r) => r.image);
      parameters.director_reference_descriptions = refs.map((r) => ({
        caption: { base_caption: String(r.caption || 'character&style'), char_captions: [] },
        legacy_uc: false
      }));
      parameters.director_reference_information_extracted = refs.map((r) => numOr(r.infoExtracted, 1, 0, 1));
      parameters.director_reference_strength_values = refs.map((r) => numOr(r.strength, 1, -5, 5));
      parameters.director_reference_secondary_strength_values = refs.map((r) => numOr(r.secondaryStrength, 0, -5, 5));
    }

    if (p.transparent) {
      parameters.tag_hint_transparent_background = true;
      parameters.straight_alpha = true;
      parameters.image_format = 'png';
    }
    if (p.skipCfgEarlySkip) parameters.skip_cfg_early_skip = true;
    if (p.variationSeed != null && p.variationSeed !== '') {
      parameters.variation_seed = Math.trunc(Number(p.variationSeed)) || 0;
    }
    if (p.cfgRescale != null && p.cfgRescale !== '') {
      parameters.cfg_rescale = numOr(p.cfgRescale, 0, 0, 1);
    }

    if (!isV3) {
      const posChars = (Array.isArray(p.characters) ? p.characters : []).filter((c) => c && c.enabled !== false);
      const negChars = (Array.isArray(p.charactersNegative) ? p.charactersNegative : []).filter(
        (c) => c && c.enabled !== false
      );
      const hasCoords = [...posChars, ...negChars].some(
        (c) => Number.isFinite(Number(c.x)) && Number.isFinite(Number(c.y))
      );
      parameters.use_coords = hasCoords;
      parameters.v4_prompt = {
        caption: { base_caption: input, char_captions: charCaptions(posChars) },
        use_coords: hasCoords,
        use_order: true
      };
      parameters.v4_negative_prompt = {
        caption: { base_caption: negative, char_captions: charCaptions(negChars) },
        legacy_uc: false
      };
    }

    return { input, model: p.model, action: useImg2Img ? 'img2img' : 'generate', parameters };
  }

  /* ---------------- 出图请求（浏览器直连 NovelAI，zip 解包） ---------------- */

  async function genNovelAI(payload) {
    const res = await (window.cacheDataFetch || realFetch)(NAI_IMAGE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(cfg.apiKey || '').trim()}`,
        'User-Agent': 'nai-studio-web/1.0'
      },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      const buf = await res.arrayBuffer();
      const png = await window.NaiZip.unzipFirstImage(buf);
      return new Blob([png], { type: 'image/png' });
    }
    const text = await res.text().catch(() => '');
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.message || j.error || text;
    } catch {
      /* 保持原文 */
    }
    if (res.status === 402) throw fatalErr(`[novelai] 点数不足：${msg}`);
    if (res.status === 401 || res.status === 403)
      throw fatalErr(
        `[novelai] 鉴权失败（${res.status}）：请检查 API Key 是否为 pst- 开头的 Persistent Token`
      );
    if (res.status === 429) throw new Error('[novelai] 持续被限流（429），请把出图间隔调大一些再试');
    throw new Error(`[novelai] 生成失败（${res.status}）：${String(msg).slice(0, 300)}`);
  }

  /* ---------------- 其余后端（与桌面版 backends.js 同一契约） -------------- */
  /* 浏览器直连：CORS 由目标服务决定，失败时给可操作提示，不静默退化。        */

  function trimBase(v, fallback) {
    return String(v || '').trim().replace(/\/+$/, '') || fallback;
  }
  function numD(v, d) {
    if (v === '' || v == null) return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  }
  function base64ToBlob(raw, type) {
    const b64 = String(raw || '').replace(/^data:image\/[^;]+;base64,/i, '').replace(/\s/g, '');
    if (!b64) throw new Error('图片 base64 为空');
    let bin;
    try {
      bin = atob(b64);
    } catch {
      throw new Error('图片 base64 解码失败');
    }
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: type || 'image/png' });
  }
  function netErr(backend, err) {
    const e = new Error(
      `[${backend}] 连不上（${err.message}）。网页版由浏览器直连：本地服务需开启 CORS 并允许本页来源；` +
      `HTTPS 页面访问 http://127.0.0.1 还会被混合内容策略拦截。本地服务建议用桌面版。`
    );
    e.netish = true;
    return e;
  }
  async function requireOk(res, backend) {
    if (res.ok) return;
    const text = await res.text().catch(() => '');
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.message || j.msg || j.error || j.detail || text;
    } catch { /* 保持原文 */ }
    const e = new Error(`[${backend}] 生成失败（${res.status}）：${String(msg).slice(0, 300)}`);
    e.status = res.status;
    e.fatal = res.status === 401 || res.status === 402 || res.status === 403;
    throw e;
  }

  function buildGenericPrompt(p) {
    return [p.basePrompt, p.artists, p.style].map((s) => String(s || '').trim()).filter(Boolean).join(', ');
  }

  async function genSdWebui(c, p, seed) {
    const base = trimBase(c.baseUrl, 'http://127.0.0.1:7860');
    const body = {
      prompt: buildGenericPrompt(p),
      negative_prompt: String(p.negative || ''),
      width: numD(p.width, 1024),
      height: numD(p.height, 1024),
      steps: numD(c.steps, numD(p.steps, 28)),
      cfg_scale: numD(c.cfgScale, numD(p.guidance, 7)),
      sampler_name: String(c.sampler || p.sampler || 'DPM++ 2M'),
      seed,
      n_samples: 1
    };
    if (String(c.model || '').trim()) body.override_settings = { sd_model_checkpoint: String(c.model).trim() };
    const headers = { 'Content-Type': 'application/json' };
    if (String(c.apiKey || '').trim()) {
      headers.Authorization = `Basic ${btoa(String(c.apiKey).trim())}`;
    }
    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(`${base}/sdapi/v1/txt2img`, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (err) {
      throw netErr('sd-webui', err);
    }
    await requireOk(res, 'sd-webui');
    let j;
    try {
      j = await res.json();
    } catch {
      throw new Error('[sd-webui] 响应不是合法 JSON（确认是 A1111 / Forge 且已开启 API）');
    }
    const b64 = j && Array.isArray(j.images) && j.images[0];
    if (!b64) throw new Error('[sd-webui] 响应中没有 images[0]');
    return base64ToBlob(b64, 'image/png');
  }

  function comfyWorkflow(c, p, seed, ckpt) {
    return {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: buildGenericPrompt(p), clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: String(p.negative || ''), clip: ['1', 1] } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: numD(p.width, 1024), height: numD(p.height, 1024), batch_size: 1 } },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed,
          steps: numD(c.steps, numD(p.steps, 20)),
          cfg: numD(c.cfgScale, numD(p.guidance, 7)),
          sampler_name: String(c.sampler || p.sampler || 'euler'),
          scheduler: String(c.scheduler || 'normal'),
          denoise: 1,
          model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0]
        }
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'xiaolaohu-web', images: ['6', 0] } }
    };
  }

  async function firstCheckpoint(base) {
    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(`${base}/object_info/CheckpointLoaderSimple`);
    } catch (err) {
      throw netErr('comfyui', err);
    }
    await requireOk(res, 'comfyui');
    const info = await res.json();
    const list =
      info && info.CheckpointLoaderSimple && info.CheckpointLoaderSimple.input &&
      info.CheckpointLoaderSimple.input.required && info.CheckpointLoaderSimple.input.required.ckpt_name &&
      info.CheckpointLoaderSimple.input.required.ckpt_name[0];
    return Array.isArray(list) && list.length ? list[0] : '';
  }

  async function genComfyUI(c, p, seed) {
    const base = trimBase(c.baseUrl, 'http://127.0.0.1:8188');
    const ckpt = String(c.model || '').trim() || (await firstCheckpoint(base));
    if (!ckpt) throw fatalErr('[comfyui] 未指定 checkpoint，且无法从 /object_info 自动获取。请在设置里填模型名');

    let submit;
    try {
      submit = await (window.cacheDataFetch || realFetch)(`${base}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: 'xiaolaohu-web', prompt: comfyWorkflow(c, p, seed, ckpt) })
      });
    } catch (err) {
      throw netErr('comfyui', err);
    }
    await requireOk(submit, 'comfyui');
    const submitted = await submit.json();
    const promptId = submitted && submitted.prompt_id;
    if (!promptId) throw new Error('[comfyui] 提交工作流后未返回 prompt_id');

    const deadline = Date.now() + 180000;
    let image = null;
    while (Date.now() < deadline) {
      await sleep(1000);
      try {
        const histRes = await (window.cacheDataFetch || realFetch)(`${base}/history/${encodeURIComponent(promptId)}`);
        if (!histRes.ok) continue;
        const hist = await histRes.json();
        const entry = hist && hist[promptId];
        if (!entry) continue;
        if (entry.status && entry.status.status_str === 'error') {
          throw new Error(`[comfyui] 工作流执行失败：${JSON.stringify(entry.status.messages || '').slice(0, 300)}`);
        }
        for (const node of Object.values(entry.outputs || {})) {
          if (node && Array.isArray(node.images) && node.images[0] && node.images[0].filename) {
            image = node.images[0];
            break;
          }
        }
        if (image) break;
      } catch (err) {
        if (err.message && err.message.indexOf('[comfyui]') === 0) throw err;
        /* 轮询期间短暂不可达，继续等 */
      }
    }
    if (!image) throw new Error('[comfyui] 等待生成结果超时');

    const q = new URLSearchParams({
      filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output'
    });
    let view;
    try {
      view = await (window.cacheDataFetch || realFetch)(`${base}/view?${q.toString()}`);
    } catch (err) {
      throw netErr('comfyui', err);
    }
    await requireOk(view, 'comfyui');
    return view.blob();
  }

  async function genOpenAIImage(c, p) {
    const base = trimBase(c.baseUrl, 'https://api.openai.com/v1');
    const url = /\/v1$/i.test(base) ? `${base}/images/generations` : `${base}/v1/images/generations`;
    const size = String(c.size || '').trim() || `${numD(p.width, 1024)}x${numD(p.height, 1024)}`;
    const body = {
      model: String(c.model || 'dall-e-3').trim(),
      prompt: buildGenericPrompt(p),
      n: 1,
      size,
      response_format: 'b64_json'
    };
    const headers = { 'Content-Type': 'application/json' };
    if (String(c.apiKey || '').trim()) headers.Authorization = `Bearer ${String(c.apiKey).trim()}`;
    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(url, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (err) {
      throw netErr('openai-image', err);
    }
    await requireOk(res, 'openai-image');
    let j;
    try {
      j = await res.json();
    } catch {
      throw new Error('[openai-image] 响应不是合法 JSON');
    }
    const item =
      (j && j.data && j.data[0]) ||
      (j && Array.isArray(j.images) && j.images[0]
        ? (typeof j.images[0] === 'string' ? { b64_json: j.images[0] } : j.images[0])
        : null) ||
      (j && j.image ? { b64_json: j.image } : null);
    if (!item) throw new Error('[openai-image] 响应中没有图片数据（data[0] / images / image）');
    if (item.b64_json) return base64ToBlob(item.b64_json, 'image/png');
    if (item.url) {
      const r = await (window.cacheDataFetch || realFetch)(item.url);
      await requireOk(r, 'openai-image');
      return r.blob();
    }
    throw new Error('[openai-image] 图片项里既没有 b64_json 也没有 url');
  }

  /* ---------------- runninghub：异步任务 create → 轮询 → outputs ---------------- */

  const RH_PATHS = {
    create: '/task/openapi/create',
    status: '/task/openapi/status',
    outputs: '/task/openapi/outputs'
  };
  const RH_POLL_MS = 2500;
  const RH_TIMEOUT_MS = 300000;
  const RH_OK_STATES = ['SUCCESS', 'SUCCEED', 'SUCCEEDED', 'FINISH', 'FINISHED', 'DONE', 'COMPLETED'];
  const RH_FAIL_STATES = ['FAILED', 'FAIL', 'ERROR', 'CANCELED', 'CANCELLED', 'TIMEOUT'];

  /** 浏览器直连云端服务的网络失败：重点提示 CORS */
  function netErrCloud(backend, err) {
    const e = new Error(
      `[${backend}] 连不上（${err.message}）。网页版由浏览器直连，目标服务必须允许跨域（CORS）并放行本页来源；` +
      '被浏览器拦截时请改用桌面版。'
    );
    e.netish = true;
    return e;
  }

  function canceledErr(backend) {
    const e = new Error(`[${backend}] 已取消`);
    e.canceled = true;
    return e;
  }

  function rhUnwrap(j) {
    return j && typeof j === 'object' && 'data' in j ? j.data : j;
  }
  function rhBizError(j) {
    if (!j || typeof j !== 'object' || j.code == null) return '';
    const code = Number(j.code);
    if (!Number.isFinite(code) || code === 0 || code === 200) return '';
    return String(j.msg || j.message || j.error || `code=${j.code}`);
  }
  function rhTaskId(j) {
    const pick = (o) => (o && typeof o === 'object' ? o.taskId || o.task_id || o.id : '');
    return String(pick(rhUnwrap(j)) || pick(j) || '').trim();
  }
  function rhState(j) {
    const d = rhUnwrap(j);
    const raw = typeof d === 'string'
      ? d
      : (d && typeof d === 'object' ? d.status || d.taskStatus || d.task_status || d.state || '' : '');
    return String(raw || '').trim().toUpperCase();
  }
  function rhOutputUrls(j) {
    const d = rhUnwrap(j);
    const list = Array.isArray(d)
      ? d
      : (d && typeof d === 'object' ? d.outputs || d.results || d.list || d.files : null);
    if (!Array.isArray(list)) return [];
    const urls = [];
    for (const item of list) {
      if (typeof item === 'string') {
        if (/^https?:\/\//i.test(item)) urls.push(item);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const url = item.fileUrl || item.file_url || item.url || item.imageUrl || item.downloadUrl;
      if (url) urls.push(String(url));
    }
    return urls;
  }
  function rhTimeoutMs(c) {
    const raw = numD(c.timeoutMs, numD(cfg.timeoutMs, RH_TIMEOUT_MS));
    const ms = Math.max(0, Math.min(raw, 15 * 60 * 1000));
    return ms > 0 ? ms : RH_TIMEOUT_MS;
  }
  async function rhJson(res, what) {
    try {
      return await res.json();
    } catch {
      throw new Error(`[runninghub] ${what}的响应不是合法 JSON（确认 baseUrl 指向 RunningHub 站点）`);
    }
  }
  async function rhCall(url, opts) {
    try {
      return await (window.cacheDataFetch || realFetch)(url, opts);
    } catch (err) {
      throw netErrCloud('runninghub', err);
    }
  }

  async function genRunningHub(c, p, shouldCancel) {
    const base = trimBase(c.baseUrl, 'https://www.runninghub.ai');
    const apiKey = String(c.apiKey || '').trim();
    const workflowId = String(c.workflowId || '').trim();
    if (!apiKey) throw fatalErr('[runninghub] 未配置 RunningHub API Key，请到设置页填入（只存本机 localStorage）');
    if (!workflowId) throw fatalErr('[runninghub] 未配置 workflowId，请到设置页填入 RunningHub 工作流 ID');

    const body = { apiKey, workflowId };
    const nodeId = String(c.nodeId || '').trim();
    if (nodeId) {
      body.nodeInfoList = [{
        nodeId,
        fieldName: String(c.nodeFieldName || '').trim() || 'text',
        fieldValue: buildGenericPrompt(p)
      }];
    }

    const createRes = await rhCall(`${base}${RH_PATHS.create}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    await requireOk(createRes, 'runninghub');
    const created = await rhJson(createRes, '创建任务');
    const createErr = rhBizError(created);
    if (createErr) throw fatalErr(`[runninghub] 创建任务失败：${createErr.slice(0, 300)}`);
    const taskId = rhTaskId(created);
    if (!taskId) throw new Error('[runninghub] 创建任务成功后响应里没有 taskId（检查 workflowId 是否正确）');

    const timeoutMs = rhTimeoutMs(c);
    const pollMs = Math.max(100, Math.min(numD(c.pollIntervalMs, RH_POLL_MS), 10000));
    const deadline = Date.now() + timeoutMs;
    let state = '';

    for (;;) {
      if (typeof shouldCancel === 'function' && shouldCancel()) throw canceledErr('runninghub');
      const remain = deadline - Date.now();
      if (remain <= 0) {
        throw new Error(
          `[runninghub] 等待任务 ${taskId} 超时（已等 ${Math.round(timeoutMs / 1000)} 秒，最后状态 ${state || '未知'}）。` +
          '可到 RunningHub 站点确认任务是否仍在跑，或在设置里调大 timeoutMs'
        );
      }
      await sleep(Math.min(pollMs, remain));

      const statusRes = await rhCall(`${base}${RH_PATHS.status}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, taskId })
      });
      await requireOk(statusRes, 'runninghub');
      const statusJson = await rhJson(statusRes, '查询任务状态');
      const statusErr = rhBizError(statusJson);
      if (statusErr) throw new Error(`[runninghub] 查询任务状态失败：${statusErr.slice(0, 300)}`);
      state = rhState(statusJson);
      if (!state) throw new Error('[runninghub] 查询任务状态的响应里没有 status 字段');
      if (RH_OK_STATES.includes(state)) break;
      if (RH_FAIL_STATES.includes(state)) {
        throw new Error(`[runninghub] 任务 ${taskId} 执行失败（状态 ${state}），请到 RunningHub 站点看工作流日志`);
      }
    }

    const outRes = await rhCall(`${base}${RH_PATHS.outputs}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, taskId })
    });
    await requireOk(outRes, 'runninghub');
    const outJson = await rhJson(outRes, '获取任务产物');
    const outErr = rhBizError(outJson);
    if (outErr) throw new Error(`[runninghub] 获取任务产物失败：${outErr.slice(0, 300)}`);
    const urls = rhOutputUrls(outJson);
    if (!urls.length) {
      throw new Error('[runninghub] 任务已完成但产物为空（outputs 里没有 fileUrl）。确认工作流最后接了保存 / 预览图片的节点');
    }

    let fileRes;
    try {
      fileRes = await (window.cacheDataFetch || realFetch)(urls[0]);
    } catch (err) {
      throw netErrCloud('runninghub', err);
    }
    await requireOk(fileRes, 'runninghub');
    const blob = await fileRes.blob();
    if (!blob || !blob.size) throw new Error('[runninghub] 下载产物得到空文件');
    return blob;
  }

  /* ---------------- banana：Gemini generateContent（三种取图形状） ------------ */

  const BANANA_MODEL = 'gemini-2.5-flash-image';

  function bananaUrl(base, model) {
    const b = trimBase(base, 'https://generativelanguage.googleapis.com');
    const m = encodeURIComponent(model);
    if (/\/v1beta\/models$/i.test(b)) return `${b}/${m}:generateContent`;
    if (/\/v1beta$/i.test(b)) return `${b}/models/${m}:generateContent`;
    return `${b}/v1beta/models/${m}:generateContent`;
  }

  function bananaParts(j) {
    const out = { inline: [], files: [], text: [], reason: '' };
    const cands = (j && Array.isArray(j.candidates) && j.candidates) || [];
    for (const cand of cands) {
      const parts = (cand && cand.content && Array.isArray(cand.content.parts) && cand.content.parts) || [];
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        const inline = part.inline_data || part.inlineData;
        if (inline && inline.data) {
          out.inline.push({ data: inline.data, mime: inline.mime_type || inline.mimeType || '' });
          continue;
        }
        const file = part.file_data || part.fileData;
        const uri = file && (file.file_uri || file.fileUri || file.uri);
        if (uri) {
          out.files.push({ uri: String(uri), mime: (file && (file.mime_type || file.mimeType)) || '' });
          continue;
        }
        if (part.text) out.text.push(String(part.text));
      }
      const fb = j && j.promptFeedback;
      const block = (fb && (fb.blockReason || fb.block_reason)) || (cand && cand.finishReason);
      if (block && !out.reason) out.reason = String(block);
    }
    return out;
  }

  function bananaNoImageError(j, parts) {
    const reason = parts.reason ? `（结束原因：${parts.reason}）` : '';
    const text = parts.text.join(' ').trim();
    if (text) {
      return new Error(
        `[banana] 模型没有返回图片，只回了文字${reason}：${text.slice(0, 200)}。` +
        '确认 model 是 Gemini 图像模型（默认 gemini-2.5-flash-image），且提示词没有被安全策略拦截'
      );
    }
    const fb = j && j.promptFeedback;
    const blockMsg = fb && (fb.blockReasonMessage || fb.block_reason_message);
    if (blockMsg) return new Error(`[banana] 请求被安全策略拦截${reason}：${String(blockMsg).slice(0, 200)}`);
    return new Error(
      `[banana] 响应里没有图片数据（candidates[].content.parts[] 无 inline_data / inlineData / fileData）${reason}`
    );
  }

  async function genBanana(c, p) {
    const apiKey = String(c.apiKey || '').trim();
    if (!apiKey) throw fatalErr('[banana] 未配置 Gemini / Banana API Key，请到设置页填入（只存本机 localStorage）');
    const model = String(c.model || '').trim() || BANANA_MODEL;
    const url = bananaUrl(c.baseUrl, model);
    const body = {
      contents: [{ role: 'user', parts: [{ text: buildGenericPrompt(p) }] }]
    };

    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw netErrCloud('banana', err);
    }
    await requireOk(res, 'banana');

    let j;
    try {
      j = await res.json();
    } catch {
      throw new Error('[banana] 响应不是合法 JSON（确认 baseUrl 是 Gemini / 兼容网关地址）');
    }

    const parts = bananaParts(j);
    if (parts.inline.length) return base64ToBlob(parts.inline[0].data, parts.inline[0].mime || 'image/png');
    if (parts.files.length) {
      let fileRes;
      try {
        fileRes = await (window.cacheDataFetch || realFetch)(parts.files[0].uri, { headers: { 'x-goog-api-key': apiKey } });
      } catch (err) {
        throw netErrCloud('banana', err);
      }
      await requireOk(fileRes, 'banana');
      const blob = await fileRes.blob();
      if (!blob || !blob.size) throw new Error('[banana] 下载 fileData.fileUri 得到空文件');
      return blob;
    }
    throw bananaNoImageError(j, parts);
  }

  async function generateOne(job, index) {
    const p = job.params;
    const baseSeed = p.seed != null && p.seed >= 0 ? Math.trunc(p.seed) : Math.floor(Math.random() * 4294967295);
    const seed = (baseSeed + index) % 4294967296;
    const backend = normalizeBackend(cfg.backend);
    const bc = backendConf(backend);
    // 工作台里填的 checkpoint 名只对 SD / ComfyUI 生效；Gemini 的 model 固定读设置页
    if ((backend === 'sd-webui' || backend === 'comfyui') && String(p.modelText || '').trim()) {
      bc.model = String(p.modelText).trim();
    }

    let attempt = 0;
    const maxAttempts = 6;
    while (attempt < maxAttempts) {
      if (job.canceled) return null;
      attempt++;
      const gap = Date.now() - lastRequestAt;
      const wait = minIntervalMs() - gap;
      if (wait > 0) await sleep(wait);
      if (job.canceled) return null;
      lastRequestAt = Date.now();
      recordPace();

      let blob;
      try {
        if (backend === 'novelai') {
          blob = await genNovelAI(buildPayload(p, seed));
        } else if (backend === 'sd-webui') {
          blob = await genSdWebui(bc, p, seed);
        } else if (backend === 'comfyui') {
          blob = await genComfyUI(bc, p, seed);
        } else if (backend === 'openai-image') {
          blob = await genOpenAIImage(bc, p);
        } else if (backend === 'runninghub') {
          blob = await genRunningHub(bc, p, () => job.canceled);
        } else if (backend === 'banana') {
          blob = await genBanana(bc, p);
        } else {
          throw fatalErr(`[${backend}] 该后端尚未实现（待接入），请在设置里换一个已接入的后端`);
        }
      } catch (err) {
        if (err && err.canceled) return null; // 轮询中途被取消，不算失败也不重试
        const netish = err instanceof TypeError || err.netish === true; // fetch 的 CORS / 网络错误
        if (err.fatal || attempt >= maxAttempts || (netish && attempt >= 2)) throw err;
        await sleep(err.status === 429 ? 15000 : netish ? 1500 * attempt : 2500 * attempt);
        continue;
      }

      const file = `img-${Date.now()}-${imgSeq++}.png`;
      await idb.putImage(file, blob, {
        prompt: p.prompt,
        model: p.model,
        seed,
        createdAt: Date.now(),
        width: p.width,
        height: p.height,
        jobId: job.id
      });
      return { file, name: file, seed, backend, at: Date.now() };
    }
    throw new Error(`[${backend}] 生成失败：重试次数用尽`);
  }

  async function preflight() {
    const backend = normalizeBackend(cfg.backend);
    if (backend !== 'novelai') {
      const c = backendConf(backend);
      if (!String(c.baseUrl || '').trim()) {
        throw fatalErr(`[${backend}] 未配置服务地址，点右上角「设置」填入`);
      }
      if ((backend === 'runninghub' || backend === 'banana') && !String(c.apiKey || '').trim()) {
        throw fatalErr(`[${backend}] 未配置 API Key，点右上角「设置」填入`);
      }
      if (backend === 'runninghub' && !String(c.workflowId || '').trim()) {
        throw fatalErr('[runninghub] 未配置 workflowId，点右上角「设置」填入 RunningHub 工作流 ID');
      }
      return;
    }
    if (!String(cfg.apiKey || '').trim()) throw fatalErr('未配置 API Key，点右上角「设置」填入');
    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(NAI_ACCOUNT_URL, {
        headers: { Authorization: `Bearer ${String(cfg.apiKey || '').trim()}` }
      });
    } catch (err) {
      throw fatalErr(
        `连不上 NovelAI（${err.message}）。网页版由浏览器直连，请确认网络可访问 image.novelai.net，或检查浏览器代理/扩展是否拦截。`
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw fatalErr('API Key 无效或已过期。请到 novelai.net → Settings → Account → Get Persistent API Token 重新获取。');
    }
  }

  async function runWorker() {
    if (workerRunning) return;
    workerRunning = true;
    try {
      for (;;) {
        const job = jobs.find((j) => j.status === 'queued');
        if (!job) break;
        if (normalizeBackend(cfg.backend) === 'novelai' && !String(cfg.apiKey || '').trim()) {
          job.status = 'error';
          job.error = '未配置 API Key';
          continue;
        }
        if (normalizeBackend(cfg.backend) === 'openai-image' && !String(backendConf('openai-image').apiKey || '').trim()) {
          job.status = 'error';
          job.error = '未配置 OpenAI 兼容接口的 API Key';
          continue;
        }
        job.status = 'running';
        try {
          await preflight();
          for (let i = 0; i < job.count; i++) {
            if (job.canceled) break;
            job.current = i + 1;
            const item = await generateOne(job, i);
            if (item) {
              job.items.push(item);
              // 出图统计（shim-gallery 提供写入口，未加载时静默跳过）
              const sr = window.SHIM.statsRecorder;
              if (sr && sr.recordSuccess) sr.recordSuccess();
            }
          }
          job.status = job.canceled ? 'canceled' : 'done';
        } catch (err) {
          job.status = 'error';
          job.error = err.message;
          // 失败明细写进统计账本（shim-gallery 提供写入口）
          const sr = window.SHIM.statsRecorder;
          if (sr && sr.recordFail) sr.recordFail(job, err.message, job.source);
          if (err.fatal) {
            for (const q of jobs) {
              if (q.status === 'queued') {
                q.status = 'error';
                q.error = '前序任务致命错误，已中止';
              }
            }
          }
        } finally {
          job.finishedAt = Date.now();
        }
      }
    } finally {
      workerRunning = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* /api/state 响应（结构对齐 server.js）                               */
  /* ------------------------------------------------------------------ */

  async function stateView() {
    const list = [];
    for (const j of jobs.slice(-60)) {
      const items = [];
      for (const it of j.items || []) {
        items.push({
          file: (await imageUrl(it.name)) || `/images/${it.name}`,
          name: it.name,
          seed: it.seed,
          backend: it.backend,
          at: it.at
        });
      }
      list.push({
        id: j.id,
        status: j.status,
        count: j.count,
        current: j.current || 0,
        items,
        error: j.error || null,
        createdAt: j.createdAt,
        params: {
          model: j.params.model,
          width: j.params.width,
          height: j.params.height,
          steps: j.params.steps,
          guidance: j.params.guidance,
          sampler: j.params.sampler,
          prompt: j.params.prompt,
          negative: j.params.negative,
          artists: j.params.artists,
          style: j.params.style
        }
      });
    }

    const queued = jobs.filter((j) => j.status === 'queued').length;
    const running = jobs.find((j) => j.status === 'running');
    const totalImages = jobs.reduce((n, j) => n + (j.items ? j.items.length : 0), 0);

    return {
      jobs: list,
      queue: {
        queued,
        running: running ? { id: running.id, current: running.current || 0, count: running.count } : null,
        total: totalImages,
        failed: jobs.filter((j) => j.status === 'error').length,
        rate: measuredRate(),
        avgIntervalSec: avgIntervalSec(),
        intervalMs: minIntervalMs()
      }
    };
  }

  function publicJob(j) {
    return {
      id: j.id,
      status: j.status,
      error: j.error || null,
      source: j.source || 'ui',
      createdAt: j.createdAt,
      finishedAt: j.finishedAt || null,
      count: j.count,
      done: (j.items || []).length,
      params: j.params,
      images: (j.items || []).map((it) => ({
        url: `/images/${it.name}`,
        absoluteUrl: `/images/${it.name}`,
        seed: it.seed
      }))
    };
  }

  /* ------------------------------------------------------------------ */
  /* 编排（/api/auto）：复用 lib-bundle 的 compose 浏览器适配层            */
  /* ------------------------------------------------------------------ */

  const ARTISTS = A.CATALOG || [];
  const STYLES = [...new Set([...(A.STYLE_GROUPS || []), ...ARTISTS.map((a) => a.style)])];
  const RECIPES = R.RECIPES || [];
  const findRecipe = (id) =>
    RECIPES.find((r) => r.id === String(id || '').trim()) ||
    RECIPES.find((r) => r.name === String(id || '').trim()) ||
    null;
  const recipeBrief = (r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    model: r.model,
    note: r.note,
    artistCount: (r.artists || []).length,
    artists: (r.artists || []).map((a) => a.tag)
  });
  const DEFAULT_NEGATIVE = M.NEGATIVE ? M.NEGATIVE.base : '';
  const buildFromRecipe = (rec, subject) => {
    const s = String(subject || '').trim();
    const base = String(rec.prompt || '').replace(/[,\s]+$/, '');
    return { prompt: s ? `${base}, ${s}` : base, negative: rec.negative || DEFAULT_NEGATIVE };
  };

  /* ---------------- LLM（OpenAI 兼容接口，浏览器直连） ---------------- */

  const normalizeBaseUrl = C.normalizeBaseUrl || ((raw) => {
    let base = String(raw || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('未配置 LLM 接口地址');
    if (!/^https?:\/\//i.test(base)) throw new Error('接口地址要以 http:// 或 https:// 开头');
    if (!/\/v\d+$/i.test(base) && !/\/api\//i.test(base)) base += '/v1';
    return base;
  });

  /** 本地服务 CORS 失败时的可操作提示（Ollama / LM Studio 各有开关） */
  function localCorsHint(url) {
    const m = String(url || '').match(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?/i);
    if (!m) return '';
    const port = m[2] || '';
    if (port === '11434') {
      return '这是本地 Ollama：请设置环境变量 OLLAMA_ORIGINS=* 后重启 Ollama（Windows 可执行 setx OLLAMA_ORIGINS "*" 再重开）';
    }
    if (port === '1234') {
      return '这是本地 LM Studio：请在 Developer / 服务设置里打开「Enable CORS」开关后重试';
    }
    if (port === '1235') {
      return '这是本地小模型接口（Express）：已确认 /v1/* 返回 Access-Control-Allow-Origin: *，若仍被拦截请检查代理设置';
    }
    return '本地服务需开启跨域（CORS）才允许网页访问';
  }

  const libFriendlyFetchError = C.friendlyFetchError || ((e, url) => {
    const msg = String((e && e.message) || e || '未知错误');
    if (/Failed to fetch/i.test(msg)) {
      return `浏览器拦截了请求（CORS 跨域或网络不可达）：${url}。本地接口需允许跨域，或改用支持 CORS 的云端接口`;
    }
    return msg;
  });

  // 浏览器里 CORS / 网络失败统一抛 TypeError('Failed to fetch')，lib 版只认 node 的
  // 'fetch failed'，这里包一层并附上本地服务（Ollama / LM Studio）的开关提示
  const friendlyFetchError = (e, url) => {
    const msg = String((e && e.message) || e || '未知错误');
    if (/Failed to fetch|fetch failed/i.test(msg)) {
      const hint = localCorsHint(url);
      return `浏览器拦截了请求（CORS 跨域或网络不可达）：${url}。${hint ? hint + '；' : ''}云端接口需允许跨域，否则请改用桌面版`;
    }
    return libFriendlyFetchError(e, url);
  };

  /**
   * 推理模型（gemma4 / qwen3.5 / DeepSeek-R1 等）适配：
   *   - reasoning_effort=none：否则 max_tokens 全烧在 thinking 上，content 是空的
   *   - 去掉 json_object：这类接口只认 json_schema / text，传 json_object 直接 400
   * 只在本地推理接口上自动应用，云端接口保持原样（它们普遍支持 json_object）。
   */
  function reasoningAwareLlm(llm) {
    if (!llm || !llm.baseUrl) return llm;
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(String(llm.baseUrl));
    const isReasoning = /gemma\s*4|qwen\s*3|r1|reasoning|thinking/i.test(
      `${llm.model || ''} ${String(llm.baseUrl || '')}`
    );
    if (!isLocal && !isReasoning) return llm;
    const out = Object.assign({}, llm);
    const extra = Object.assign({}, llm.extraBody || {});
    if (extra.reasoning_effort === undefined) extra.reasoning_effort = 'none';
    // response_format: undefined 会让 JSON.stringify 丢掉这个字段，等价于不传
    if (extra.response_format === undefined && !('response_format' in extra)) extra.response_format = undefined;
    out.extraBody = extra;
    return out;
  }

  async function resolveModel(base, llm) {
    if (llm.model && String(llm.model).trim()) return String(llm.model).trim();
    // 不走 lib 的 resolveModel：它用原生 fetch 且报错不带 CORS 提示，这里用 realFetch 保证文案一致
    const headers = llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {};
    const r = await (window.cacheDataFetch || realFetch)(`${base}/models`, { headers }).catch((e) => {
      throw new Error(friendlyFetchError(e, base));
    });
    if (!r.ok) throw new Error(`没填模型名，且接口模型列表返回 ${r.status}；请到设置里点「拉取模型」`);
    const d = await r.json();
    const model = ((d && d.data) || []).map((x) => x && (x.id || x.name)).find(Boolean);
    if (!model) throw new Error('接口没返回任何模型，请在设置里点「拉取模型」并选一个');
    return String(model);
  }

  async function llmChat(llm, messages, opts = {}) {
    const base = normalizeBaseUrl(llm.baseUrl);
    const model = await resolveModel(base, llm);
    const body = {
      model,
      messages,
      temperature: typeof llm.temperature === 'number' ? llm.temperature : 0.8,
      max_tokens: opts.maxTokens || 900,
      stream: false
    };
    if (opts.json) body.response_format = { type: 'json_object' };
    if (llm.extraBody && typeof llm.extraBody === 'object') Object.assign(body, llm.extraBody);
    const headers = { 'Content-Type': 'application/json' };
    if (llm.apiKey) headers.Authorization = `Bearer ${llm.apiKey}`;
    let res;
    try {
      res = await (window.cacheDataFetch || realFetch)(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (e) {
      throw new Error(friendlyFetchError(e, base));
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`接口返回 ${res.status}：${t.slice(0, 240)}`);
    }
    const data = await res.json();
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    let content = (msg && msg.content) || '';
    if (!content && msg && msg.reasoning_content) content = msg.reasoning_content;
    return content;
  }

  async function discoverModels(llm) {
    const base = normalizeBaseUrl(llm.baseUrl);
    const headers = llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {};
    const attempts = [];
    const tryFetch = async (url) => {
      try {
        const r = await (window.cacheDataFetch || realFetch)(url, { headers });
        const text = await r.text().catch(() => '');
        let data = null;
        try { data = JSON.parse(text); } catch { /* 非 JSON */ }
        return { ok: r.ok, status: r.status, data, text: text.slice(0, 160) };
      } catch (e) {
        return { ok: false, status: 0, error: friendlyFetchError(e, url) };
      }
    };

    const a = await tryFetch(`${base}/models`);
    if (a.ok && a.data) {
      const models = (a.data.data || []).map((x) => x && (x.id || x.name)).filter(Boolean);
      if (models.length) return { models, source: 'openai', baseUrl: base, attempts };
      attempts.push({ source: 'openai', status: a.status, detail: '接口返回了空列表' });
    } else {
      attempts.push({ source: 'openai', status: a.status, detail: a.error || a.text || `HTTP ${a.status}` });
    }

    const origin = base.replace(/\/v\d+$/, '');
    const b = await tryFetch(`${origin}/api/tags`);
    if (b.ok && b.data) {
      const models = (b.data.models || []).map((x) => x && x.name).filter(Boolean);
      if (models.length) return { models, source: 'ollama', baseUrl: origin + '/v1', attempts };
      attempts.push({ source: 'ollama', status: b.status, detail: '接口返回了空列表' });
    } else {
      attempts.push({ source: 'ollama', status: b.status, detail: b.error || b.text || `HTTP ${b.status}` });
    }
    const firstDetail = (attempts.find((a) => a.detail) || {}).detail || '';
    const hint = localCorsHint(base);
    throw Object.assign(
      new Error(`没拉到模型列表${hint ? '：' + hint : firstDetail ? '：' + firstDetail : ''}`),
      { attempts, baseUrl: base }
    );
  }

  /* ------------------------------------------------------------------ */
  /* 路由注册                                                            */
  /* ------------------------------------------------------------------ */

  // ---------- bootstrap / app-info ----------

  register('GET', '/api/bootstrap', () => ({
    config: configView(),
    presets: {
      styles: P.STYLE_PRESETS || [],
      templates: P.PROMPT_TEMPLATES || [],
      negatives: P.NEGATIVE_PRESETS || [],
      models: P.MODELS || [],
      sizes: P.SIZE_PRESETS || [],
      styleGroups: STYLES,
      artistCount: ARTISTS.length,
      llmPresets: LLM_PRESETS
    }
  }));

  register('GET', '/api/app-info', () => APP_INFO);

  // ---------- state ----------

  register('GET', '/api/state', () => stateView());

  // ---------- config ----------

  register('GET', '/api/config', () => ({ config: configView() }));

  register('POST', '/api/config', (init) => {
    const b = readBodySync(init);
    const { apiKey, model, intervalSeconds, llm, proxy } = b;
    if (typeof apiKey === 'string') cfg.apiKey = apiKey.trim();
    if (typeof model === 'string' && model) cfg.model = model;
    if (typeof proxy === 'string') cfg.proxy = proxy.trim();
    if (intervalSeconds != null) {
      cfg.intervalSeconds = Math.max(2, Math.min(600, Number(intervalSeconds) || DEFAULT_CFG.intervalSeconds));
    }
    if (llm && typeof llm === 'object') {
      if (typeof llm.enabled === 'boolean') cfg.llm.enabled = llm.enabled;
      if (typeof llm.preset === 'string' && LLM_PRESETS.some((p) => p.id === llm.preset)) cfg.llm.preset = llm.preset;
      if (typeof llm.baseUrl === 'string') cfg.llm.baseUrl = llm.baseUrl.trim();
      if (typeof llm.model === 'string') cfg.llm.model = llm.model.trim();
      // 打标模型与两个行为开关：以前没进白名单，页面一保存就被丢掉，表现为「切个页面配置就没了」
      if (typeof llm.taggerModel === 'string') cfg.llm.taggerModel = llm.taggerModel.trim();
      if (typeof llm.taggerBaseUrl === 'string') cfg.llm.taggerBaseUrl = llm.taggerBaseUrl.trim();
      if (typeof llm.strictCandidates === 'boolean') cfg.llm.strictCandidates = llm.strictCandidates;
      if (typeof llm.fastDetails === 'boolean') cfg.llm.fastDetails = llm.fastDetails;
      if (typeof llm.promptTier === 'string' && ['light', 'normal', 'rich', 'max'].indexOf(llm.promptTier) >= 0) cfg.llm.promptTier = llm.promptTier;
      if (llm.retryTries != null) cfg.llm.retryTries = Math.max(1, Math.min(6, Number(llm.retryTries) || 3));
      if (llm.retryDelayMs != null) cfg.llm.retryDelayMs = Math.max(200, Math.min(10000, Number(llm.retryDelayMs) || 1200));
      if (llm.retryDeadlineMs != null) cfg.llm.retryDeadlineMs = Math.max(5000, Math.min(600000, Number(llm.retryDeadlineMs) || 180000));
      if (typeof llm.apiKey === 'string' && llm.apiKey.trim()) cfg.llm.apiKey = llm.apiKey.trim();
      if (llm.clearApiKey) cfg.llm.apiKey = '';
      if (llm.temperature != null) {
        cfg.llm.temperature = Math.max(0, Math.min(2, Number(llm.temperature) || 0.8));
      }
      if (llm.extraBody !== undefined) {
        const raw = String(llm.extraBody || '').trim();
        if (!raw) {
          cfg.llm.extraBody = null;
        } else {
          try {
            cfg.llm.extraBody = JSON.parse(raw);
          } catch {
            return bad(400, 'LLM 额外参数不是合法 JSON');
          }
        }
      }
    }
    saveCfg();
    return { config: configView() };
  });

  // ---------- jobs ----------

  register('POST', '/api/jobs', (init) => {
    const b = readBodySync(init);
    const bid = normalizeBackend(b.backend || cfg.backend);
    if (bid === 'novelai' && !String(cfg.apiKey || '').trim()) {
      return bad(400, '请先在设置里填入 NovelAI API Key');
    }
    if (bid === 'openai-image' && !String(backendConf('openai-image').apiKey || '').trim()) {
      return bad(400, '请先在设置里填入 OpenAI 兼容接口的 API Key');
    }
    const prompt = String(b.prompt || '').trim();
    if (!prompt) return bad(400, '提示词不能为空');
    const job = createJob(b);
    return { id: job.id, prompt: job.params.prompt };
  });

  register('GET', '/api/jobs/:id', (init, params) => {
    const j = jobs.find((x) => x.id === params.id);
    if (!j) return bad(404, '任务不存在');
    return { job: publicJob(j) };
  });

  register('POST', '/api/jobs/:id/cancel', (init, params) => {
    const job = jobs.find((j) => j.id === params.id);
    if (!job) return bad(404, '任务不存在');
    job.canceled = true;
    if (job.status === 'queued') job.status = 'canceled';
    return { id: job.id, status: job.status };
  });

  // ---------- auto（一句话编排 → 入队） ----------

  register('POST', '/api/auto', async (init) => {
    const b = await readBody(init);
    const bid = normalizeBackend(b.backend || cfg.backend);
    if (bid === 'novelai' && !String(cfg.apiKey || '').trim()) {
      return bad(400, '未配置 NovelAI API Key');
    }
    if (bid === 'openai-image' && !String(backendConf('openai-image').apiKey || '').trim()) {
      return bad(400, '未配置 OpenAI 兼容接口的 API Key');
    }
    const { idea, styleHint, useLLM, count, size, steps, guidance, seed, model, recipeId, subject } = b;
    if (!idea && !recipeId) return bad(400, 'idea 或 recipeId 至少要给一个');

    let prompt, negative, source, extra = {};

    if (recipeId) {
      const rec = findRecipe(recipeId);
      if (!rec) return bad(404, '配方不存在');
      const built = buildFromRecipe(rec, subject || (idea && C.ideaToSubject ? C.ideaToSubject(idea) : ''));
      prompt = built.prompt;
      negative = built.negative;
      source = 'recipe';
      extra = { recipe: recipeBrief(rec) };
    } else {
      const r = await C.compose({
        llm: reasoningAwareLlm(cfg.llm),
        idea: String(idea).trim(),
        catalog: ARTISTS,
        styleHint: styleHint || '',
        useLLM: useLLM !== false,
        model: model || cfg.model
      });
      // LLM 接口跨域被浏览器拦截时：给出明确人话（本地模型附开关提示），不再静默退化为规则兜底
      if (r.source === 'fallback' && r.error && /Failed to fetch|CORS|跨域|浏览器拦截/i.test(r.error)) {
        const hint = localCorsHint(cfg.llm && cfg.llm.baseUrl);
        return bad(502, hint
          ? `本地模型接口不允许跨域：${hint}`
          : '该接口不允许浏览器跨域：请让接口服务开启 CORS，或改用桌面版');
      }
      prompt = r.prompt;
      negative = r.negative;
      source = r.source === 'llm' ? 'llm' : 'fallback';
      extra = {
        error: r.error || null,
        droppedArtists: r.dropped,
        warnings: r.warnings,
        plan: r.plan
      };
    }

    const job = createJob({
      prompt,
      artists: '',
      style: '',
      negative,
      model,
      size,
      count,
      steps,
      guidance,
      seed,
      qualityToggle: false,
      source
    });

    return {
      jobId: job.id,
      source,
      ...extra,
      prompt: job.params.prompt,
      negative,
      count: job.count
    };
  });

  // ---------- backends ----------

  register('GET', '/api/backends', () => backendsView());

  const saveBackendsHandler = (init) => {
    const b = readBodySync(init);
    if (typeof b.backend === 'string') {
      const next = b.backend.trim();
      if (!BACKEND_IDS.includes(next)) return bad(400, `未知后端：${next}`);
      cfg.backend = next;
    }
    if (b.backends && typeof b.backends === 'object' && !Array.isArray(b.backends)) {
      for (const [id, patch] of Object.entries(b.backends)) {
        if (!BACKEND_IDS.includes(id) || !patch || typeof patch !== 'object') continue;
        const next = { ...(cfg.backends[id] || {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'clearApiKey') {
            if (v === true) next.apiKey = '';
            continue;
          }
          if (k === 'apiKey') {
            // 空串表示「不修改」，避免前端读不到完整密钥时误清空
            if (typeof v === 'string' && v.trim()) next.apiKey = v.trim();
            continue;
          }
          if (k in BACKEND_FIELDS) next[k] = typeof v === 'string' ? v.trim() : v;
        }
        cfg.backends[id] = next;
        // novelai 的 key 与首页设置共用一份，避免两处不一致
        if (id === 'novelai' && typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
          cfg.apiKey = patch.apiKey.trim();
        }
      }
    }
    saveCfg();
    return backendsView();
  };
  // app.js 用 PUT，/backends 页可能用 POST，两条都注册
  register('PUT', '/api/backends', saveBackendsHandler);
  register('POST', '/api/backends', saveBackendsHandler);

  register('POST', '/api/backends/test', async (init) => {
    const b = readBodySync(init);
    const id = normalizeBackend((b && b.backend) || cfg.backend);
    const r = await backendTest(id);
    return { reachable: r.ok, status: r.status, message: r.message };
  });

  // ---------- account ----------

  register('GET', '/api/account', async () => {
    const key = String(cfg.apiKey || '').trim();
    if (!key) return bad(400, '未配置 API Key');

    const headers = { Authorization: `Bearer ${key}`, 'User-Agent': 'nai-studio-web/1.0' };
    // 先用 OPTIONS 预检 CORS；不通再试备用域名；都不通回 mock（前端能渲染，注明受限）
    const probe = async (url) => {
      try {
        await (window.cacheDataFetch || realFetch)(url, { method: 'OPTIONS', headers: {} });
        return true;
      } catch {
        return false;
      }
    };
    let url = NAI_ACCOUNT_URL_ALT;
    if (!(await probe(url))) {
      if (await probe(NAI_ACCOUNT_URL)) url = NAI_ACCOUNT_URL;
      else {
        return {
          tier: 3,
          anlas: 0,
          mock: true,
          restricted: true,
          note: '浏览器跨域受限，订阅信息为模拟数据；出图链路不受影响（image.novelai.net 已放行 CORS）'
        };
      }
    }

    try {
      const r = await (window.cacheDataFetch || realFetch)(url, { headers });
      if (!r.ok) return bad(r.status, `校验失败（${r.status}）`);
      const data = await r.json();
      const t = data.trainingStepsLeft || {};
      const anlas = (t.fixedTrainingStepsLeft || 0) + (t.purchasedTrainingSteps || 0);
      return { tier: data.tier, anlas };
    } catch (e) {
      return {
        tier: 3,
        anlas: 0,
        mock: true,
        restricted: true,
        note: `浏览器直连失败（${e.message}），订阅信息为模拟数据；出图链路不受影响`
      };
    }
  });

  // ---------- LLM ----------

  register('GET', '/api/llm/models', async () => {
    try {
      const d = await discoverModels(cfg.llm);
      return { ...d, current: cfg.llm.model || '' };
    } catch (e) {
      return {
        models: [], source: '', baseUrl: '', current: cfg.llm.model || '',
        error: e.message, attempts: e.attempts || []
      };
    }
  });

  const llmTestHandler = async () => {
    const steps = [];
    let models = [];

    let base = '';
    try {
      base = normalizeBaseUrl(cfg.llm.baseUrl);
      steps.push({ name: '接口地址', ok: true, detail: base });
    } catch (e) {
      steps.push({ name: '接口地址', ok: false, detail: e.message });
      return { passed: false, steps, model: '' };
    }

    try {
      const d = await discoverModels(cfg.llm);
      models = d.models;
      steps.push({
        name: '模型列表', ok: true,
        detail: `${d.source === 'ollama' ? 'Ollama 原生接口' : 'OpenAI 接口'} · 发现 ${models.length} 个模型`
      });
    } catch (e) {
      steps.push({ name: '模型列表', ok: false, warn: true, detail: e.message, attempts: e.attempts });
    }

    const chosen = String(cfg.llm.model || '').trim() || models[0] || '';
    if (!chosen) {
      steps.push({ name: '对话请求', ok: false, detail: '没有可用模型，先点「拉取模型」' });
      return { passed: false, steps, model: '', models };
    }
    if (models.length && !models.includes(chosen)) {
      steps.push({ name: '模型名', ok: false, warn: true, detail: `「${chosen}」不在接口列表里，仍会尝试；失败请重选` });
    }

    try {
      const reply = await llmChat(reasoningAwareLlm(cfg.llm), [{ role: 'user', content: '只回复两个字：可用' }], {
        maxTokens: 32
      });
      steps.push({
        name: '对话请求', ok: true,
        detail: `${chosen} · ${String(reply).replace(/\s+/g, ' ').slice(0, 80)}`
      });
    } catch (e) {
      steps.push({ name: '对话请求', ok: false, detail: e.message });
    }

    const passed = steps.filter((s) => !s.warn).every((s) => s.ok);
    return { passed, steps, model: chosen, models: models.slice(0, 100) };
  };
  // server.js 用 GET；分片约定 POST，两条都注册
  register('GET', '/api/llm/test', llmTestHandler);
  register('POST', '/api/llm/test', llmTestHandler);

  // ---------- update-check ----------

  register('GET', '/api/update-check', async () => {
    if (!APP_INFO.repo) return { configured: false, current: APP_INFO.version };
    try {
      const r = await (window.cacheDataFetch || realFetch)(GITHUB_RELEASE_URL, {
        headers: { 'User-Agent': 'xiaolaohu-studio-web', Accept: 'application/vnd.github+json' }
      });
      if (!r.ok) return { configured: true, ok: false, status: r.status, current: APP_INFO.version };
      const j = await r.json();
      const latest = String(j.tag_name || '').replace(/^v/i, '');
      return {
        configured: true,
        ok: true,
        current: APP_INFO.version,
        latest,
        hasUpdate: !!latest && latest !== APP_INFO.version,
        url: j.html_url || '',
        notes: (j.body || '').slice(0, 1200),
        publishedAt: j.published_at || ''
      };
    } catch (e) {
      return { configured: true, ok: false, error: e.message, current: APP_INFO.version };
    }
  });

  // ---------- 杂项 ----------

  register('GET', '/api/health', () => ({ up: true }));

  // 桌面版：把生成的图登记为画风预设封面（写 cover-preset-<id>.png）。网页版无文件系统，空实现。
  register('POST', '/api/preset-cover', () => ({ cover: '', created: false }));

  // 删除一张图：从 IndexedDB 移除，并从任务 items 里摘掉（作品墙不再显示）
  register('DELETE', '/api/images/:name', async (init, params) => {
    const name = String(params.name || '');
    if (!/^[\w.-]+\.png$/.test(name)) return bad(400, '非法文件名');
    await idb.deleteImage(name);
    if (urlCache.has(name)) {
      try { URL.revokeObjectURL(urlCache.get(name)); } catch { /* ignore */ }
      urlCache.delete(name);
    }
    for (const j of jobs) {
      const idx = (j.items || []).findIndex((it) => it.name === name);
      if (idx >= 0) {
        j.items.splice(idx, 1);
        break;
      }
    }
    return {};
  });

  /* ------------------------------------------------------------------ */
  /* 内部工具：同步读 body（config / backends 等 handler 是同步的）       */
  /* ------------------------------------------------------------------ */

  function readBodySync(init) {
    const raw = init && init.body;
    if (typeof raw !== 'string' || !raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  }
})();
