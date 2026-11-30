'use strict';

/**
 * 多出图后端统一入口。
 *
 * 契约：generate(params) -> Promise<Buffer>（图片二进制；NovelAI 分支返回 zip，
 * 由 server.js 的 extractImage 解包，其余分支直接返回 PNG/JPEG Buffer）。
 * 按 cfg.backend 分发，抛出的错误统一带 [后端名] 前缀。
 *
 * 依赖约束：只使用 Node 内置能力（fetch / AbortSignal / Buffer / URL / setTimeout），
 * 不引入任何新 npm 依赖。server.js 启动时已把 globalThis.fetch 换成带代理的
 * netFetch（尊重 NO_PROXY，本机 127.0.0.1 直连），本模块默认复用它。
 */

const NA_IMAGE_URL = 'https://image.novelai.net/ai/generate-image';
const NA_ACCOUNT_URL = 'https://image.novelai.net/user/subscription';

/** 设置页通用字段定义（含占位说明，前端按后端声明的 fields 渲染） */
const FIELDS = {
  baseUrl: { label: '服务地址 baseUrl', placeholder: '', hint: '接口根地址，末尾不要带斜杠' },
  apiKey: { label: 'API Key / Token', placeholder: '留空表示不修改', hint: '只存本地 config.json，接口只回显掩码' },
  model: { label: '模型 / checkpoint', placeholder: '', hint: '' },
  sampler: { label: '采样器 sampler', placeholder: '', hint: '' },
  steps: { label: '步数 steps', placeholder: '', hint: '' },
  cfgScale: { label: 'CFG Scale', placeholder: '', hint: '' },
  scheduler: { label: '调度器 scheduler', placeholder: '', hint: '' },
  size: { label: '图片尺寸 size', placeholder: '1024x1024', hint: '' }
};

/** 各后端默认配置。用户配置写在 cfg.backends[id]，按字段合并覆盖这里 */
const DEFAULTS = {
  novelai: { baseUrl: 'https://image.novelai.net', apiKey: '', model: '', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' },
  'sd-webui': { baseUrl: 'http://127.0.0.1:7860', apiKey: '', model: '', sampler: 'DPM++ 2M', steps: '28', cfgScale: '7', scheduler: '', size: '' },
  comfyui: { baseUrl: 'http://127.0.0.1:8188', apiKey: '', model: '', sampler: 'euler', steps: '20', cfgScale: '7', scheduler: 'normal', size: '' },
  'openai-image': { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'dall-e-3', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' },
  runninghub: { baseUrl: 'https://www.runninghub.ai', apiKey: '', model: '', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' },
  banana: { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: '', model: '', sampler: '', steps: '', cfgScale: '', scheduler: '', size: '' }
};

/**
 * 后端清单。implemented:false 的是「待接入」占位，下拉框不会列出，
 * 但设置页会展示卡片说明来源，generate 命中时给出明确提示。
 * source 指向 docs/INTERFACES.md 的对应小节。
 */
const CATALOG = [
  {
    id: 'novelai', label: 'NovelAI 官方', implemented: true,
    fields: ['apiKey', 'model'],
    source: 'docs/INTERFACES.md · A 节「NovelAI 官方生图」+「NovelAI 额度查询」',
    note: '默认后端。POST https://image.novelai.net/ai/generate-image，Bearer pst-… 鉴权，返回 zip。API Key 与首页「设置」共用；代理在首页设置里配。模型 / 采样器 / 尺寸 / 种子仍由出图页参数决定，此处「模型」仅作记录。',
    docFields: 'apiKey / proxy（顶层 cfg）/ model / width / height / steps / guidance / sampler / seed'
  },
  {
    id: 'sd-webui', label: 'SD WebUI（A1111 / Forge）', implemented: true,
    fields: ['baseUrl', 'apiKey', 'model', 'sampler', 'steps', 'cfgScale'],
    source: 'docs/INTERFACES.md · A 节「SD WebUI / A1111 / Forge 直连」+ B 节',
    note: 'POST {baseUrl}/sdapi/v1/txt2img，响应 images[0] 是 base64 PNG。apiKey 对应插件的 st_chatu8_sd_auth，按插件原样做 Basic base64（可留空）。model 映射到 override_settings.sd_model_checkpoint。',
    docFields: 'prompt / negative_prompt / width / height / steps / cfg_scale / sampler_name / seed / override_settings'
  },
  {
    id: 'comfyui', label: 'ComfyUI', implemented: true,
    fields: ['baseUrl', 'model', 'sampler', 'scheduler', 'steps', 'cfgScale'],
    source: 'docs/INTERFACES.md · A 节「ComfyUI 提交 / 轮询 / 取图」',
    note: 'POST {baseUrl}/prompt 提交工作流 → 轮询 /history/{prompt_id} → GET /view 取图。基于插件内置 workflow 的节点结构精简为纯内置节点版（CheckpointLoaderSimple → CLIPTextEncode ×2 → EmptyLatentImage → KSampler → VAEDecode → SaveImage），不依赖 WeiLin 等第三方节点。model 留空时自动从 /object_info 取第一个 checkpoint。',
    docFields: 'prompt / negative_prompt / width / height / steps / cfg / sampler_name / scheduler / seed / ckpt_name'
  },
  {
    id: 'openai-image', label: 'OpenAI 兼容图像接口（DALL·E / Grok）', implemented: true,
    fields: ['baseUrl', 'apiKey', 'model', 'size'],
    source: 'docs/INTERFACES.md · A 节「Grok / OpenAI 原生图像接口」',
    note: 'POST {baseUrl}/v1/images/generations（baseUrl 已以 /v1 结尾则不重复拼接），响应 data[0].b64_json 或 url。对应插件 banana.useGrokFormat 的纯文生图分支。标准接口不支持 seed，故不传。',
    docFields: 'model / prompt / n / size / response_format'
  },
  {
    id: 'runninghub', label: 'RunningHub 云端 ComfyUI（待接入）', implemented: false,
    fields: ['baseUrl', 'apiKey', 'model'],
    source: 'docs/INTERFACES.md · A 节「RunningHub 云端 ComfyUI」',
    note: '异步任务模型：run/workflow → query 轮询 → 下载产物，另有素材上传与账户状态。改造量最大且需云端账号，暂留占位。',
    docFields: 'apiKey / workflowId / nodeInfoList / 尺寸 / 步数 / 种子'
  },
  {
    id: 'banana', label: 'Banana / Gemini / Imagen（待接入）', implemented: false,
    fields: ['baseUrl', 'apiKey', 'model'],
    source: 'docs/INTERFACES.md · A 节「Banana / Gemini 图像生成」',
    note: '响应是 candidates[].content.parts[].inline_data，且强依赖多轮会话预设，与「提示词 → 图片 Buffer」契约差异较大，暂留占位。',
    docFields: 'apiUrl / apiKey / model / aspectRatio / imageSize / conversationPresets'
  }
];

const IDS = CATALOG.map((b) => b.id);

function normalize(backend) {
  return IDS.includes(backend) ? backend : 'novelai';
}

/** 取某个后端的生效配置（默认值 + 用户配置）。novelai 的 key 回退到顶层 cfg.apiKey */
function conf(cfg, id) {
  const merged = { ...(DEFAULTS[id] || {}), ...(((cfg && cfg.backends) || {})[id] || {}) };
  if (id === 'novelai') {
    merged.baseUrl = 'https://image.novelai.net';
    merged.apiKey = String(merged.apiKey || '').trim() || String((cfg && cfg.apiKey) || '').trim();
  }
  return merged;
}

/** 脱敏配置视图：apiKey 永远回空，只给 keyHint */
function view(cfg) {
  return {
    backend: normalize(cfg && cfg.backend),
    fieldDefs: FIELDS,
    backends: CATALOG.map((b) => {
      const c = conf(cfg, b.id);
      const key = String(c.apiKey || '').trim();
      return {
        ...b,
        config: {
          ...c,
          apiKey: '',
          hasKey: !!key,
          keyHint: key ? `${key.slice(0, 5)}••••${key.slice(-4)}` : ''
        }
      };
    })
  };
}

class BackendError extends Error {
  constructor(backend, message, opts = {}) {
    super(`[${backend}] ${message}`);
    this.name = 'BackendError';
    this.backend = backend;
    this.status = opts.status;
    this.fatal = !!opts.fatal;
    this.netish = !!opts.netish;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function num(v, d) {
  if (v === '' || v == null) return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function trimBase(v, fallback) {
  return String(v || '').trim().replace(/\/+$/, '') || fallback;
}

function decodeBase64Image(raw, backend) {
  const b64 = String(raw || '').replace(/^data:image\/[^;]+;base64,/i, '').trim();
  if (!b64) throw new BackendError(backend, '图片 base64 为空');
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new BackendError(backend, '图片 base64 解码失败');
  return buf;
}

async function call(fetchFn, backend, url, opts) {
  try {
    return await fetchFn(url, opts);
  } catch (err) {
    throw new BackendError(backend, `连接失败（${err.message}）`, { netish: true });
  }
}

async function requireOk(res, backend) {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j.message || j.error || j.detail || text;
  } catch {
    /* 保持原文 */
  }
  throw new BackendError(
    backend,
    `生成失败（${res.status}）：${String(msg).slice(0, 300)}`,
    { status: res.status, fatal: res.status === 401 || res.status === 402 || res.status === 403 }
  );
}

function basicAuth(value) {
  return value ? { Authorization: `Basic ${Buffer.from(String(value)).toString('base64')}` } : {};
}

function bearerAuth(value) {
  return value ? { Authorization: `Bearer ${String(value).trim()}` } : {};
}

/* ------------------------------------------------------------------ */
/* novelai：从 server.js 原样迁移，请求 / 超时 / 状态判断保持一致        */
/* ------------------------------------------------------------------ */
async function genNovelAI(cfg, c, payload, fetchFn) {
  let res;
  try {
    res = await fetchFn(NA_IMAGE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${c.apiKey.trim()}`,
        'User-Agent': 'nai-studio/1.0'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(cfg.timeoutMs)
    });
  } catch (err) {
    const netish =
      err.name === 'TimeoutError' ||
      /fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|reset/i.test(err.message || '');
    throw new BackendError(
      'novelai',
      netish
        ? `与 NovelAI 的连接中断（${err.message}）。检查代理是否对本机进程生效。`
        : `网络请求失败：${err.message}`,
      { netish }
    );
  }

  // 成功时返回 zip 原始字节，交给 server.js 的 extractImage 解包
  if (res.ok) return Buffer.from(await res.arrayBuffer());

  const text = await res.text().catch(() => '');
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j.message || j.error || text;
  } catch {
    /* 保持原文 */
  }

  if (res.status === 402) {
    throw new BackendError('novelai', `点数不足：${msg}`, { status: 402, fatal: true });
  }
  if (res.status === 401 || res.status === 403) {
    throw new BackendError(
      'novelai',
      `鉴权失败（${res.status}）：请检查 API Key 是否为 pst- 开头的 Persistent Token`,
      { status: res.status, fatal: true }
    );
  }
  if (res.status === 429) {
    throw new BackendError('novelai', '持续被限流（429），请把出图间隔调大一些再试', { status: 429 });
  }
  throw new BackendError('novelai', `生成失败（${res.status}）：${String(msg).slice(0, 300)}`, {
    status: res.status
  });
}

/* ------------------------------------------------------------------ */
/* sd-webui：A1111 / Forge                                             */
/* ------------------------------------------------------------------ */
async function genSdWebui(cfg, c, payload, seed, fetchFn) {
  const base = trimBase(c.baseUrl, DEFAULTS['sd-webui'].baseUrl);
  const p = payload.parameters || {};
  const body = {
    prompt: payload.input || '',
    negative_prompt: p.negative_prompt || '',
    width: num(p.width, 1024),
    height: num(p.height, 1024),
    steps: num(c.steps, num(p.steps, 28)),
    cfg_scale: num(c.cfgScale, num(p.scale, 7)),
    sampler_name: c.sampler || 'DPM++ 2M',
    seed,
    n_samples: 1
  };
  if (c.model) body.override_settings = { sd_model_checkpoint: c.model };

  const res = await call(fetchFn, 'sd-webui', `${base}/sdapi/v1/txt2img`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...basicAuth(c.apiKey) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs)
  });
  await requireOk(res, 'sd-webui');

  let j;
  try {
    j = await res.json();
  } catch {
    throw new BackendError('sd-webui', '响应不是合法 JSON（确认服务是 A1111 / Forge 且已开启 API）');
  }
  const b64 = j && Array.isArray(j.images) && j.images[0];
  if (!b64) {
    throw new BackendError('sd-webui', '响应中没有 images[0]（SD WebUI 可能未返回图片）');
  }
  return decodeBase64Image(b64, 'sd-webui');
}

/* ------------------------------------------------------------------ */
/* comfyui：纯内置节点最小工作流（源自插件 workers.js 的 json）          */
/* ------------------------------------------------------------------ */
function comfyWorkflow(c, payload, seed, ckpt) {
  const p = payload.parameters || {};
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: payload.input || '', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: p.negative_prompt || '', clip: ['1', 1] } },
    '4': {
      class_type: 'EmptyLatentImage',
      inputs: { width: num(p.width, 1024), height: num(p.height, 1024), batch_size: 1 }
    },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: num(c.steps, num(p.steps, 20)),
        cfg: num(c.cfgScale, num(p.scale, 7)),
        sampler_name: c.sampler || 'euler',
        scheduler: c.scheduler || 'normal',
        denoise: 1,
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0]
      }
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'nai-studio', images: ['6', 0] } }
  };
}

function findImages(outputs) {
  const out = [];
  for (const node of Object.values(outputs || {})) {
    if (node && Array.isArray(node.images)) out.push(...node.images.filter((i) => i && i.filename));
  }
  return out;
}

async function firstCheckpoint(fetchFn, base) {
  const res = await call(fetchFn, 'comfyui', `${base}/object_info/CheckpointLoaderSimple`, {
    signal: AbortSignal.timeout(10000)
  });
  await requireOk(res, 'comfyui');
  const info = await res.json();
  const list = info && info.CheckpointLoaderSimple &&
    info.CheckpointLoaderSimple.input &&
    info.CheckpointLoaderSimple.input.required &&
    info.CheckpointLoaderSimple.input.required.ckpt_name &&
    info.CheckpointLoaderSimple.input.required.ckpt_name[0];
  return Array.isArray(list) && list.length ? list[0] : '';
}

async function genComfyUI(cfg, c, payload, seed, fetchFn) {
  const base = trimBase(c.baseUrl, DEFAULTS.comfyui.baseUrl);
  const ckpt = String(c.model || '').trim() || (await firstCheckpoint(fetchFn, base));
  if (!ckpt) {
    throw new BackendError(
      'comfyui',
      '未指定 checkpoint（模型），且无法从 /object_info 自动获取。请在设置页填写模型名',
      { fatal: true }
    );
  }

  const submit = await call(fetchFn, 'comfyui', `${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: 'nai-studio', prompt: comfyWorkflow(c, payload, seed, ckpt) }),
    signal: AbortSignal.timeout(30000)
  });
  await requireOk(submit, 'comfyui');
  const { prompt_id: promptId } = await submit.json();
  if (!promptId) throw new BackendError('comfyui', '提交工作流后未返回 prompt_id');

  const deadline = Date.now() + Math.max(15000, Math.min(cfg.timeoutMs || 120000, 300000));
  let image = null;
  while (Date.now() < deadline) {
    await sleep(1000);
    let histRes;
    try {
      histRes = await fetchFn(`${base}/history/${encodeURIComponent(promptId)}`, {
        signal: AbortSignal.timeout(10000)
      });
    } catch {
      continue; // 轮询期间服务短暂不可达，继续等
    }
    if (!histRes.ok) continue;
    let hist;
    try {
      hist = await histRes.json();
    } catch {
      continue;
    }
    const entry = hist && hist[promptId];
    if (!entry) continue;
    if (entry.status && entry.status.status_str === 'error') {
      throw new BackendError('comfyui', `工作流执行失败：${JSON.stringify(entry.status.messages || '').slice(0, 300)}`);
    }
    const imgs = findImages(entry.outputs);
    if (imgs.length) {
      image = imgs[0];
      break;
    }
  }
  if (!image) throw new BackendError('comfyui', '等待生成结果超时（可调大 cfg.timeoutMs）');

  const q = new URLSearchParams({
    filename: image.filename,
    subfolder: image.subfolder || '',
    type: image.type || 'output'
  });
  const viewRes = await call(fetchFn, 'comfyui', `${base}/view?${q.toString()}`, {
    signal: AbortSignal.timeout(30000)
  });
  await requireOk(viewRes, 'comfyui');
  return Buffer.from(await viewRes.arrayBuffer());
}

/* ------------------------------------------------------------------ */
/* openai-image：OpenAI 兼容 /v1/images/generations                     */
/* ------------------------------------------------------------------ */
async function genOpenAIImage(cfg, c, payload, fetchFn) {
  const base = trimBase(c.baseUrl, DEFAULTS['openai-image'].baseUrl);
  // 与插件 resolveGrokGenerationsUrl 一致：baseUrl 已以 /v1 结尾就不再拼 /v1
  const url = /\/v1$/i.test(base)
    ? `${base}/images/generations`
    : `${base}/v1/images/generations`;
  const p = payload.parameters || {};
  const body = {
    model: c.model || 'dall-e-3',
    prompt: payload.input || '',
    n: 1,
    size: String(c.size || '').trim() || `${num(p.width, 1024)}x${num(p.height, 1024)}`,
    response_format: 'b64_json'
  };

  const res = await call(fetchFn, 'openai-image', url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...bearerAuth(c.apiKey) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs)
  });
  await requireOk(res, 'openai-image');

  let j;
  try {
    j = await res.json();
  } catch {
    throw new BackendError('openai-image', '响应不是合法 JSON');
  }
  const item =
    (j && j.data && j.data[0]) ||
    (j && Array.isArray(j.images) && j.images.length
      ? typeof j.images[0] === 'string' ? { b64_json: j.images[0] } : j.images[0]
      : null) ||
    (j && j.image ? { b64_json: j.image } : null);
  if (!item) throw new BackendError('openai-image', '响应中没有图片数据（data[0] / images / image）');
  if (item.b64_json) return decodeBase64Image(item.b64_json, 'openai-image');
  if (item.url) {
    const r = await call(fetchFn, 'openai-image', item.url, { signal: AbortSignal.timeout(30000) });
    await requireOk(r, 'openai-image');
    return Buffer.from(await r.arrayBuffer());
  }
  throw new BackendError('openai-image', '图片项里既没有 b64_json 也没有 url');
}

/* ------------------------------------------------------------------ */
/* 统一分发                                                            */
/* ------------------------------------------------------------------ */
async function generate({ cfg, payload, seed, fetchImpl }) {
  const backend = normalize(cfg && cfg.backend);
  const c = conf(cfg, backend);
  const fetchFn = fetchImpl || globalThis.fetch;

  switch (backend) {
    case 'novelai':
      return genNovelAI(cfg, c, payload, fetchFn);
    case 'sd-webui':
      return genSdWebui(cfg, c, payload, seed, fetchFn);
    case 'comfyui':
      return genComfyUI(cfg, c, payload, seed, fetchFn);
    case 'openai-image':
      return genOpenAIImage(cfg, c, payload, fetchFn);
    default: {
      const meta = CATALOG.find((b) => b.id === backend);
      throw new BackendError(
        backend,
        `后端「${meta ? meta.label : backend}」尚未实现（待接入）。请在 /backends 页面选择已实现的后端。详见 ${meta ? meta.source : 'docs/INTERFACES.md'}`,
        { fatal: true }
      );
    }
  }
}

/** 连通性探测。只做轻量只读请求，不触发真实出图 */
async function test(cfg, backend, fetchImpl) {
  const id = normalize(backend);
  const c = conf(cfg, id);
  const fetchFn = fetchImpl || globalThis.fetch;
  const opts = { signal: AbortSignal.timeout(8000) };
  let url;

  switch (id) {
    case 'novelai':
      url = NA_ACCOUNT_URL;
      opts.headers = { ...bearerAuth(c.apiKey), 'User-Agent': 'nai-studio/1.0' };
      break;
    case 'sd-webui':
      url = `${trimBase(c.baseUrl, DEFAULTS['sd-webui'].baseUrl)}/sdapi/v1/options`;
      opts.headers = basicAuth(c.apiKey);
      break;
    case 'comfyui':
      url = `${trimBase(c.baseUrl, DEFAULTS.comfyui.baseUrl)}/system_stats`;
      break;
    case 'openai-image': {
      const base = trimBase(c.baseUrl, DEFAULTS['openai-image'].baseUrl);
      url = /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
      opts.headers = bearerAuth(c.apiKey);
      break;
    }
    default:
      return { ok: false, message: `[${id}] 后端尚未实现（待接入）` };
  }

  try {
    const r = await fetchFn(url, opts);
    if (r.status === 401 || r.status === 403) {
      return { ok: true, status: r.status, message: `[${id}] 服务可达，但鉴权失败（检查 Key）` };
    }
    return { ok: r.ok, status: r.status, message: `[${id}] HTTP ${r.status}` };
  } catch (err) {
    return { ok: false, message: `[${id}] ${err.message}` };
  }
}

module.exports = {
  CATALOG,
  IDS,
  FIELDS,
  DEFAULTS,
  BackendError,
  normalize,
  conf,
  view,
  generate,
  test
};
