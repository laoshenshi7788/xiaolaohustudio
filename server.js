'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execSync } = require('child_process');
const express = require('express');
const AdmZip = require('adm-zip');
const backends = require('./backends');
const { ProxyAgent, EnvHttpProxyAgent, setGlobalDispatcher, fetch: undiciFetch } = require('undici');

/* ------------------------------------------------------------------ */
/* 网络代理                                                            */
/* ------------------------------------------------------------------ */
/*
 * Node 22 的内置 fetch 不读 HTTP_PROXY 环境变量，国内直连 NovelAI 会超时。
 * 这里启动时探测一个真正能通 image.novelai.net 的代理，并覆盖环境里可能坏掉的那个。
 * 用 EnvHttpProxyAgent 是为了尊重 NO_PROXY —— 本机 127.0.0.1 的请求必须直连。
 */
/**
 * 注意：Node 内置 fetch 与 npm undici 是两套 dispatcher，
 * setGlobalDispatcher 不会影响前者。所以所有出站请求统一改用 undiciFetch。
 */
const rawFetch = undiciFetch;
let proxyReady = null;
let proxyState = { url: '', source: '', ok: false, checkedAt: '', detail: '' };

async function detectProxy() {
  const candidates = [];
  const push = (url, source) => {
    const u = String(url || '').trim();
    if (u && !candidates.some((c) => c.url === u)) candidates.push({ url: u, source });
  };
  push(cfg.proxy, '手动配置');
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) push(process.env[k], `环境变量 ${k}`);
  for (const p of [10808, 7890, 7897, 10809, 1080, 8080, 52022]) push(`http://127.0.0.1:${p}`, `常见端口 ${p}`);

  // 手动配置优先单独测；其余并发测，取第一个通的
  const probe = async (c) => {
    let agent;
    try {
      agent = new ProxyAgent(c.url);
      const r = await undiciFetch('https://image.novelai.net/', {
        dispatcher: agent,
        signal: AbortSignal.timeout(4000)
      });
      return r.ok || r.status === 401 || r.status === 403;
    } catch {
      return false;
    } finally {
      if (agent && agent.close) agent.close();
    }
  };

  for (const c of candidates.filter((x) => x.source === '手动配置')) {
    if (await probe(c)) return c;
  }
  const rest = candidates.filter((x) => x.source !== '手动配置');
  const results = await Promise.all(rest.map(async (c) => ({ c, ok: await probe(c) })));
  return (results.find((x) => x.ok) || {}).c || null;
}

async function ensureProxy() {
  if (!proxyReady) {
    proxyReady = (async () => {
      const found = await detectProxy();
      if (found) {
        proxyState = {
          url: found.url, source: found.source, ok: true,
          checkedAt: new Date().toISOString(), detail: '可访问 image.novelai.net'
        };
        // 覆盖环境里那个坏掉的代理，再让 EnvHttpProxyAgent 读取新值
        for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) process.env[k] = found.url;
        setGlobalDispatcher(new EnvHttpProxyAgent());
        console.log(`  ✓ 网络代理：${found.url}（${found.source}）`);
      } else {
        proxyState = {
          url: '', source: '', ok: false,
          checkedAt: new Date().toISOString(), detail: '没找到可用代理，直连 NovelAI 会超时'
        };
        setGlobalDispatcher(new EnvHttpProxyAgent());
        console.log('  [!] 没找到可用代理；国内需要本地代理才能连 NovelAI');
      }
      return proxyState;
    })();
  }
  return proxyReady;
}

/**
 * 出站请求统一走这里：先确保代理就绪，再按目标选 dispatcher。
 * undiciFetch 的 dispatcher 是每次请求独立传入的，EnvHttpProxyAgent 会读 NO_PROXY 让本机直连。
 * 这里手动判断：凡是 127.0.0.1 / localhost 都显式用 no-proxy，避免代理软件把本机请求也劫走。
 */
let noProxyAgent = null;
async function netFetch(url, opts = {}) {
  await ensureProxy();
  const u = String(url && url.url ? url.url : url);
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(u);
  if (local && !noProxyAgent) noProxyAgent = new (require('undici').Agent)();
  return rawFetch(url, local ? { ...opts, dispatcher: noProxyAgent } : opts);
}
globalThis.fetch = netFetch;


/* ------------------------------------------------------------------ */
/* 日志                                                                */
/* ------------------------------------------------------------------ */

/**
 * 打包成 GUI 程序后没有控制台，stdout 是不可用的，
 * 所以所有输出同时写一份到 data/nai-studio.log，出问题时有据可查。
 */
let LOG_FILE = null;

function emit(line) {
  if (LOG_FILE) {
    try {
      fs.appendFileSync(LOG_FILE, line + '\n');
    } catch {
      /* 日志写不了也不能影响主流程 */
    }
  }
  try {
    process.stdout.write(line + '\n');
  } catch {
    /* GUI 模式下没有 stdout */
  }
}

for (const level of ['log', 'warn', 'error']) {
  console[level] = (...args) => {
    const body = args
      .map((a) => (typeof a === 'string' ? a : require('util').inspect(a, { depth: 2 })))
      .join(' ');
    emit(`${new Date().toISOString().slice(11, 19)}  ${body}`);
  };
}

/** 进程级异常也记下来，不然 GUI 模式下崩了完全无感 */
process.on('uncaughtException', (e) => {
  console.error('[未捕获异常]', e && e.stack ? e.stack : String(e));
});
process.on('unhandledRejection', (e) => {
  console.error('[未处理的 Promise]', e && e.stack ? e.stack : String(e));
});

const {
  STYLE_PRESETS,
  PROMPT_TEMPLATES,
  NEGATIVE_PRESETS,
  MODELS,
  SIZE_PRESETS
} = require('./presets');

const { CATALOG, STYLE_GROUPS } = require('./artists');

const {
  searchArtists,
  findArtist,
  rankArtists,
  pickCandidates,
  buildCandidatePrompt,
  ideaToSubject,
  compose,
  chat,
  normalizeBaseUrl,
  friendlyFetchError,
  DEFAULT_NEGATIVE
} = require('./compose');

const M = require('./methodology');

const { RECIPES, RECIPE_CATEGORIES } = require('./recipes');

/** 是否运行在打包后的单文件 exe 里 */
const SEA = (() => {
  try {
    const sea = require('node:sea');
    return typeof sea.isSea === 'function' ? sea.isSea() : false;
  } catch {
    return false;
  }
})();

/**
 * 根目录：
 *  - 源码运行：server.js 所在目录
 *  - exe 运行：exe 所在目录（data/ 就生成在 exe 旁边，方便找图）
 */
const ROOT = process.env.NAI_BASE || (SEA ? path.dirname(process.execPath) : __dirname);
const PUBLIC_DIR = path.join(ROOT, 'public');

/**
 * 数据目录：优先 exe 旁边；万一放在 Program Files 这种只读目录，
 * 自动降级到 %LOCALAPPDATA%\nai-studio，别直接崩。
 */
function pickDataDir() {
  const primary = path.join(ROOT, 'data');
  const fallback = path.join(
    process.env.LOCALAPPDATA || process.env.HOME || ROOT,
    'nai-studio',
    'data'
  );
  for (const dir of [primary, fallback]) {
    try {
      fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
      const probe = path.join(dir, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dir;
    } catch {
      /* 换下一个 */
    }
  }
  throw new Error('找不到可写的数据目录，请把程序放到桌面或文档目录下再运行');
}

const DATA_DIR = pickDataDir();
const IMG_DIR = path.join(DATA_DIR, 'images');
const CFG_PATH = path.join(DATA_DIR, 'config.json');
const JOBS_PATH = path.join(DATA_DIR, 'jobs.json');

// 日志开始落盘；超过 1MB 就轮转一份，避免无限增长
LOG_FILE = path.join(DATA_DIR, 'nai-studio.log');
try {
  if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) {
    fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
  }
} catch {
  /* 轮转失败无所谓 */
}

// 出图端点 /ai/generate-image 已迁到 backends.js 的 novelai 分支
const ACCOUNT_URL = 'https://image.novelai.net/user/subscription';
const DANBOORU_URL = 'https://danbooru.donmai.us/tags.json';

/** 监听地址：默认只给本机用；设 HOST=0.0.0.0 才对外开放 */
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_BIND = HOST !== '127.0.0.1' && HOST !== 'localhost';

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

const DEFAULT_CFG = {
  /** 出图后端：novelai(默认) / sd-webui / comfyui / openai-image */
  backend: 'novelai',
  /** 各后端独立配置（baseUrl / apiKey / model / sampler ...），见 backends.js */
  backends: {},
  apiKey: '',
  model: 'nai-diffusion-5-full',
  /** 出图间隔：相邻两次请求的发起时刻至少隔这么多秒。50 => 约 50 秒一张 */
  intervalSeconds: 50,
  /** 单张超时（毫秒） */
  timeoutMs: 120000,
  /** 出站代理；留空则启动时自动探测可用代理 */
  proxy: '',
  /** 给外部程序 / 模型调用 API 用的令牌，首次启动自动生成 */
  apiToken: '',
  /** 编排模型的连接配置（OpenAI 兼容接口） */
  llm: {
    enabled: false,
    /** 接口预设标识，仅用于前端填表；真正生效的是 baseUrl + apiKey + model */
    preset: 'ollama',
    baseUrl: 'http://localhost:1235/v1',
    apiKey: '',
    /** 留空则用接口 /v1/models 返回的第一个模型 —— 接口优先，不绑定专属模型 */
    model: '',
    temperature: 0.8,
    extraBody: null
  }
};

/** 常见 OpenAI 兼容接口预设。model 留空表示必须拉取，不硬编码专属模型 */
const LLM_PRESETS = [
  { id: 'bios', label: 'BiOS · 聚合接口', baseUrl: 'https://api.runbios.ai/v1', keyHint: 'bios-…（必填）', docs: 'https://platform.runbios.ai/docs/api-serverless' },
  { id: 'ollama', label: 'Ollama · 本地', baseUrl: 'http://127.0.0.1:11434/v1', keyHint: '本地可空' },
  { id: 'vllm', label: 'vLLM · 本地', baseUrl: 'http://127.0.0.1:8000/v1', keyHint: '本地可空' },
  { id: 'lmstudio', label: 'LM Studio · 本地', baseUrl: 'http://127.0.0.1:1234/v1', keyHint: '本地可空' },
  { id: 'dashscope', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyHint: 'sk-…（必填）' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', keyHint: 'sk-…（必填）' },
  { id: 'custom', label: '自定义接口', baseUrl: '', keyHint: '按接口要求填' }
];

function loadCfg() {
  try {
    const raw = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
    return {
      ...DEFAULT_CFG,
      ...raw,
      backends: raw.backends && typeof raw.backends === 'object' && !Array.isArray(raw.backends)
        ? raw.backends : {},
      llm: { ...DEFAULT_CFG.llm, ...(raw.llm || {}) }
    };
  } catch {
    return { ...DEFAULT_CFG, backends: {}, llm: { ...DEFAULT_CFG.llm } };
  }
}
let cfg = loadCfg();
/** 当前生效的出图后端；未知值一律回落到 novelai，保证老配置零改动可用 */
function activeBackend() {
  return backends.normalize(cfg.backend);
}
function saveCfg() {
  fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

// 首次启动自动生成 API 令牌，省得用户自己想
if (!cfg.apiToken) {
  cfg.apiToken = crypto.randomBytes(24).toString('hex');
  saveCfg();
}

/* ------------------------------------------------------------------ */
/* 画师库：内置清单 + 用户自定义扩展                                    */
/* ------------------------------------------------------------------ */

const CUSTOM_ARTISTS_PATH = path.join(DATA_DIR, 'artists.custom.json');

function loadCustomArtists() {
  try {
    const arr = JSON.parse(fs.readFileSync(CUSTOM_ARTISTS_PATH, 'utf8'));
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((a) => a && typeof a.tag === 'string' && a.tag.trim())
      .map((a) => ({
        tag: a.tag.trim(),
        cn: a.cn || a.tag,
        style: a.style || '自定义',
        desc: a.desc || '用户自定义画师',
        kw: Array.isArray(a.kw) ? a.kw : [],
        weight: typeof a.weight === 'number' ? a.weight : 1.0,
        hot: typeof a.hot === 'number' ? a.hot : 50
      }));
  } catch {
    return [];
  }
}

const CUSTOM_ARTISTS = loadCustomArtists();
// 同 tag 时自定义覆盖内置
const CATALOG_MAP = new Map();
for (const a of CATALOG) CATALOG_MAP.set(a.tag.toLowerCase(), a);
for (const a of CUSTOM_ARTISTS) CATALOG_MAP.set(a.tag.toLowerCase(), a);
const ARTISTS = [...CATALOG_MAP.values()];
const STYLES = [...new Set([...STYLE_GROUPS, ...ARTISTS.map((a) => a.style)])];

/* ------------------------------------------------------------------ */
/* 画师外链 & 联网校验                                                  */
/* ------------------------------------------------------------------ */

function withLinks(a) {
  const bare = a.tag.replace(/\s*\(.*?\)\s*/g, '').trim();
  return {
    ...a,
    naiTag: `artist:${a.tag}`,
    links: {
      danbooru: `https://danbooru.donmai.us/posts?tags=${encodeURIComponent(a.tag)}`,
      safebooru: `https://safebooru.donmai.us/posts?tags=${encodeURIComponent(a.tag)}`,
      pixiv: `https://www.pixiv.net/tags/${encodeURIComponent(bare)}/artworks`
    }
  };
}

/* ------------------------------------------------------------------ */
/* 配方：成品画师串                                                    */
/* ------------------------------------------------------------------ */

function recipeBrief(r) {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    model: r.model,
    note: r.note,
    artistCount: r.artists.length,
    artists: r.artists.map((a) => a.tag)
  };
}

/**
 * 配方是「风格串」，主体要自己接在后面。
 * 返回的顺序就是最终顺序：配方原串 + 主体，不再插入别的东西。
 */
function buildFromRecipe(rec, subject) {
  const s = String(subject || '').trim();
  // 原始串常以逗号收尾，拼主体前先削掉，避免出现 "no text,, 1girl"
  const base = String(rec.prompt || '').replace(/[,\s]+$/, '');
  return {
    prompt: s ? `${base}, ${s}` : base,
    negative: rec.negative || DEFAULT_NEGATIVE
  };
}

const findRecipe = (id) =>
  RECIPES.find((r) => r.id === String(id || '').trim()) ||
  RECIPES.find((r) => r.name === String(id || '').trim()) ||
  null;

// Danbooru 校验结果缓存，避免每点一次就发一次请求
const verifyCache = new Map();
async function verifyTag(tag) {
  const key = tag.toLowerCase();
  const hit = verifyCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.data;

  const url = `${DANBOORU_URL}?search%5Bname_matches%5D=${encodeURIComponent(tag)}&limit=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'nai-studio/1.0' },
    signal: AbortSignal.timeout(9000)
  });
  if (!res.ok) throw new Error(`Danbooru 返回 ${res.status}`);
  const arr = await res.json();
  const data = {
    tag,
    exists: Array.isArray(arr) && arr.length > 0,
    postCount: Array.isArray(arr) && arr[0] ? arr[0].post_count : 0
  };
  verifyCache.set(key, { at: Date.now(), data });
  return data;
}

/* ------------------------------------------------------------------ */
/* OpenAPI 描述（给模型做 function calling 用）                          */
/* ------------------------------------------------------------------ */

function buildOpenApi() {
  const port = Number(process.env.PORT) || 7788;
  const json = (schema) => ({ 'application/json': { schema } });
  const okOf = (dataProps) => ({
    type: 'object',
    properties: { ok: { type: 'boolean' }, ...dataProps }
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'nai studio API',
      version: '1.0.0',
      description:
        'NovelAI 本地出图服务。把一句话交给 /api/v1/auto，服务端会自己挑画师串和关键词再排队出图。'
    },
    servers: [{ url: `http://127.0.0.1:${port}`, description: '本机' }],
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Plan: {
          type: 'object',
          properties: {
            artists: { type: 'array', items: { type: 'string' } },
            style: { type: 'string' },
            subject: { type: 'string' },
            negative: { type: 'string' },
            note: { type: 'string' }
          }
        }
      }
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/api/v1/auto': {
        post: {
          operationId: 'autoGenerate',
          summary: '一句话出图：LLM 自动搭配画师串与关键词并入队',
          requestBody: {
            required: true,
            content: json({
              type: 'object',
              required: ['idea'],
              properties: {
                idea: { type: 'string', description: '中文创意描述' },
                styleHint: { type: 'string', description: '可选，偏好风格' },
                count: { type: 'integer', minimum: 1, maximum: 20, default: 1 },
                size: { type: 'string', description: '如 832x1216' },
                steps: { type: 'integer' },
                guidance: { type: 'number' },
                seed: { type: 'integer' },
                useLLM: { type: 'boolean', default: true }
              }
            })
          },
          responses: {
            200: {
              description: '已入队',
              content: json(
                okOf({
                  jobId: { type: 'string' },
                  source: { type: 'string', enum: ['llm', 'fallback'] },
                  plan: { $ref: '#/components/schemas/Plan' },
                  prompt: { type: 'string' }
                })
              )
            }
          }
        }
      },
      '/api/v1/compose': {
        post: {
          operationId: 'composePrompt',
          summary: '只要编排结果，不生成图',
          requestBody: {
            required: true,
            content: json({
              type: 'object',
              required: ['idea'],
              properties: {
                idea: { type: 'string' },
                styleHint: { type: 'string' },
                useLLM: { type: 'boolean', default: true }
              }
            })
          },
          responses: { 200: { description: '编排结果' } }
        }
      },
      '/api/v1/generate': {
        post: {
          operationId: 'generate',
          summary: '直接用给定的提示词出图',
          requestBody: {
            required: true,
            content: json({
              type: 'object',
              required: ['prompt'],
              properties: {
                prompt: { type: 'string', description: '主体 tag' },
                artists: { type: 'string', description: '画师串，如 artist:wlop, artist:ciloranko' },
                style: { type: 'string' },
                negative: { type: 'string' },
                model: { type: 'string', description: '模型 id，如 nai-diffusion-5-full' },
                size: { type: 'string' },
                count: { type: 'integer' },
                steps: { type: 'integer' },
                guidance: { type: 'number' },
                sampler: { type: 'string' },
                noiseSchedule: { type: 'string' },
                ucPreset: { type: 'integer', description: '0=Heavy, 1=Light, 2=Human-like, 3=Null' },
                qualityToggle: { type: 'boolean' },
                seed: { type: 'integer' },
                img2imgImage: { type: 'string', description: '底图，data URL 或裸 base64；给了就自动走 img2img' },
                img2imgStrength: { type: 'number', description: '图生图强度 0–1' },
                img2imgNoise: { type: 'number', description: '图生图噪声 0–1' },
                img2imgColorCorrect: { type: 'boolean' },
                img2imgAddOriginal: { type: 'boolean' },
                references: {
                  type: 'array',
                  description: '参考图列表（氛围转移 / 精确参考）',
                  items: {
                    type: 'object',
                    properties: {
                      image: { type: 'string', description: 'data URL 或裸 base64' },
                      strength: { type: 'number' },
                      infoExtracted: { type: 'number', description: '信息提取量 0–1' },
                      caption: { type: 'string', enum: ['character', 'style', 'character&style', 'outfit'] },
                      secondaryStrength: { type: 'number' }
                    }
                  }
                },
                referenceMode: { type: 'string', enum: ['vibe', 'precise'] },
                normalizeReferences: { type: 'boolean' },
                characters: {
                  type: 'array',
                  description: '角色独立提示词；x/y 为 0–1 坐标，留空则自动',
                  items: {
                    type: 'object',
                    properties: {
                      prompt: { type: 'string' },
                      enabled: { type: 'boolean' },
                      x: { type: 'number' },
                      y: { type: 'number' }
                    }
                  }
                },
                charactersNegative: { type: 'array', items: { type: 'object' } },
                transparent: { type: 'boolean' },
                skipCfgEarlySkip: { type: 'boolean' },
                cfgRescale: { type: 'number' },
                variationSeed: { type: 'integer' }
              }
            })
          },
          responses: { 200: { description: '已入队' } }
        }
      },
      '/api/v1/jobs/{id}': {
        get: {
          operationId: 'getJob',
          summary: '查询任务状态与图片地址',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
          ],
          responses: { 200: { description: '任务详情' } }
        }
      },
      '/api/artists': {
        get: {
          operationId: 'searchArtists',
          summary: '搜索画师库（公开，无需令牌）',
          security: [],
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'style', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 60 } }
          ],
          responses: { 200: { description: '画师列表' } }
        }
      },
      '/api/v1/llm-guide': {
        get: {
          operationId: 'llmGuide',
          summary: '获取给 LLM 用的 system prompt 与画师清单',
          responses: { 200: { description: '编排说明' } }
        }
      }
    }
  };
}

/* ------------------------------------------------------------------ */
/* 任务持久化                                                          */
/* ------------------------------------------------------------------ */

let jobs = [];
try {
  jobs = JSON.parse(fs.readFileSync(JOBS_PATH, 'utf8'));
  if (!Array.isArray(jobs)) jobs = [];
} catch {
  jobs = [];
}

// 上次进程被杀掉时，正在跑的任务会永远停在 running，开服时收拾干净
for (const j of jobs) {
  if (j.status === 'running') {
    j.status = 'error';
    j.error = '服务重启，任务已中断（已生成的图仍然保留）';
  }
}

let saveTimer = null;
function saveJobs() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // 只保留最近 200 个任务，避免文件无限膨胀
      const trimmed = jobs.slice(-200);
      jobs = trimmed;
      // 图片 base64 不落盘，否则 jobs.json 会膨胀到几十 MB
      fs.writeFileSync(
        JOBS_PATH,
        JSON.stringify(
          trimmed.map((j) => ({
            ...j,
            params: {
              ...j.params,
              img2imgImage: j.params.img2imgImage ? '[uploaded]' : '',
              references: (j.params.references || []).map((r) => ({ ...r, image: '[uploaded]' }))
            }
          }))
        ),
        'utf8'
      );
    } catch (e) {
      console.error('[jobs] 保存失败', e.message);
    }
  }, 400);
}

/* ------------------------------------------------------------------ */
/* 队列：全局单并发 + 起点间隔节流                                      */
/* ------------------------------------------------------------------ */

let lastRequestAt = 0;
let workerRunning = false;
let stats = { startedAt: Date.now(), generated: 0, failed: 0, recent: [] }; // recent 用于计算实测速率

/* ------------------------------------------------------------------ */
/* 成败账本：给「统计」页看，只存内存，进程重启归零                      */
/* ------------------------------------------------------------------ */

const FAILS_MAX = 50;
let genStats = { total: 0, success: 0, fail: 0, lastFailAt: null, fails: [] };

function recordSuccess() {
  genStats.total++;
  genStats.success++;
}

/** @param {any} job 出问题的任务 @param {string} error 错误原因 @param {string} source 来源标记 */
function recordFail(job, error, source) {
  genStats.total++;
  genStats.fail++;
  genStats.lastFailAt = Date.now();
  genStats.fails.unshift({
    id: (job && job.id) || '',
    error: String(error || '未知错误').slice(0, 400),
    at: genStats.lastFailAt,
    source: source || 'worker'
  });
  // 只留最近 50 条，避免内存慢慢涨
  if (genStats.fails.length > FAILS_MAX) genStats.fails.length = FAILS_MAX;
}

function minIntervalMs() {
  const sec = Math.max(2, Math.min(600, Number(cfg.intervalSeconds) || DEFAULT_CFG.intervalSeconds));
  return Math.round(sec * 1000);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function recordPace() {
  const now = Date.now();
  stats.recent.push(now);
  stats.recent = stats.recent.filter((t) => now - t < 120000);
}

function measuredRate() {
  const now = Date.now();
  const recent = stats.recent.filter((t) => now - t < 60000);
  if (recent.length < 2) return 0;
  const span = (now - recent[0]) / 1000;
  if (span < 1) return recent.length;
  return +((recent.length / span) * 60).toFixed(1);
}

/** 最近若干次请求的真实平均间隔（秒） */
function avgIntervalSec() {
  const r = stats.recent;
  if (r.length < 2) return 0;
  const span = (r[r.length - 1] - r[0]) / (r.length - 1) / 1000;
  return +span.toFixed(1);
}

function shortId() {
  return crypto.randomBytes(5).toString('hex');
}

/* ------------------------------------------------------------------ */
/* NovelAI 请求体                                                      */
/* ------------------------------------------------------------------ */

/** 去掉 data:image/...;base64, 前缀，只留裸 base64 */
function b64Only(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s) return '';
  const m = s.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,([\s\S]*)$/);
  return (m ? m[1] : s).replace(/\s/g, '');
}

/** 数值收敛，默认兜底；V5 的 strength 允许到 5，官网也允许负值 */
function numOr(v, fallback, min, max) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

/** 角色提示词 → NovelAI char_captions 项；没有坐标就不带 centers */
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

  // ---------- 图生图 ----------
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

  // ---------- 参考图：氛围转移 / 精确参考 ----------
  const refs = (Array.isArray(p.references) ? p.references : [])
    .map((r) => ({ ...(r || {}), image: b64Only(r && r.image) }))
    .filter((r) => !!r.image)
    .slice(0, 16);

  if (refs.length && p.referenceMode !== 'precise') {
    // Vibe Transfer
    parameters.reference_image_multiple = refs.map((r) => r.image);
    parameters.reference_information_extracted_multiple = refs.map((r) => numOr(r.infoExtracted, 0.6, 0, 1));
    parameters.reference_strength_multiple = refs.map((r) => numOr(r.strength, 0.5, -1, 5));
    parameters.normalize_reference_strength_multiple = !!p.normalizeReferences;
  } else if (refs.length && p.referenceMode === 'precise') {
    // Precise Reference
    parameters.director_reference_images = refs.map((r) => r.image);
    parameters.director_reference_descriptions = refs.map((r) => ({
      caption: {
        base_caption: String(r.caption || 'character&style'),
        char_captions: []
      },
      legacy_uc: false
    }));
    parameters.director_reference_information_extracted = refs.map((r) => numOr(r.infoExtracted, 1, 0, 1));
    parameters.director_reference_strength_values = refs.map((r) => numOr(r.strength, 1, -5, 5));
    parameters.director_reference_secondary_strength_values = refs.map((r) => numOr(r.secondaryStrength, 0, -5, 5));
  }

  // ---------- 其它开关 ----------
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

  // V4 / V5 必须带 v4_prompt + v4_negative_prompt，缺一个服务端直接 500
  if (!isV3) {
    const posChars = (Array.isArray(p.characters) ? p.characters : [])
      .filter((c) => c && c.enabled !== false);
    const negChars = (Array.isArray(p.charactersNegative) ? p.charactersNegative : [])
      .filter((c) => c && c.enabled !== false);
    const posCaps = charCaptions(posChars);
    const negCaps = charCaptions(negChars);
    const hasCoords = [...posChars, ...negChars].some(
      (c) => Number.isFinite(Number(c.x)) && Number.isFinite(Number(c.y))
    );

    parameters.use_coords = hasCoords;
    parameters.v4_prompt = {
      caption: { base_caption: input, char_captions: posCaps },
      use_coords: hasCoords,
      use_order: true
    };
    parameters.v4_negative_prompt = {
      caption: { base_caption: negative, char_captions: negCaps },
      legacy_uc: false
    };
  }

  return { input, model: p.model, action: useImg2Img ? 'img2img' : 'generate', parameters };
}

function extractImage(buffer) {
  // 正常返回是 zip，里面是 image_0.png
  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries().filter((e) => !e.isDirectory);
    if (entries.length) return entries[0].getData();
  } catch {
    /* 不是 zip，可能直接返回了 png */
  }
  return buffer;
}

/* ------------------------------------------------------------------ */
/* 前置检查：网络 + Key                                                 */
/* ------------------------------------------------------------------ */

function fatal(msg) {
  const e = new Error(msg);
  e.fatal = true;
  return e;
}

/**
 * 开跑前先探一次 /user/subscription。
 * 好处：网络不通或 key 无效时 10 秒内就能给出人话，而不是让队列静默挂几分钟。
 */
async function preflight() {
  // 本地 / 第三方出图后端不需要探 NovelAI 额度
  if (activeBackend() !== 'novelai') return;
  if (!cfg.apiKey.trim()) throw fatal('未配置 API Key，点右上角"设置"填入');

  let res;
  try {
    res = await fetch(ACCOUNT_URL, {
      headers: { Authorization: `Bearer ${cfg.apiKey.trim()}`, 'User-Agent': 'nai-studio/1.0' },
      signal: AbortSignal.timeout(12000)
    });
  } catch (err) {
    const why = err.name === 'TimeoutError' ? '请求超时' : err.message;
    throw fatal(
      `连不上 NovelAI（${why}）。如果你在国内网络，需要先开代理，并确保代理对本机程序全局生效，再重启本服务。`
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw fatal('API Key 无效或已过期。请到 novelai.net → Settings → Account → Get Persistent API Token 重新获取。');
  }
  // 其余状态（200、429 等）都说明链路是通的
}

/* ------------------------------------------------------------------ */
/* 单张生成（含 429 退避重试）                                          */
/* ------------------------------------------------------------------ */

async function generateOne(job, index) {
  const p = job.params;
  const baseSeed =
    p.seed != null && p.seed >= 0 ? Math.trunc(p.seed) : Math.floor(Math.random() * 4294967295);
  // 一次多张时按 index 递增，且不能越过 NovelAI 的 seed 上限
  const seed = (baseSeed + index) % 4294967296;
  const backend = activeBackend();

  let attempt = 0;
  const maxAttempts = 6;

  while (attempt < maxAttempts) {
    if (job.canceled) return null;
    attempt++;

    // 节流：保证相邻两次请求的"发起时刻"至少间隔 minIntervalMs
    const gap = Date.now() - lastRequestAt;
    const wait = minIntervalMs() - gap;
    if (wait > 0) await sleep(wait);
    if (job.canceled) return null;

    lastRequestAt = Date.now();
    recordPace();

    const payload = buildPayload(p, seed);

    // 出图请求统一分发给 backends.generate；抛出的错误统一带 [后端名] 前缀
    let rawImage;
    try {
      rawImage = await backends.generate({ cfg, payload, seed, fetchImpl: netFetch });
    } catch (err) {
      if (err.fatal) throw err;

      const netish = !!err.netish;
      // 沿用原有退避语义：网络类两次后放弃，429 等 15 秒，其余递增退避
      if (attempt >= maxAttempts || (netish && attempt >= 2)) {
        if (netish) {
          const e = new Error(err.message);
          e.fatal = true;
          throw e;
        }
        throw err;
      }
      await sleep(err.status === 429 ? 15000 : netish ? 1500 * attempt : 2500 * attempt);
      continue;
    }

    // NovelAI 返回 zip（解包），其余后端返回裸 PNG / JPEG
    const png = extractImage(rawImage);

    const file = `${Date.now()}-${shortId()}.png`;
    fs.writeFileSync(path.join(IMG_DIR, file), png);

    // 顺手存一份生成参数，方便以后复现
    fs.writeFileSync(
      path.join(IMG_DIR, file.replace(/\.png$/, '.json')),
      JSON.stringify(
        {
          ...payload,
          parameters: {
            ...payload.parameters,
            image: payload.parameters.image ? '[uploaded]' : undefined,
            reference_image_multiple: payload.parameters.reference_image_multiple
              ? payload.parameters.reference_image_multiple.map(() => '[uploaded]')
              : undefined,
            director_reference_images: payload.parameters.director_reference_images
              ? payload.parameters.director_reference_images.map(() => '[uploaded]')
              : undefined
          },
          requestedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf8'
    );

    stats.generated++;
    recordSuccess();
    return { file: `/images/${file}`, name: file, seed, backend };
  }

  throw new Error(`[${backend}] 生成失败：重试次数用尽`);
}

/* ------------------------------------------------------------------ */
/* Worker                                                              */
/* ------------------------------------------------------------------ */

async function runWorker() {
  if (workerRunning) return;
  workerRunning = true;

  try {
    for (;;) {
      const job = jobs.find((j) => j.status === 'queued');
      if (!job) break;

      if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
        job.status = 'error';
        job.error = '未配置 API Key';
        recordFail(job, job.error, 'config');
        saveJobs();
        continue;
      }

      job.status = 'running';
      job.startedAt = Date.now();
      saveJobs();

      try {
        await preflight();

        for (let i = 0; i < job.count; i++) {
          if (job.canceled) break;
          job.current = i + 1;
          saveJobs();

          const item = await generateOne(job, i);
          if (item) {
            job.items.push({ ...item, at: Date.now() });
            saveJobs();
          }
        }
        job.status = job.canceled ? 'canceled' : 'done';
      } catch (err) {
        stats.failed++;
        job.status = 'error';
        job.error = err.message;
        recordFail(job, err.message, 'generate');
        if (err.fatal) {
          // 致命错误：把后面排队的一起停掉，别继续撞墙
          for (const q of jobs) {
            if (q.status === 'queued') {
              q.status = 'error';
              q.error = '前序任务致命错误，已中止';
            }
          }
        }
      } finally {
        job.finishedAt = Date.now();
        saveJobs();
      }
    }
  } finally {
    workerRunning = false;
  }
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.use(express.json({ limit: '24mb' })); // 参考图 / 图生图走 base64，4mb 太小
app.use('/images', express.static(IMG_DIR, { maxAge: '7d' }));

/* ------------------------------------------------------------------ */
/* 前端资源：源码运行读 public/，打包后从 exe 内嵌资源读               */
/* ------------------------------------------------------------------ */

const MIME = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8', png: 'image/png', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', ico: 'image/x-icon' };

/**
 * 首页被请求的时间戳，写进文件而不是留在内存里。
 *
 * 原因：端口被占用时，是「新进程」负责开窗，而页面由「旧进程」提供。
 * 新进程的内存变量永远是 0，根本判断不出窗口有没有真的加载成功，
 * 于是开了白屏窗口也当成功，直接退出。落盘后两个进程都能读到。
 */
const UI_HIT_FILE = path.join(DATA_DIR, 'ui-hit');
function readUiHit() {
  try {
    return fs.statSync(UI_HIT_FILE).mtimeMs;
  } catch {
    return 0;
  }
}
function touchUiHit() {
  try {
    fs.writeFileSync(UI_HIT_FILE, String(Date.now()));
  } catch {
    /* 写不了也不能影响页面 */
  }
}

function readFrontend(name) {
  if (SEA) {
    try {
      return Buffer.from(require('node:sea').getAsset(name));
    } catch (e) {
      console.error('[asset] 读取内嵌资源失败:', name, e.message);
      return null;
    }
  }
  try {
    return fs.readFileSync(path.join(PUBLIC_DIR, name));
  } catch {
    return null;
  }
}

function serveFrontend(name, res) {
  const buf = readFrontend(name);
  if (!buf) return res.status(404).send('Not Found');
  const ext = name.split('.').pop();
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  // 本地工具，不缓存，避免改完看不到效果
  res.setHeader('Cache-Control', 'no-store');
  res.end(buf);
}

app.get(['/', '/index.html'], (req, res) => {
  touchUiHit(); // 落盘标记：用来判断窗口是否真的打开了
  serveFrontend('index.html', res);
});
app.get('/style.css', (req, res) => serveFrontend('style.css', res));
app.get('/app.js', (req, res) => serveFrontend('app.js', res));
app.get('/artists', (req, res) => serveFrontend('artists.html', res));
app.get('/docs', (req, res) => serveFrontend('docs.html', res));
app.get('/method', (req, res) => serveFrontend('method.html', res));
app.get('/recipes', (req, res) => serveFrontend('recipes.html', res));
app.get('/vocab', (req, res) => serveFrontend('vocab.html', res));
app.get('/logo-64.png', (req, res) => serveFrontend('logo-64.png', res));
// PWA
app.get('/manifest.webmanifest', (req, res) => serveFrontend('manifest.webmanifest', res));
app.get('/sw.js', (req, res) => serveFrontend('sw.js', res));
app.get('/icon-192.png', (req, res) => serveFrontend('icon-192.png', res));
app.get('/icon-512.png', (req, res) => serveFrontend('icon-512.png', res));
app.get('/inspect', (req, res) => serveFrontend('inspect.html', res));
app.get('/stats', (req, res) => serveFrontend('stats.html', res));
app.get('/agent', (req, res) => serveFrontend('agent.html', res));
app.get('/workflow', (req, res) => serveFrontend('workflow.html', res));
app.get('/about', (req, res) => serveFrontend('about.html', res));
app.get('/gallery', (req, res) => serveFrontend('gallery.html', res));
app.get('/inspire', (req, res) => serveFrontend('inspire.html', res));
app.get('/backends', (req, res) => serveFrontend('backends.html', res));

const ok = (res, data) => res.json({ ok: true, ...data });
const bad = (res, code, message) => res.status(code).json({ ok: false, message });

// 对话式助手：LLM 代理 + 工具调用（工具执行在前端）
require('./agent')(app, { cfg, ok, bad, undiciFetch, DATA_DIR, RECIPES });
// 提示词工作流：固定 5 步提示链，每步窄任务 + JSON 契约
require('./workflow')(app, { cfg, ok, bad, undiciFetch, DATA_DIR, RECIPES });
// 定时任务：到点自动跑工作流并出图
require('./scheduler')(app, { cfg, ok, bad, undiciFetch, DATA_DIR, RECIPES });

/** 给前端的配置视图（密钥只给掩码，令牌给出全量以便复制） */
function configView() {
  return {
    backend: activeBackend(),
    hasKey: !!cfg.apiKey.trim(),
    keyHint: cfg.apiKey.trim() ? `${cfg.apiKey.trim().slice(0, 5)}••••${cfg.apiKey.trim().slice(-4)}` : '',
    model: cfg.model,
    intervalSeconds: cfg.intervalSeconds,
    apiToken: cfg.apiToken,
    proxy: cfg.proxy || '',
    proxyState: { ...proxyState },
    publicBind: PUBLIC_BIND,
    llm: {
      enabled: !!cfg.llm.enabled,
      preset: cfg.llm.preset || 'custom',
      baseUrl: cfg.llm.baseUrl,
      model: cfg.llm.model,
      temperature: cfg.llm.temperature,
      hasKey: !!cfg.llm.apiKey,
      keyHint: (LLM_PRESETS.find((p) => p.id === cfg.llm.preset) || {}).keyHint || '按接口要求填',
      taggerModel: cfg.llm.taggerModel || '',
      strictCandidates: cfg.llm.strictCandidates === undefined ? true : !!cfg.llm.strictCandidates,
      fastDetails: cfg.llm.fastDetails === undefined ? !!cfg.llm.taggerModel : !!cfg.llm.fastDetails,
      promptTier: cfg.llm.promptTier || 'normal',
      retryTries: cfg.llm.retryTries === undefined ? 3 : cfg.llm.retryTries,
      retryDelayMs: cfg.llm.retryDelayMs === undefined ? 1200 : cfg.llm.retryDelayMs,
      retryDeadlineMs: cfg.llm.retryDeadlineMs === undefined ? 180000 : cfg.llm.retryDeadlineMs,
      extraBody: cfg.llm.extraBody ? JSON.stringify(cfg.llm.extraBody) : ''
    }
  };
}

/* ------------------------------------------------------------------ */
/* 多出图后端：读取 / 合并保存 / 连通性探测                            */
/* ------------------------------------------------------------------ */

app.get('/api/backends', (req, res) => ok(res, backends.view(cfg)));

app.put('/api/backends', (req, res) => {
  const b = req.body || {};

  // 从磁盘读一份再合并写回，保证不覆盖 config.json 里的其它字段
  let disk;
  try {
    disk = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  } catch {
    disk = JSON.parse(JSON.stringify(cfg));
  }
  if (!disk.backends || typeof disk.backends !== 'object' || Array.isArray(disk.backends)) {
    disk.backends = {};
  }

  if (typeof b.backend === 'string') {
    const next = b.backend.trim();
    if (!backends.IDS.includes(next)) return bad(res, 400, `未知后端：${next}`);
    disk.backend = next;
    cfg.backend = next;
  }

  if (b.backends && typeof b.backends === 'object' && !Array.isArray(b.backends)) {
    for (const [id, patch] of Object.entries(b.backends)) {
      if (!backends.IDS.includes(id) || !patch || typeof patch !== 'object') continue;
      const next = { ...(disk.backends[id] || {}) };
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
        if (k in backends.FIELDS) next[k] = typeof v === 'string' ? v.trim() : v;
      }
      disk.backends[id] = next;
      // novelai 的 key 与首页设置共用一份，避免两处不一致
      if (id === 'novelai' && typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
        disk.apiKey = patch.apiKey.trim();
        cfg.apiKey = disk.apiKey;
      }
    }
  }

  try {
    fs.writeFileSync(CFG_PATH, JSON.stringify(disk, null, 2), 'utf8');
  } catch (err) {
    return bad(res, 500, `保存配置失败：${err.message}`);
  }
  cfg.backends = disk.backends;
  ok(res, backends.view(cfg));
});

app.post('/api/backends/test', async (req, res) => {
  const id = backends.normalize((req.body && req.body.backend) || cfg.backend);
  const r = await backends.test(cfg, id, netFetch);
  ok(res, { reachable: r.ok, status: r.status, message: r.message });
});

app.get('/api/bootstrap', (req, res) => {
  ok(res, {
    config: configView(),
    presets: {
      styles: STYLE_PRESETS,
      templates: PROMPT_TEMPLATES,
      negatives: NEGATIVE_PRESETS,
      models: MODELS,
      sizes: SIZE_PRESETS,
      styleGroups: STYLES,
      artistCount: ARTISTS.length,
      llmPresets: LLM_PRESETS
    }
  });
});

app.post('/api/config', (req, res) => {
  const { apiKey, model, intervalSeconds, llm, proxy } = req.body || {};
  if (typeof apiKey === 'string') cfg.apiKey = apiKey.trim();
  if (typeof model === 'string' && model) cfg.model = model;
  if (typeof proxy === 'string') {
    const next = proxy.trim();
    if (next !== (cfg.proxy || '')) {
      cfg.proxy = next;
      proxyReady = null; // 下次请求重新探测
    }
  }
  if (intervalSeconds != null) {
    cfg.intervalSeconds = Math.max(2, Math.min(600, Number(intervalSeconds) || DEFAULT_CFG.intervalSeconds));
  }

  if (llm && typeof llm === 'object') {
    if (typeof llm.enabled === 'boolean') cfg.llm.enabled = llm.enabled;
    if (typeof llm.preset === 'string' && LLM_PRESETS.some((p) => p.id === llm.preset)) cfg.llm.preset = llm.preset;
    if (typeof llm.baseUrl === 'string') cfg.llm.baseUrl = llm.baseUrl.trim();
    if (typeof llm.model === 'string') cfg.llm.model = llm.model.trim();
    // 打标模型（可选）：填了就只让它在「抽主体」那步出 tag
    if (typeof llm.taggerModel === 'string') cfg.llm.taggerModel = llm.taggerModel.trim();
    // 严格候选约束：默认开，模型只能从候选里挑词
    if (typeof llm.strictCandidates === 'boolean') cfg.llm.strictCandidates = llm.strictCandidates;
    // 快速模式：镜头/负面跳过模型调用（默认在配了打标模型时开启）
    if (typeof llm.fastDetails === 'boolean') cfg.llm.fastDetails = llm.fastDetails;
    // 模型调用重试：次数 / 退避起点 / 总时限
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
          return bad(res, 400, 'LLM 额外参数不是合法 JSON');
        }
      }
    }
  }

  saveCfg();
  ok(res, { config: configView() });
});

/**
 * 从接口自己拉模型列表，不要求用户猜 slug。
 * 先走 OpenAI 标准的 /v1/models，失败再回退 Ollama 原生 /api/tags。
 * 这是「接口优先」的关键：模型名只是接口列表里的一个选项，不是专属绑定。
 */
async function discoverModels(llm) {
  const base = normalizeBaseUrl(llm.baseUrl);
  const headers = llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {};
  const attempts = [];

  const tryFetch = async (url) => {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      const text = await r.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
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

  throw Object.assign(new Error('没拉到模型列表'), { attempts, baseUrl: base });
}

/** 供设置面板「拉取模型」用。拉不到也返回 200，错误放在字段里让前端展示 */
app.get('/api/llm/models', async (req, res) => {
  try {
    const d = await discoverModels(cfg.llm);
    ok(res, { ...d, current: cfg.llm.model || '' });
  } catch (e) {
    ok(res, {
      models: [], source: '', baseUrl: '', current: cfg.llm.model || '',
      error: e.message, attempts: e.attempts || []
    });
  }
});

/** 分步诊断：地址 → 模型列表 → 真实对话，失败给可操作的提示 */
app.get('/api/llm/test', async (req, res) => {
  const steps = [];
  let models = [];

  let base = '';
  try {
    base = normalizeBaseUrl(cfg.llm.baseUrl);
    steps.push({ name: '接口地址', ok: true, detail: base });
  } catch (e) {
    steps.push({ name: '接口地址', ok: false, detail: e.message });
    return res.json({ ok: true, passed: false, steps, model: '' });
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
    return res.json({ ok: true, passed: false, steps, model: '', models });
  }
  if (models.length && !models.includes(chosen)) {
    steps.push({ name: '模型名', ok: false, warn: true, detail: `「${chosen}」不在接口列表里，仍会尝试；失败请重选` });
  }

  try {
    const reply = await chat(cfg.llm, [{ role: 'user', content: '只回复两个字：可用' }], {
      maxTokens: 32,
      timeout: 30000
    });
    steps.push({
      name: '对话请求', ok: true,
      detail: `${chosen} · ${String(reply).replace(/\s+/g, ' ').slice(0, 80)}`
    });
  } catch (e) {
    steps.push({ name: '对话请求', ok: false, detail: e.message });
  }

  const passed = steps.filter((s) => !s.warn).every((s) => s.ok);
  res.json({ ok: true, passed, steps, model: chosen, models: models.slice(0, 100) });
});

/* ------------------------------------------------------------------ */
/* 视觉反推：把图片丢给本地多模态模型，读回 Danbooru 英文标签            */
/* ------------------------------------------------------------------ */

/** 没配视觉模型时的兜底：本机 LLM 服务 + 其中的多模态权重 */
const VISION_FALLBACK_BASE = 'http://localhost:1235/v1';
const VISION_FALLBACK_MODEL = 'gemma4-12b-qat-uncensored-hauhaucs-balanced';
/** 认识名字里的视觉/多模态特征；命中才用配置里的模型，否则退回兜底 */
const VISION_MODEL_HINT = /(gemma|qwen|llava|minicpm|internvl|moondream|pixtral|paligemma|vision|vl)/i;

const VISION_PROMPT =
  '你是 Danbooru 打标助手。看图输出英文 tag，逗号分隔，覆盖：人数、性别、发色发型、瞳色、表情、服装、姿态、构图、镜头、光线、画风。只输出 tag 列表本身，不要解释、不要编号、不要中文。';

const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };

const isLocalUrl = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?([/?#]|$)/i.test(String(u || ''));

/**
 * 本机地址一律直连：带上普通 Agent 顶掉全局的代理 dispatcher，
 * 否则系统代理会把 localhost 也劫走，表现为「模型调用失败：fetch failed」。
 * 远程接口返回 undefined，交回 undici 默认（可能走环境代理）。
 */
let directAgent = null;
function dispatcherFor(url) {
  if (!isLocalUrl(url)) return undefined;
  if (!directAgent) directAgent = new (require('undici').Agent)({ connect: { timeout: 15000 } });
  return directAgent;
}

/** 从 cfg.llm 解析出视觉接口；模型名不像多模态就换兜底权重 */
function visionLlm() {
  const llm = cfg.llm || {};
  const base = String(llm.baseUrl || '').trim().replace(/\/+$/, '') || VISION_FALLBACK_BASE;
  const configured = String(llm.model || '').trim();
  const useConfigured = configured && VISION_MODEL_HINT.test(configured) && !/embed/i.test(configured);
  return {
    baseUrl: base,
    apiKey: String(llm.apiKey || '').trim(),
    model: useConfigured ? configured : VISION_FALLBACK_MODEL
  };
}

const isConnRefused = (e) => {
  const code = String((e && e.cause && e.cause.code) || (e && e.code) || '');
  return /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT/i.test(code) ||
    /fetch failed|连接被拒绝/i.test(String((e && e.message) || ''));
};

/** 真正发一次多模态请求，返回模型原文 */
async function requestVision(llm, dataUrl) {
  const url = `${llm.baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (llm.apiKey) headers.Authorization = `Bearer ${llm.apiKey}`;

  const body = {
    model: llm.model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: VISION_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl } }
        ]
      }
    ],
    max_tokens: 400,
    temperature: 0.2,
    stream: false
  };

  /**
   * 关键：这类本地权重默认开思维链，400 个 token 会被推理过程吃光，
   * content 直接空字符串、finish_reason=length，只剩一段英文推理。
   * reasoning_effort=none 关掉后才直接吐 tag 列表。
   */
  const send = async (extra) => {
    try {
      return await undiciFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, ...extra }),
        dispatcher: dispatcherFor(url),
        signal: AbortSignal.timeout(120000)
      });
    } catch (e) {
      throw new Error(friendlyFetchError(e, llm.baseUrl));
    }
  };

  let r = await send({ reasoning_effort: 'none' });
  // 少数接口不认这个参数会回 400，那就去掉再发一次
  if (r.status === 400) r = await send({});

  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`接口返回 ${r.status}：${String(t).slice(0, 240)}`);
  }

  const d = await r.json().catch(() => null);
  const msg = d && d.choices && d.choices[0] && d.choices[0].message;
  // 这类本地模型常把结果写在 reasoning_content 里，content 可能是空的
  const text = String((msg && (msg.content || msg.reasoning_content)) || '').trim();
  if (!text) throw new Error('模型返回为空');
  return text;
}

/** 模型输出切成干净的 tag 数组：去编号、去引号、去重、去空 */
function splitTags(raw) {
  const seen = new Set();
  const out = [];
  for (const piece of String(raw).split(/[,，、\n\r]+/)) {
    const t = piece
      .replace(/^[\s>*•·\-–—]+/, '')
      .replace(/^\d+[.)]\s*/, '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/[.。;；]+$/, '')
      .trim();
    if (!t) continue;
    // 模型偶尔把中文指令一起抄回来，或者整句解释被逗号切开，这些都不是 tag
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(t)) continue;
    if (t.length > 60 || t.split(/\s+/).length > 8) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 200) break;
  }
  return out;
}

app.post('/api/vision-tags', async (req, res) => {
  const b = req.body || {};
  let dataUrl = '';
  let fileName = '';

  // 入参二选一：服务器上的文件名 / 前端直接给的 data URL
  if (typeof b.file === 'string' && b.file.trim()) {
    fileName = path.basename(b.file.trim());
    const ext = path.extname(fileName).slice(1).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) return bad(res, 400, '只支持 png / jpg / webp / gif / bmp');
    const full = path.join(IMG_DIR, fileName);
    if (!full.startsWith(IMG_DIR)) return bad(res, 400, '非法路径');
    if (!fs.existsSync(full)) return bad(res, 404, `图片不存在：${fileName}`);
    try {
      dataUrl = `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
    } catch (e) {
      return bad(res, 500, '读取图片失败：' + e.message);
    }
  } else if (typeof b.image === 'string' && b.image.trim()) {
    const s = b.image.trim();
    dataUrl = /^data:image\/[a-z0-9.+-]+;base64,/i.test(s) ? s : `data:image/png;base64,${b64Only(s)}`;
    if (!/^data:image\/[a-z0-9.+-]+;base64,\S+/i.test(dataUrl)) return bad(res, 400, 'image 不是合法的 base64 图片');
  } else {
    return bad(res, 400, '请提供 file（图片文件名）或 image（data URL）');
  }

  const llm = visionLlm();
  let raw = '';
  try {
    raw = await requestVision(llm, dataUrl);
  } catch (e) {
    // 配置里可能还留着没人用的地址（例如没启动的 Ollama），本机连不上就退到内置视觉服务
    const canFallback = llm.baseUrl !== VISION_FALLBACK_BASE && isLocalUrl(llm.baseUrl) && isConnRefused(e);
    if (!canFallback) return bad(res, 502, '模型调用失败：' + e.message);
    try {
      raw = await requestVision(
        { baseUrl: VISION_FALLBACK_BASE, apiKey: '', model: VISION_FALLBACK_MODEL },
        dataUrl
      );
      llm.baseUrl = VISION_FALLBACK_BASE;
      llm.model = VISION_FALLBACK_MODEL;
    } catch (e2) {
      return bad(res, 502, '模型调用失败：' + e2.message);
    }
  }

  const tags = splitTags(raw);
  if (!tags.length) return bad(res, 502, '模型调用失败：没有解析出 tag，原始输出：' + raw.slice(0, 120));
  console.log(`[vision] ${fileName || 'data-url'} → ${tags.length} 个 tag（${llm.model} @ ${llm.baseUrl}）`);
  ok(res, { tags, raw, model: llm.model, source: fileName || 'data-url' });
});

// 校验 key 并顺带拿订阅信息
app.get('/api/account', async (req, res) => {
  if (!cfg.apiKey.trim()) return bad(res, 400, '未配置 API Key');
  try {
    const r = await fetch(ACCOUNT_URL, {
      headers: { Authorization: `Bearer ${cfg.apiKey.trim()}`, 'User-Agent': 'nai-studio/1.0' },
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) return bad(res, r.status, `校验失败（${r.status}）`);
    const data = await r.json();
    const t = data.trainingStepsLeft || {};
    const anlas = (t.fixedTrainingStepsLeft || 0) + (t.purchasedTrainingSteps || 0);
    ok(res, { tier: data.tier, anlas });
  } catch (e) {
    const why = e.name === 'TimeoutError' ? '请求超时' : e.message;
    bad(res, 500, `连不上 NovelAI（${why}）。国内网络需要开代理，并让代理对本机程序生效。`);
  }
});

app.get('/api/state', (req, res) => {
  const list = jobs.slice(-60).map((j) => ({
    id: j.id,
    status: j.status,
    count: j.count,
    current: j.current || 0,
    // 图库里删掉的作品不再回给前端，免得作品墙出现裂图
    items: (j.items || []).filter((it) => !it.deleted),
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
  }));

  const queued = jobs.filter((j) => j.status === 'queued').length;
  const running = jobs.find((j) => j.status === 'running');
  const totalImages = jobs.reduce((n, j) => n + (j.items ? j.items.length : 0), 0);

  ok(res, {
    jobs: list,
    queue: {
      queued,
      running: running ? { id: running.id, current: running.current || 0, count: running.count } : null,
      total: totalImages,
      failed: stats.failed,
      rate: measuredRate(),
      avgIntervalSec: avgIntervalSec(),
      intervalMs: minIntervalMs()
    }
  });
});

/* ------------------------------------------------------------------ */
/* 图库：扫描出图目录 / 打包下载 / 批量删除                             */
/* ------------------------------------------------------------------ */

const GALLERY_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);

/**
 * 只接受出图目录里的纯文件名。
 * 挡掉 ../、绝对路径、子目录、以及非图片后缀 —— 删除接口的安全底线。
 */
function galleryName(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '.' || s === '..') return '';
  if (/[\\/\0]/.test(s)) return '';
  if (s !== path.basename(s)) return '';
  if (!GALLERY_EXT.has(path.extname(s).toLowerCase())) return '';
  return s;
}

/** 文件名 → 生成参数。出图时同名 .json 里存了完整 payload，优先用它 */
function galleryMetaFor(name) {
  const meta = {};
  const jsonPath = path.join(IMG_DIR, name.replace(/\.[^.]+$/, '.json'));
  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const p = raw.parameters || {};
    if (typeof raw.input === 'string' && raw.input.trim()) meta.prompt = raw.input;
    if (raw.model) meta.model = raw.model;
    if (Number.isFinite(p.width)) meta.width = p.width;
    if (Number.isFinite(p.height)) meta.height = p.height;
    if (Number.isFinite(p.seed)) meta.seed = p.seed;
  } catch {
    /* 没有 .json 或者坏了，退回 jobs.json */
  }

  if (meta.prompt == null) {
    const hit = galleryJobIndex().get(name);
    if (hit) {
      if (hit.prompt) meta.prompt = hit.prompt;
      if (hit.model) meta.model = hit.model;
      if (hit.width) meta.width = hit.width;
      if (hit.height) meta.height = hit.height;
      if (meta.seed == null && hit.seed != null) meta.seed = hit.seed;
    }
  }
  return meta;
}

/** jobs.json 里 name → 参数 的索引，5 秒内复用，避免每页都全表扫 */
let galleryIndexCache = null;
let galleryIndexAt = 0;
function galleryJobIndex() {
  if (galleryIndexCache && Date.now() - galleryIndexAt < 5000) return galleryIndexCache;
  const map = new Map();
  for (const j of jobs) {
    for (const it of j.items || []) {
      const name = galleryName(path.basename(String(it.name || it.file || '')));
      if (!name) continue;
      map.set(name, {
        prompt: j.params && j.params.prompt,
        model: j.params && j.params.model,
        width: j.params && j.params.width,
        height: j.params && j.params.height,
        seed: it.seed
      });
    }
  }
  galleryIndexCache = map;
  galleryIndexAt = Date.now();
  return map;
}

/** 列出目录里的图片文件（只要文件名 / 大小 / 修改时间，不读内容） */
function listGalleryFiles() {
  let names = [];
  try {
    names = fs.readdirSync(IMG_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!GALLERY_EXT.has(path.extname(name).toLowerCase())) continue;
    try {
      const st = fs.statSync(path.join(IMG_DIR, name));
      if (!st.isFile()) continue;
      out.push({ name, size: st.size, mtime: Math.round(st.mtimeMs) });
    } catch {
      /* 文件刚好被删，跳过 */
    }
  }
  return out;
}

app.get('/api/gallery', (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 60));
  const sort = req.query.sort === 'old' ? 'old' : 'new';

  // cover-*.png 是配方封面：由作品复制而来（同一张图在目录里存了两份），
  // 图库默认只显示真实作品，不显示这些派生副本。需要时可加 ?includeCovers=1
  const all = listGalleryFiles();
  const includeCovers = req.query.includeCovers === '1';
  const files = includeCovers ? all : all.filter((f) => !f.name.startsWith('cover-'));
  files.sort((a, b) => (sort === 'old' ? a.mtime - b.mtime : b.mtime - a.mtime));

  const start = (page - 1) * pageSize;
  const items = files.slice(start, start + pageSize).map((f) => ({
    file: f.name,
    url: `/images/${encodeURIComponent(f.name)}`,
    size: f.size,
    mtime: f.mtime,
    ...galleryMetaFor(f.name)
  }));

  ok(res, {
    total: files.length,
    page,
    pageSize,
    items,
    hiddenCovers: includeCovers ? 0 : all.length - files.length
  });
});

/* ---- 最小 zip 实现（store 模式，不压缩） ---------------------------- */
/*
 * PNG/WebP 本身就是压缩格式，再 deflate 一遍只浪费 CPU。所以直接 store。
 * 不引依赖：SEA 打包要保证依赖树不变，adm-zip 虽然已在依赖里，但只用来解
 * NovelAI 的返回包；这里自己拼本地文件头 + 中央目录 + EOCD 更可控。
 */
const ZIP_CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function zipCrc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = ZIP_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function zipDosStamp(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

/** entries: [{ name, data, mtime }] → zip Buffer */
function buildZipStore(entries) {
  const chunks = [];
  const central = [];
  const used = new Set();
  let offset = 0;

  for (const e of entries) {
    // 重名自动加序号：a.png → a-2.png
    let name = e.name;
    if (used.has(name.toLowerCase())) {
      const ext = path.extname(name);
      const base = name.slice(0, name.length - ext.length);
      let i = 2;
      while (used.has(`${base}-${i}${ext}`.toLowerCase())) i++;
      name = `${base}-${i}${ext}`;
    }
    used.add(name.toLowerCase());

    const nameBuf = Buffer.from(name, 'utf8');
    const flag = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0; // 非 ASCII 置 UTF-8 位
    const crc = zipCrc32(e.data);
    const { time, date } = zipDosStamp(e.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // 解压所需版本
    local.writeUInt16LE(flag, 6);
    local.writeUInt16LE(0, 8); // 0 = store
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18); // 压缩后大小
    local.writeUInt32LE(e.data.length, 22); // 原始大小
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, e.data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4); // 生成版本
    cen.writeUInt16LE(20, 6); // 解压版本
    cen.writeUInt16LE(flag, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(e.data.length, 20);
    cen.writeUInt32LE(e.data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30); // extra
    cen.writeUInt16LE(0, 32); // comment
    cen.writeUInt16LE(0, 34); // disk
    cen.writeUInt16LE(0, 36); // internal attrs
    cen.writeUInt32LE(0, 38); // external attrs
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    offset += local.length + nameBuf.length + e.data.length;
  }

  const cenBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  chunks.push(cenBuf, eocd);
  return Buffer.concat(chunks);
}

app.get('/api/gallery/zip', (req, res) => {
  const asked = String(req.query.files || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!asked.length) return bad(res, 400, '没有选中任何图片');
  if (asked.length > 500) return bad(res, 400, '一次最多打包 500 张，分批下载吧');

  const entries = [];
  const missing = [];
  let bytes = 0;

  for (const raw of asked) {
    const name = galleryName(raw);
    if (!name) continue;
    const full = path.join(IMG_DIR, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) throw new Error('not file');
      const data = fs.readFileSync(full);
      if (bytes + data.length > 1.5 * 1024 * 1024 * 1024) {
        return bad(res, 413, '选中的图片超过 1.5GB，请分批下载');
      }
      bytes += data.length;
      entries.push({ name, data, mtime: st.mtimeMs });
    } catch {
      missing.push(name);
    }
  }

  if (!entries.length) return bad(res, 404, '选中的图片都不存在了');

  const buf = buildZipStore(entries);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="gallery-${stamp}.zip"; filename*=UTF-8''${encodeURIComponent(`图库-${stamp}.zip`)}`
  );
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Gallery-Count', String(entries.length));
  if (missing.length) res.setHeader('X-Gallery-Missing', missing.length);
  res.end(buf);
});

app.post('/api/gallery/delete', (req, res) => {
  const asked = Array.isArray(req.body && req.body.files) ? req.body.files : [];
  if (!asked.length) return bad(res, 400, '没有选中任何图片');

  const deleted = [];
  const skipped = [];
  const gone = new Set();

  for (const raw of asked) {
    const name = galleryName(raw);
    if (!name) {
      skipped.push(String(raw));
      continue;
    }
    const full = path.join(IMG_DIR, name);
    // 双保险：解析后的真实路径必须仍在 IMG_DIR 下
    if (path.dirname(path.resolve(full)) !== path.resolve(IMG_DIR)) {
      skipped.push(name);
      continue;
    }
    try {
      fs.unlinkSync(full);
      deleted.push(name);
      gone.add(name);
      // 同名 .json 里的生成参数已经没用了，一并清掉，免得图库扫到孤儿文件
      try {
        fs.unlinkSync(path.join(IMG_DIR, name.replace(/\.[^.]+$/, '.json')));
      } catch {
        /* 没有就算了 */
      }
    } catch {
      skipped.push(name);
    }
  }

  // jobs.json 里对应的 item 标 deleted:true，前端作品墙据此不再显示
  let marked = 0;
  if (gone.size) {
    for (const j of jobs) {
      for (const it of j.items || []) {
        const n = path.basename(String(it.name || it.file || ''));
        if (gone.has(n) && !it.deleted) {
          it.deleted = true;
          marked++;
        }
      }
    }
    if (marked) saveJobs();
  }

  ok(res, { deleted, skipped, marked });
});

/** 成败账本：总数 / 成功 / 失败 / 最近失败明细 */
app.get('/api/stats', (req, res) => {
  ok(res, {
    total: genStats.total,
    success: genStats.success,
    fail: genStats.fail,
    lastFailAt: genStats.lastFailAt,
    fails: genStats.fails,
    startedAt: stats.startedAt
  });
});

/** 只清失败明细，不清计数 —— 计数是这张表的主干 */
app.post('/api/stats/clear', (req, res) => {
  const n = genStats.fails.length;
  genStats.fails = [];
  genStats.lastFailAt = null;
  ok(res, { cleared: n });
});

/** 建任务：UI 和 API / 编排层共用一条通路 */
function createJob(b = {}) {
  const size = SIZE_PRESETS.find((s) => s.id === b.size) || SIZE_PRESETS[0];
  const model = String(b.model || cfg.model || DEFAULT_CFG.model);
  const count = Math.max(1, Math.min(20, Number(b.count) || 1));

  const prompt = String(b.prompt || '').trim();
  // 组装最终提示词：画师串 + 风格词 + 主体
  const parts = [b.artists, b.style, prompt].map((s) => String(s || '').trim()).filter(Boolean);
  const finalPrompt = parts.join(', ');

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
      prompt: finalPrompt,
      basePrompt: prompt,
      artists: String(b.artists || '').trim(),
      style: String(b.style || '').trim(),
      negative: String(b.negative || '').trim(),
      model,
      width: size.w,
      height: size.h,
      steps: Math.max(1, Math.min(50, Number(b.steps) || 28)),
      guidance: Math.max(0, Math.min(10, Number(b.guidance) || 5.5)),
      sampler: String(b.sampler || 'k_euler_ancestral'),
      noiseSchedule: String(b.noiseSchedule || 'karras'),
      ucPreset: Number(b.ucPreset ?? 0),
      qualityToggle: b.qualityToggle !== false,
      seed:
        b.seed == null || b.seed === '' || Number.isNaN(Number(b.seed))
          ? -1
          : Math.min(4294967295, Math.max(0, Math.trunc(Number(b.seed)))),

      // ---- 高级出图参数（官网同款）----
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
  saveJobs();
  runWorker();
  return job;
}

app.post('/api/jobs', async (req, res) => {
  if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
    return bad(res, 400, '请先在设置里填入 NovelAI API Key');
  }

  const b = req.body || {};
  const prompt = String(b.prompt || '').trim();
  if (!prompt) return bad(res, 400, '提示词不能为空');

  const job = createJob(b);
  ok(res, { id: job.id, prompt: job.params.prompt });
});

app.post('/api/jobs/:id/cancel', (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return bad(res, 404, '任务不存在');
  job.canceled = true;
  if (job.status === 'queued') {
    job.status = 'canceled';
    saveJobs();
  }
  ok(res, {});
});

app.delete('/api/images/:name', (req, res) => {
  const name = path.basename(req.params.name);
  if (!/^[\w.-]+\.png$/.test(name)) return bad(res, 400, '非法文件名');

  const p = path.join(IMG_DIR, name);
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
    const meta = p.replace(/\.png$/, '.json');
    if (fs.existsSync(meta)) fs.unlinkSync(meta);
  } catch (e) {
    return bad(res, 500, e.message);
  }

  const url = `/images/${name}`;
  for (const j of jobs) {
    const idx = j.items.findIndex((it) => it.file === url);
    if (idx >= 0) {
      j.items.splice(idx, 1);
      break;
    }
  }
  saveJobs();
  ok(res, {});
});

app.get('/api/health', (req, res) => ok(res, { up: true }));

/**
 * 退出程序。
 * GUI 模式下没有控制台窗口可关，必须给界面留一个出口。
 */
app.post('/api/quit', (req, res) => {
  console.log('收到退出请求，正在停止服务');
  ok(res, { message: '服务已停止，可以关闭这个窗口了' });
  setTimeout(() => process.exit(0), 500);
});

/* ------------------------------------------------------------------ */
/* 鉴权                                                                */
/* ------------------------------------------------------------------ */

const isPublicPath = (p) =>
  p === '/' ||
  p === '/index.html' ||
  p === '/artists' ||
  p === '/docs' ||
  p === '/method' ||
  p === '/recipes' ||
  p === '/style.css' ||
  p === '/app.js' ||
  p === '/api/health' ||
  p === '/api/presets' ||
  p === '/api/openapi.json' ||
  p === '/api/build_prompt' ||
  p.startsWith('/api/artists') ||
  p.startsWith('/api/recipes') ||
  p.startsWith('/api/tools') ||
  p.startsWith('/images/');

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  if (isPublicPath(req.path)) return next();

  // /api/v1/* 永远要令牌；其余接口只在对外监听时才要
  const needToken = req.path.startsWith('/api/v1/') || PUBLIC_BIND;
  if (!needToken) return next();

  const auth = req.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ')
    ? auth.slice(7).trim()
    : req.get('x-api-token') || String(req.query.token || '');

  if (token && token === cfg.apiToken) return next();
  return res.status(401).json({
    ok: false,
    message: '需要 API Token：请求头加 Authorization: Bearer <token>，令牌在设置页可查看'
  });
});

/* ------------------------------------------------------------------ */
/* 公开：画师库                                                        */
/* ------------------------------------------------------------------ */

app.get('/api/artists', (req, res) => {
  const r = searchArtists(ARTISTS, {
    q: String(req.query.q || ''),
    style: String(req.query.style || ''),
    limit: Math.min(200, Math.max(1, Number(req.query.limit) || 60)),
    offset: Math.max(0, Number(req.query.offset) || 0)
  });
  ok(res, {
    total: r.total,
    count: r.items.length,
    styles: STYLES,
    items: r.items.map(withLinks)
  });
});

/* ------------------------------------------------------------------ */
/* 画师串导入：批量粘贴 / 上传文件 / 自动识别                            */
/* ------------------------------------------------------------------ */

// 允许的 tag 字符：小写字母、数字、下划线、括号、连字符、点、撇号、空格
const ARTIST_TAG_RE = /^[a-z0-9_()\-.' ]+$/;

function normArtistTag(raw) {
  return String(raw == null ? '' : raw)
    .replace(/^artist\s*:\s*/i, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** 导入后原地刷新 ARTISTS / STYLES，让 /api/v1/artists 立刻能看到新数据 */
function refreshArtistIndex() {
  const map = new Map();
  for (const a of CATALOG) map.set(a.tag.toLowerCase(), a);
  for (const a of loadCustomArtists()) map.set(a.tag.toLowerCase(), a);
  const merged = [...map.values()];
  ARTISTS.length = 0;
  ARTISTS.push(...merged);
  const styles = [...new Set([...STYLE_GROUPS, ...merged.map((a) => a.style)])];
  STYLES.length = 0;
  STYLES.push(...styles);
  return merged.length;
}

// 注意：导入 / 模板 必须排在 /:tag 前面，否则会被当成画师名
app.post('/api/artists/import', (req, res) => {
  const body = req.body || {};
  const rawItems = Array.isArray(body.items) ? body.items : null;
  const mode = body.mode === 'replace' ? 'replace' : 'append';

  if (!rawItems) return bad(res, 400, 'items 必须是数组');
  if (!rawItems.length) return bad(res, 400, 'items 不能为空');
  if (rawItems.length > 2000) return bad(res, 400, '一次最多导入 2000 位画师');

  // append：内置 + 自定义里已有的都算重复；replace：只查本批内部重复
  const known = new Set();
  if (mode === 'append') for (const a of ARTISTS) known.add(String(a.tag).toLowerCase());

  const added = [];
  const seen = new Set();
  let skipped = 0;

  for (const it of rawItems) {
    const src = typeof it === 'string' ? { tag: it } : it || {};
    const tag = normArtistTag(src.tag || src.name || src.artist);
    if (!tag || tag.length > 80 || !ARTIST_TAG_RE.test(tag)) {
      skipped++;
      continue;
    }
    if (seen.has(tag) || known.has(tag)) {
      skipped++;
      continue;
    }
    seen.add(tag);
    added.push({
      tag,
      cn: String(src.cn || tag).trim() || tag,
      style: String(src.style || '').trim() || '自定义',
      desc: String(src.desc || '').trim() || '导入的自定义画师',
      kw: Array.isArray(src.kw) ? src.kw.map(String).slice(0, 12) : [],
      weight: typeof src.weight === 'number' && src.weight > 0 ? src.weight : 1.0,
      hot: typeof src.hot === 'number' ? src.hot : 50
    });
  }

  if (mode === 'replace' && !added.length) {
    return bad(res, 400, '覆盖模式但没有任何有效画师，已拒绝执行（避免清空现有自定义库）');
  }

  const next = mode === 'replace' ? added : [...loadCustomArtists(), ...added];

  // 写入前备份旧文件
  try {
    if (fs.existsSync(CUSTOM_ARTISTS_PATH)) {
      fs.copyFileSync(CUSTOM_ARTISTS_PATH, `${CUSTOM_ARTISTS_PATH}.bak`);
    }
  } catch (e) {
    return bad(res, 500, `备份旧文件失败，已中止写入：${e.message}`);
  }

  try {
    fs.writeFileSync(CUSTOM_ARTISTS_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    return bad(res, 500, `写入失败：${e.message}`);
  }

  const total = refreshArtistIndex();
  console.log(`[画师导入] ${mode} 新增 ${added.length} · 跳过 ${skipped} · 库内共 ${total}`);
  ok(res, { added: added.length, skipped, total });
});

app.get('/api/artists/import-template', (req, res) => {
  const sample = {
    mode: 'append',
    items: [
      { tag: 'wlop', cn: 'WLOP', style: '厚涂写实', desc: '影视级打光，布料与空气感强' },
      { tag: 'jagercoke', cn: 'jagercoke', style: '厚涂写实', desc: '3D 写实人像，皮肤质感强' }
    ]
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="artists-import-template.json"');
  res.send(JSON.stringify(sample, null, 2));
});

// 注意：verify 必须排在 /:tag 前面，否则会被当成画师名
app.get('/api/artists/verify/:tag', async (req, res) => {
  const tag = decodeURIComponent(req.params.tag || '');
  if (!tag) return bad(res, 400, '缺少 tag');
  try {
    ok(res, await verifyTag(tag));
  } catch (e) {
    bad(res, 502, `校验失败（本机连不上 Danbooru）：${e.message}`);
  }
});

app.get('/api/artists/:tag', (req, res) => {
  const tag = decodeURIComponent(req.params.tag || '');
  const a = findArtist(tag, ARTISTS);
  if (!a) return bad(res, 404, `画师库里没有 ${tag}`);
  ok(res, { artist: withLinks(a) });
});

/* ------------------------------------------------------------------ */
/* 公开：配方库                                                        */
/* ------------------------------------------------------------------ */

app.get('/api/recipes', (req, res) => {
  const cat = String(req.query.category || '').trim();
  const list = cat ? RECIPES.filter((r) => r.category === cat) : RECIPES;
  ok(res, {
    categories: RECIPE_CATEGORIES,
    total: list.length,
    items: list.map((r) => ({
      ...recipeBrief(r),
      prompt: r.prompt,
      negative: r.negative
    }))
  });
});

app.get('/api/recipes/:id', (req, res) => {
  const rec = findRecipe(decodeURIComponent(req.params.id || ''));
  if (!rec) return bad(res, 404, '配方不存在');
  ok(res, { recipe: rec, ...buildFromRecipe(rec, req.query.subject || '') });
});

/* ------------------------------------------------------------------ */
/* 公开：预设 & OpenAPI                                                */
/* ------------------------------------------------------------------ */

app.get('/api/presets', (req, res) => {
  ok(res, {
    styles: STYLE_PRESETS,
    templates: PROMPT_TEMPLATES,
    negatives: NEGATIVE_PRESETS,
    models: MODELS,
    sizes: SIZE_PRESETS,
    styleGroups: STYLES,
    artistCount: ARTISTS.length
  });
});

app.get('/api/openapi.json', (req, res) => {
  res.json(buildOpenApi());
});

/* ------------------------------------------------------------------ */
/* 编排：一句话 → 画师串 + 关键词                                      */
/* ------------------------------------------------------------------ */

async function handleCompose(req, res) {
  const { idea, styleHint, useLLM, model, recipeId, subject } = req.body || {};
  if (!idea && !recipeId) return bad(res, 400, 'idea 或 recipeId 至少要给一个');

  // 指定配方时不走编排：配方本身已是成品串
  if (recipeId) {
    const rec = findRecipe(recipeId);
    if (!rec) return bad(res, 404, '配方不存在');
    const built = buildFromRecipe(rec, subject || (idea ? ideaToSubject(idea) : ''));
    return ok(res, {
      source: 'recipe',
      recipe: recipeBrief(rec),
      plan: null,
      prompt: built.prompt,
      negative: built.negative,
      warnings: []
    });
  }

  const r = await compose({
    llm: cfg.llm,
    idea: String(idea).trim(),
    catalog: ARTISTS,
    styleHint: styleHint || '',
    useLLM: useLLM !== false,
    model: model || cfg.model
  });

  ok(res, {
    source: r.source,
    error: r.error || null,
    droppedArtists: r.dropped,
    warnings: r.warnings,
    candidates: r.candidates,
    plan: r.plan,
    prompt: r.prompt,
    negative: r.negative
  });
}

async function handleAuto(req, res) {
  if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
    return bad(res, 400, '未配置 NovelAI API Key');
  }

  const { idea, styleHint, useLLM, count, size, steps, guidance, seed, model, recipeId, subject } =
    req.body || {};
  if (!idea && !recipeId) return bad(res, 400, 'idea 或 recipeId 至少要给一个');

  let prompt, negative, source, extra = {};

  if (recipeId) {
    // 配方 + 主体，一步到位，完全不需要模型
    const rec = findRecipe(recipeId);
    if (!rec) return bad(res, 404, '配方不存在');
    const built = buildFromRecipe(rec, subject || (idea ? ideaToSubject(idea) : ''));
    prompt = built.prompt;
    negative = built.negative;
    source = 'recipe';
    extra = { recipe: recipeBrief(rec) };
  } else {
    const r = await compose({
      llm: cfg.llm,
      idea: String(idea).trim(),
      catalog: ARTISTS,
      styleHint: styleHint || '',
      useLLM: useLLM !== false,
      model: model || cfg.model
    });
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

  // compose / 配方 已经把全套词拼好了，这里整段交给队列，避免重复追加质量词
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

  ok(res, {
    jobId: job.id,
    source,
    ...extra,
    prompt: job.params.prompt,
    negative,
    count: job.count
  });
}

app.post('/api/compose', handleCompose);
app.post('/api/v1/compose', handleCompose);
app.post('/api/auto', handleAuto);
app.post('/api/v1/auto', handleAuto);

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* 工具层：让模型自己「查」画师                                        */
/* ------------------------------------------------------------------ */

/** 给模型看的工具定义（OpenAI function calling 格式） */
function toolDefinitions() {
  return [
    {
      type: 'function',
      function: {
        name: 'search_artist',
        description:
          '按中文关键词搜索内置画师库，返回带风格描述的候选。想找「厚涂」「清透」「古风」这类风格时用。',
        parameters: {
          type: 'object',
          properties: {
            q: { type: 'string', description: '中文或英文关键词，如 厚涂 / 光影 / wlop' },
            style: { type: 'string', description: '只看某个风格分组' },
            limit: { type: 'integer', description: '返回条数，默认 8' }
          },
          required: ['q']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'recommend_artists',
        description:
          '直接给一句画面描述，返回 8 个互补候选画师（已按相关度排序、风格已打散）。写提示词前建议先调这个。',
        parameters: {
          type: 'object',
          properties: {
            scene: { type: 'string', description: '中文画面描述' },
            mood: { type: 'string', description: '可选，氛围枚举' },
            style: { type: 'string', description: '可选，风格分组' }
          },
          required: ['scene']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'lookup_artist',
        description: '校验一个画师名是否存在于库中。模型不确定拼写时用，会返回最接近的匹配。',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: '画师名，可只写一部分' } },
          required: ['name']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'booru_artist',
        description:
          '联网到 Danbooru 搜索真实存在的画师标签（内置库没有的画师用这个查）。需要本机能访问 danbooru.donmai.us。',
        parameters: {
          type: 'object',
          properties: {
            q: { type: 'string', description: '画师名或部分名字' },
            limit: { type: 'integer', description: '默认 5' }
          },
          required: ['q']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'build_prompt',
        description:
          '按方法论把画师串 + 风格 + 氛围 + 主体拼成完整的正向与负向提示词。拿到画师后一定用这个拼，不要自己写语法。',
        parameters: {
          type: 'object',
          properties: {
            artists: { type: 'array', items: { type: 'string' }, description: '画师 tag，2-3 个' },
            subject: { type: 'string', description: '英文 tag 主体' },
            style: { type: 'string', description: '风格分组' },
            mood: { type: 'string', description: '氛围' },
            composition: { type: 'string', description: '构图：半身/全身/特写/场景/动态/背影' },
            model: { type: 'string', description: '模型 ID，影响权重语法与质量词' },
            weights: { type: 'boolean', description: '是否给画师串加权重，默认 false' }
          },
          required: ['artists', 'subject']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'audit_artists',
        description: '检查一组画师是否有风格冲突（比如平涂配厚涂），返回警告。拼提示词前自查用。',
        parameters: {
          type: 'object',
          properties: {
            artists: { type: 'array', items: { type: 'string' } }
          },
          required: ['artists']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'list_recipes',
        description:
          '列出内置的成品画师串配方（26 组，权重已调好、经过实测）。小模型优先用这个，别自己拼画师串。',
        parameters: {
          type: 'object',
          properties: {
            category: { type: 'string', description: '只看某一类，如 3D写实 / 二次元立绘 / 水墨' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'apply_recipe',
        description:
          '套用一个配方，返回可直接出图的完整提示词（配方串 + 主体）。这是最省事、最不容易翻车的路径。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '配方 id 或名称，从 list_recipes 拿' },
            subject: {
              type: 'string',
              description: '英文主体 tag，如 1girl, solo, hanfu, holding sword。不填则只返回风格串'
            }
          },
          required: ['id']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'generate',
        description: '用拼好的提示词正式出图。返回 jobId，之后用 get_job 查询。',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'build_prompt 返回的正向提示词' },
            negative: { type: 'string' },
            size: { type: 'string' },
            count: { type: 'integer' }
          },
          required: ['prompt']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_job',
        description: '查询任务状态，done 后从 images 里取图片地址。',
        parameters: {
          type: 'object',
          properties: { jobId: { type: 'string' } },
          required: ['jobId']
        }
      }
    }
  ];
}

const booruCache = new Map();

async function booruArtistSearch(q, limit = 5) {
  const key = `${q}|${limit}`.toLowerCase();
  const hit = booruCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.data;

  const url =
    `https://danbooru.donmai.us/artists.json?search%5Bname_matches%5D=` +
    `${encodeURIComponent('*' + q + '*')}&limit=${limit}&search%5Border%5D=post_count`;

  const res = await fetch(url, {
    headers: { 'User-Agent': 'nai-studio/1.0' },
    signal: AbortSignal.timeout(9000)
  });
  if (!res.ok) throw new Error(`Danbooru 返回 ${res.status}`);
  const arr = await res.json();

  const data = (Array.isArray(arr) ? arr : []).map((a) => ({
    name: a.name,
    postCount: a.post_count,
    otherNames: a.other_names || [],
    danbooru: `https://danbooru.donmai.us/posts?tags=${encodeURIComponent(a.name)}`,
    // 内置库里有的话顺手带上风格描述
    inCatalog: !!findArtist(a.name, ARTISTS)
  }));

  booruCache.set(key, { at: Date.now(), data });
  return data;
}

/** 工具实现表：HTTP 接口和 tool-call 分发共用 */
async function runTool(name, args = {}) {
  switch (name) {
    case 'search_artist': {
      const r = searchArtists(ARTISTS, {
        q: String(args.q || ''),
        style: String(args.style || ''),
        limit: Math.min(50, Math.max(1, Number(args.limit) || 8))
      });
      return {
        total: r.total,
        items: r.items.map((a) => ({
          tag: a.tag,
          cn: a.cn,
          style: a.style,
          desc: a.desc,
          nai: `artist:${a.tag}`,
          links: withLinks(a).links
        }))
      };
    }

    case 'recommend_artists': {
      const scene = String(args.scene || '');
      const mood = M.LIGHTING[args.mood] ? args.mood : M.inferMood(scene);
      const style = Object.keys(M.TECHNIQUE).includes(args.style) ? args.style : '';
      const ranked = rankArtists(ARTISTS, { scene, mood, styleHint: style });
      const candidates = pickCandidates(ranked, Math.min(20, Math.max(2, Number(args.count) || 8)));
      return {
        mood,
        composition: M.inferComposition(scene),
        hint: '从 items 里挑 2-3 个风格不同的，然后调 build_prompt',
        items: candidates
      };
    }

    case 'lookup_artist': {
      const a = findArtist(String(args.name || ''), ARTISTS);
      if (a) {
        return {
          found: true,
          artist: { tag: a.tag, cn: a.cn, style: a.style, desc: a.desc, nai: `artist:${a.tag}` }
        };
      }
      // 找不到就给个近似建议，避免模型继续瞎编
      const near = searchArtists(ARTISTS, { q: String(args.name || ''), limit: 3 }).items;
      return {
        found: false,
        suggestion: near.map((x) => x.tag),
        message: near.length
          ? '库里没有这个画师，可以参考 suggestion 里的名字'
          : '库里没有这个画师，可以调 booru_artist 联网查'
      };
    }

    case 'booru_artist': {
      const items = await booruArtistSearch(String(args.q || ''), Math.min(20, Math.max(1, Number(args.limit) || 5)));
      return { count: items.length, items };
    }

    case 'build_prompt': {
      const resolved = (Array.isArray(args.artists) ? args.artists : [])
        .map((n) => findArtist(String(n), ARTISTS))
        .filter(Boolean);
      const artists = resolved.length
        ? resolved.map((a) => a.tag)
        : Array.isArray(args.artists)
          ? args.artists
          : [];

      const built = M.buildPrompt({
        artists,
        style: args.style || '',
        mood: args.mood || '',
        subject: args.subject || '',
        composition: M.COMPOSITION[args.composition] ? args.composition : '',
        model: args.model || cfg.model,
        weights: !!args.weights
      });

      return {
        prompt: built.prompt,
        negative: built.negative,
        resolvedArtists: artists,
        // 审计必须传画师对象，只传 tag 取不到风格分组
        warnings: M.auditCombo(resolved),
        next: '把 prompt 和 negative 传给 generate'
      };
    }

    case 'audit_artists': {
      const resolved = (Array.isArray(args.artists) ? args.artists : [])
        .map((n) => findArtist(String(n), ARTISTS))
        .filter(Boolean);
      return { artists: resolved.map((a) => a.tag), warnings: M.auditCombo(resolved) };
    }

    case 'list_recipes': {
      const cat = String(args.category || '').trim();
      const list = cat ? RECIPES.filter((r) => r.category === cat) : RECIPES;
      return {
        categories: RECIPE_CATEGORIES,
        count: list.length,
        items: list.map(recipeBrief),
        next: '挑一个 id，调 apply_recipe 拿完整提示词'
      };
    }

    case 'apply_recipe': {
      const rec = findRecipe(args.id);
      if (!rec) {
        return {
          error: '没找到这个配方',
          available: RECIPES.map((r) => r.id),
          hint: '用 list_recipes 看完整清单'
        };
      }
      const built = buildFromRecipe(rec, args.subject);
      return {
        recipe: recipeBrief(rec),
        prompt: built.prompt,
        negative: built.negative,
        next: '把 prompt 与 negative 传给 generate'
      };
    }

    case 'generate': {
      if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
        throw new Error('未配置 NovelAI API Key');
      }
      if (!String(args.prompt || '').trim()) throw new Error('prompt 不能为空');
      const job = createJob({
        prompt: args.prompt,
        negative: args.negative || DEFAULT_NEGATIVE,
        size: args.size,
        count: args.count,
        qualityToggle: false,
        source: 'tool'
      });
      return { jobId: job.id, prompt: job.params.prompt, next: '用 get_job 轮询' };
    }

    case 'get_job': {
      const j = jobs.find((x) => x.id === String(args.jobId || ''));
      if (!j) throw new Error('任务不存在');
      return {
        status: j.status,
        done: (j.items || []).length,
        count: j.count,
        error: j.error || null,
        images: (j.items || []).map((it) => ({ url: it.file, seed: it.seed }))
      };
    }

    default:
      throw new Error(`未知工具：${name}`);
  }
}

// 工具清单（公开）
app.get('/api/tools', (req, res) => {
  ok(res, {
    tools: toolDefinitions(),
    note: '既能直接 GET 这些查询接口，也能 POST /api/v1/tool-call 统一分发'
  });
});

// 方法论（公开，模型可直接读）
app.get('/api/tools/methodology', (req, res) => {
  ok(res, {
    markdown: M.METHODOLOGY_MD,
    vocab: {
      quality: M.QUALITY_TAGS,
      technique: M.TECHNIQUE,
      lighting: M.LIGHTING,
      composition: M.COMPOSITION,
      negative: M.NEGATIVE,
      moods: M.MOODS,
      compositions: M.COMPOSITIONS
    },
    comboRules: M.COMBO_RULES
  });
});

// 查询类工具：GET 直连（公开，只读）
app.get('/api/tools/search_artist', async (req, res) => {
  try {
    ok(res, await runTool('search_artist', req.query));
  } catch (e) {
    bad(res, 500, e.message);
  }
});

app.get('/api/tools/recommend_artists', async (req, res) => {
  try {
    ok(res, await runTool('recommend_artists', req.query));
  } catch (e) {
    bad(res, 500, e.message);
  }
});

app.get('/api/tools/lookup_artist', async (req, res) => {
  try {
    ok(res, await runTool('lookup_artist', req.query));
  } catch (e) {
    bad(res, 500, e.message);
  }
});

app.get('/api/tools/booru_artist', async (req, res) => {
  try {
    ok(res, await runTool('booru_artist', req.query));
  } catch (e) {
    bad(res, 502, `连不上 Danbooru：${e.message}`);
  }
});

// 写操作：统一分发（需令牌）
app.post('/api/v1/tool-call', async (req, res) => {
  const { name, arguments: args } = req.body || {};
  if (!name) return bad(res, 400, '缺少 name');
  try {
    ok(res, { tool: name, result: await runTool(name, args || {}) });
  } catch (e) {
    bad(res, 400, e.message);
  }
});

// 本地 UI 用的编排工具（无需令牌）
app.post('/api/build_prompt', async (req, res) => {
  try {
    ok(res, await runTool('build_prompt', req.body || {}));
  } catch (e) {
    bad(res, 400, e.message);
  }
});

/* ------------------------------------------------------------------ */
/* API v1                                                              */
/* ------------------------------------------------------------------ */

app.get('/api/v1/llm-guide', (req, res) => {
  const sample = pickCandidates(rankArtists(ARTISTS, { scene: '雨夜古寺女剑客' }), 8);
  ok(res, {
    description:
      '给 8B~9B 小模型用的说明。不要让它自由写提示词，让它做选择题：先查候选，挑 2-3 个，再让服务端拼。',
    systemPromptForPlanning: buildCandidatePrompt(sample, '夜雨', ''),
    methodology: M.METHODOLOGY_MD,
    tools: toolDefinitions().map((t) => t.function.name),
    flow: [
      '1. GET /api/tools/recommend_artists?scene=<中文描述>  → 拿到 8 个互补候选',
      '2. 从候选里挑 2-3 个（风格不要同挂）',
      '3. POST /api/v1/tool-call {name:"build_prompt", arguments:{artists, subject, style, mood}}',
      '4. POST /api/v1/tool-call {name:"generate", arguments:{prompt, negative}}',
      '5. GET /api/v1/tool-call {name:"get_job", arguments:{jobId}}'
    ],
    oneShot: '嫌麻烦就直接 POST /api/v1/auto {idea} —— 上面 5 步服务端一次做完',
    auth: 'Authorization: Bearer <apiToken>',
    artistCount: ARTISTS.length
  });
});

app.get('/api/v1/artists', (req, res) => {
  const r = searchArtists(ARTISTS, {
    q: String(req.query.q || ''),
    style: String(req.query.style || ''),
    limit: Math.min(200, Math.max(1, Number(req.query.limit) || 60)),
    offset: Math.max(0, Number(req.query.offset) || 0)
  });
  ok(res, { total: r.total, count: r.items.length, styles: STYLES, items: r.items.map(withLinks) });
});

/* ---------------------------- 词库（内置 danbooru 标签） ---------------------------- */
const VOCAB_DIR = path.join(DATA_DIR, 'vocab');
let VOCAB_CACHE = null;
function loadVocab() {
  if (VOCAB_CACHE) return VOCAB_CACHE;
  const read = (name, dflt) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(VOCAB_DIR, name), 'utf8'));
    } catch {
      return dflt;
    }
  };
  const items = read('danbooru.json', []);
  const tree = read('tree.json', []);
  const templates = read('templates.json', {});
  VOCAB_CACHE = { items, tree, templates };
  return VOCAB_CACHE;
}

app.get('/api/vocab/stats', (req, res) => {
  const v = loadVocab();
  const subgroups = v.tree.reduce((a, g) => a + (g.subs || []).length, 0);
  const templates = Object.values(v.templates || {}).reduce((a, x) => a + (x || []).length, 0);
  ok(res, { total: v.items.length, groups: v.tree.length, subgroups, templates, dir: VOCAB_DIR, loaded: !!VOCAB_CACHE });
});

app.get('/api/vocab/search', (req, res) => {
  const v = loadVocab();
  const raw = String(req.query.q || '').trim().toLowerCase();
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 60));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const mode = String(req.query.mode || 'any');
  const minHot = Number(req.query.minHot) || 0;

  // 空查询：按热度取前 N（词库本身已按 hot 降序）
  if (!raw) {
    const pool = minHot ? v.items.filter((x) => x.h >= minHot) : v.items;
    return ok(res, {
      total: pool.length,
      count: pool.slice(offset, offset + limit).length,
      items: pool.slice(offset, offset + limit)
    });
  }

  const spaced = raw.replace(/\s+/g, '_');
  const tokens = raw.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const it of v.items) {
    if (minHot && it.h < minHot) continue;
    const name = String(it.n).toLowerCase();
    const trans = String(it.t || '').toLowerCase();
    let score = 0;
    if (mode !== 'cn') {
      if (name === raw || name === spaced) score = 5;
      else if (name.startsWith(spaced)) score = 4;
      else if (name.includes(spaced)) score = 3;
    }
    if (mode !== 'en') {
      if (trans === raw || trans === spaced) score = Math.max(score, 5);
      else if (trans.startsWith(raw)) score = Math.max(score, 4);
      else if (trans.includes(raw)) score = Math.max(score, 3);
    }
    // 多词兜底：每个词都在标签名或中文里出现（如 "silver hair" 拆成 silver + hair）
    if (!score && tokens.length > 1) {
      const hay = name + ' ' + trans;
      if (tokens.every((t) => hay.includes(t))) score = 1;
    }
    if (score) scored.push({ it, score });
  }
  scored.sort((a, b) => b.score - a.score || b.it.h - a.it.h);
  ok(res, {
    total: scored.length,
    count: Math.max(0, Math.min(limit, scored.length - offset)),
    items: scored.slice(offset, offset + limit).map((x) => x.it)
  });
});

app.get('/api/vocab/tree', (req, res) => {
  const v = loadVocab();
  ok(res, { groups: v.tree });
});

app.get('/api/vocab/templates', (req, res) => {
  const v = loadVocab();
  ok(res, { categories: v.templates || {} });
});

app.post('/api/v1/generate', (req, res) => {
  if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
    return bad(res, 400, '未配置 NovelAI API Key');
  }
  const b = req.body || {};
  if (!String(b.prompt || '').trim()) return bad(res, 400, 'prompt 不能为空');

  const job = createJob({ ...b, source: 'api' });
  ok(res, {
    jobId: job.id,
    prompt: job.params.prompt,
    status: job.status,
    pollUrl: `/api/v1/jobs/${job.id}`
  });
});

function publicJob(j, base) {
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
      url: it.file,
      absoluteUrl: `${base}${it.file}`,
      seed: it.seed
    }))
  };
}

app.get('/api/v1/jobs', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const list = jobs.slice(-limit).reverse().map((j) => ({
    id: j.id,
    status: j.status,
    count: j.count,
    done: (j.items || []).length,
    createdAt: j.createdAt,
    error: j.error || null
  }));
  ok(res, { total: jobs.length, items: list });
});

app.get('/api/v1/jobs/:id', (req, res) => {
  const j = jobs.find((x) => x.id === req.params.id);
  if (!j) return bad(res, 404, '任务不存在');
  const base = `${req.protocol}://${req.get('host')}`;
  ok(res, { job: publicJob(j, base) });
});

app.post('/api/v1/jobs/:id/cancel', (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return bad(res, 404, '任务不存在');
  job.canceled = true;
  if (job.status === 'queued') {
    job.status = 'canceled';
    saveJobs();
  }
  ok(res, { id: job.id, status: job.status });
});

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

const PORT = Number(process.env.PORT) || 7788;
const LOCAL_URL = `http://127.0.0.1:${PORT}`;

/** 关于信息（上传 GitHub 后把 repo 填成 owner/repo 即可启用在线更新检查） */
const APP_INFO = {
  name: '小老虎studio',
  version: '1.0.0',
  repo: 'laoshenshi7788/xiaolaohustudio',
  author: '',
  license: 'MIT',
  desc: 'NovelAI 本地出图工作站：画师串配方 + 节流队列 + 内置词库 + 图片逆向'
};

app.get('/api/app-info', (req, res) => ok(res, APP_INFO));

/** 把某张已生成的图登记为某个画风预设的封面（只在还没有封面时写入） */
app.post('/api/preset-cover', (req, res) => {
  const b = req.body || {};
  const id = String(b.presetId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const file = String(b.file || '').split('/').pop();
  if (!id || !file) return bad(res, 400, '缺少 presetId 或 file');
  const src = path.join(IMG_DIR, file);
  const dst = path.join(IMG_DIR, `cover-preset-${id}.png`);
  if (!fs.existsSync(src)) return bad(res, 404, '源图不存在');
  try {
    const created = !fs.existsSync(dst);
    if (created) fs.copyFileSync(src, dst);
    ok(res, { cover: `/images/cover-preset-${id}.png`, created });
  } catch (e) {
    bad(res, 500, e.message);
  }
});

app.get('/api/update-check', async (req, res) => {
  if (!APP_INFO.repo) return ok(res, { configured: false, current: APP_INFO.version });
  let agent;
  try {
    if (cfg.proxy && cfg.proxy.trim()) agent = new ProxyAgent(cfg.proxy);
    const r = await undiciFetch(`https://api.github.com/repos/${APP_INFO.repo}/releases/latest`, {
      headers: { 'User-Agent': 'xiaolaohu-studio', Accept: 'application/vnd.github+json' },
      dispatcher: agent,
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) return ok(res, { configured: true, ok: false, status: r.status, current: APP_INFO.version });
    const j = await r.json();
    const latest = String(j.tag_name || '').replace(/^v/i, '');
    ok(res, {
      configured: true,
      ok: true,
      current: APP_INFO.version,
      latest,
      hasUpdate: !!latest && latest !== APP_INFO.version,
      url: j.html_url || '',
      notes: (j.body || '').slice(0, 1200),
      publishedAt: j.published_at || ''
    });
  } catch (e) {
    ok(res, { configured: true, ok: false, error: e.message, current: APP_INFO.version });
  } finally {
    if (agent && agent.close) agent.close();
  }
});

/**
 * 打开界面窗口
 *
 * 不依赖系统「默认浏览器」关联——那个关联经常是坏的，一坏就静默失败，
 * 表现就是"控制台打印了网址，但什么都没弹出来"。
 *
 * 改成按绝对路径直接拉起 Chromium 系浏览器的 --app 模式：
 * 没有地址栏、没有标签页，独立窗口 + 独立任务栏图标，观感接近独立应用。
 */
const BROWSER_CANDIDATES = [
  ['ProgramFiles(x86)', 'Microsoft\\Edge\\Application\\msedge.exe', 'chromium'],
  ['ProgramFiles', 'Microsoft\\Edge\\Application\\msedge.exe', 'chromium'],
  ['LOCALAPPDATA', 'Microsoft\\Edge\\Application\\msedge.exe', 'chromium'],
  ['ProgramFiles', 'Google\\Chrome\\Application\\chrome.exe', 'chromium'],
  ['ProgramFiles(x86)', 'Google\\Chrome\\Application\\chrome.exe', 'chromium'],
  ['LOCALAPPDATA', 'Google\\Chrome\\Application\\chrome.exe', 'chromium'],
  ['ProgramFiles', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'chromium'],
  ['ProgramFiles', 'Vivaldi\\Application\\vivaldi.exe', 'chromium'],
  ['ProgramFiles', 'Mozilla Firefox\\firefox.exe', 'firefox']
];

/**
 * 开窗专用的干净环境。
 *
 * 从资源管理器双击（或 cmd start）启动 exe 时，父进程的环境块可能缺失
 * SYSTEMROOT / ComSpec / PATH 等关键系统变量；这时再 spawn 浏览器，
 * 浏览器（Chromium）或 cmd/explorer 会因为初始化失败而立刻退出
 * （实测 Edge 退出码 21、explorer 退出码 0xC0000142），表现就是"打不开窗口"。
 * 从终端里跑则正常，因为终端补全了这些变量。
 *
 * 所以这里显式补一份保底环境，保证任何启动方式下子进程都能正常初始化。
 */
function cleanLaunchEnv() {
  const env = { ...process.env };
  const root = process.env.SystemRoot || 'C:\\Windows';
  if (!env.SYSTEMROOT) env.SYSTEMROOT = root;
  if (!env.SystemRoot) env.SystemRoot = root;
  if (!env.ComSpec) env.ComSpec = path.join(root, 'System32', 'cmd.exe');
  if (!env.PATH && !env.Path) {
    env.PATH = [
      path.join(root, 'System32'),
      path.join(root),
      path.join(root, 'System32', 'Wbem'),
      path.join(root, 'System32', 'WindowsPowerShell', 'v1.0')
    ].join(';');
  }
  if (!env.TEMP) env.TEMP = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Temp') : path.join(root, 'Temp');
  if (!env.TMP) env.TMP = env.TEMP;
  if (!env.USERPROFILE) env.USERPROFILE = env.LOCALAPPDATA ? path.dirname(env.LOCALAPPDATA) : root;
  // 本机地址不走任何代理，避免继承 WorkBuddy/终端的 HTTP_PROXY 把 127.0.0.1 代理掉
  env.NO_PROXY = '127.0.0.1,localhost,::1';
  env.no_proxy = env.NO_PROXY;
  return env;
}

function launchDetached(exe, args) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    try {
      // 关键：不能带 detached:true。从资源管理器双击（或 cmd start）启动的 exe，
      // 其 spawn 出的子进程若 detached，Chromium 会以 code 21 立刻自杀
      // （实测：带 detached → Edge 秒退白屏；不带 → 正常加载）。
      // 去掉 detached + unref 即可：窗口独立显示，又不阻塞本进程退出。
      const child = spawn(exe, args, {
        stdio: 'ignore',
        windowsVerbatimArguments: false,
        env: cleanLaunchEnv()
      });
      // 没有 error 监听器时，spawn 失败会抛未捕获异常把进程带走
      child.on('error', (e) => done({ ok: false, why: e.code || e.message }));
      child.unref();
      // 能 spawn 成功就算发出去了
      setTimeout(() => done({ ok: true }), 400);
    } catch (e) {
      done({ ok: false, why: e.message });
    }
  });
}

/**
 * 修复浏览器 profile 的崩溃残留标记。
 *
 * Edge/Chrome 上次被强制结束（关控制台、任务管理器杀进程等）后，
 * 会在 Preferences 里留下 profile.exit_type = "Crashed"。之后再带着这个
 * profile 用 --app 开窗，浏览器会进入「恢复崩溃会话」流程——在没有地址栏的
 * app 窗口里，这个流程表现为**永久白屏**，标题退化成 127.0.0.1_/，
 * 但首页请求其实已经成功（这解释了「日志显示已加载、窗口却白屏」的矛盾）。
 *
 * 把标记改成 Normal / exited_cleanly=true 即可，不动其它任何配置。
 * 浏览器正在运行时不写（文件可能刚被覆写），只在开窗前尽力修一次。
 */
function repairBrowserProfile(appData) {
  for (const rel of [path.join('Default', 'Preferences'), 'Local State']) {
    const file = path.join(appData, rel);
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, 'utf8');
      const obj = JSON.parse(raw);
      let changed = false;
      const profile = obj.profile;
      if (profile && typeof profile === 'object') {
        // 有崩溃标记才动手；Normal 的不碰，避免每台机器都无谓重写配置
        const wasCrashed = profile.exit_type && profile.exit_type !== 'Normal';
        if (wasCrashed) {
          profile.exit_type = 'Normal';
          profile.exited_cleanly = true;
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(file, JSON.stringify(obj));
        console.log(`  [修复] 已清除浏览器崩溃标记：${rel}`);
      }
    } catch {
      /* 读不了/写不了就算了，不能因为修这个开不了窗口 */
    }
  }
}

async function openAppWindow(url) {
  if (process.env.NAI_NO_OPEN) return { ok: false, skipped: true };

  if (process.platform !== 'win32') {
    const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const r = await launchDetached(cmd, [url]);
    return r.ok ? { ok: true, via: cmd } : { ok: false };
  }

  for (const [envKey, rel, kind] of BROWSER_CANDIDATES) {
    const base = process.env[envKey];
    if (!base) continue;
    const exe = path.join(base, rel);
    if (!fs.existsSync(exe)) continue;

    // 不写死窗口尺寸：小屏幕（1024×768 之类）会让 1440px 的窗口跑到屏幕外，
    // 看起来就像"没打开"。直接最大化，保证一定看得见。
    // 独立的 user-data-dir：不依赖用户 Edge 配置，避免 profile 锁住时静默失败。
    const appData = path.join(DATA_DIR, 'browser');

    // 关键修复：清掉 profile 里残留的「崩溃」标记。
    // Edge/Chrome 上次非正常退出会把 exit_type 写成 Crashed；再用固定 profile 开窗时，
    // 浏览器会走「恢复崩溃会话」流程，在 --app 无地址栏模式下把页面渲染成一片白
    // （标题退化成 127.0.0.1_/），尽管底层首页其实请求成功了。
    // 实测：把 Crashed 改成 Normal 后，同一个 profile 立刻正常显示界面。
    repairBrowserProfile(appData);

    const args =
      kind === 'firefox'
        ? ['-new-window', url]
        : [
            // 加时间戳参数：强制浏览器每次都真正重新加载首页，避免 app 窗口
            // 命中首次运行的中间态缓存后停在白屏不再刷新。
            `--app=${url}/?t=${Date.now()}`,
            '--start-maximized',
            '--no-first-run',
            '--no-default-browser-check',
            // 从 WorkBuddy / 终端双击 exe 会继承 HTTP_PROXY，可能拿它去代理本机地址；
            // app 窗口没有地址栏，加载失败就是一片白，所以强制直连。
            '--no-proxy-server',
            // 关掉 Edge 首次运行的同步/欢迎引导页：这些弹窗会抢占 app 窗口的首帧，
            // 把 nai studio 页面挤成白屏（实测为白屏主因）。
            '--disable-features=msEdgeSyncPromo,msEdgeWelcomePage,EdgeFirstRunExperience,msEdgeSplitScreen,msSidebar',
            '--disable-sync',
            `--user-data-dir=${appData}`
          ];

    const r = await launchDetached(exe, args);
    if (r.ok) return { ok: true, via: path.basename(exe) };
  }
  return { ok: false };
}

/** 交给系统关联打开（默认浏览器） */
function launchSystemBrowser(url) {
  if (process.env.NAI_NO_OPEN) return Promise.resolve({ ok: false, skipped: true });
  if (process.platform === 'win32') {
    // start 的空标题占位不能省
    return launchDetached('cmd.exe', ['/c', 'start', '""', url]);
  }
  return launchDetached(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}

/**
 * 用「普通浏览器窗口」打开界面——这是最可靠的一条路径。
 *
 * 为什么不再用 --app 独立窗口：在部分 Windows + Edge 环境里，app 窗口首帧
 * 渲染会失败，标题退化成 127.0.0.1_/，页面永久白屏；而同一个 URL 用普通
 * Edge 窗口（用户手动打开）却完全正常。app 窗口没有地址栏、没有错误页、
 * 没有刷新按钮，一旦首帧废了就无法自救，这正是反复白屏的根因。
 *
 * 普通窗口的优势：
 *  - 复用用户日常 profile（已完成首次运行引导，不会被同步弹窗抢占首帧）；
 *  - 有地址栏 / 刷新按钮 / 错误页，即使某次加载失败用户也能自己刷新；
 *  - --new-window 保证独立窗口，不混进用户已有的标签页里。
 * 不带 --user-data-dir、不带 --app、不带任何首次运行相关参数。
 */
async function openNormalWindow(url) {
  if (process.env.NAI_NO_OPEN) return Promise.resolve({ ok: false, skipped: true });
  if (process.platform !== 'win32') {
    return launchDetached(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
  }
  for (const [envKey, rel, kind] of BROWSER_CANDIDATES) {
    const base = process.env[envKey];
    if (!base) continue;
    const exe = path.join(base, rel);
    if (!fs.existsSync(exe)) continue;
    const flag = kind === 'firefox' ? '-new-window' : '--new-window';
    const r = await launchDetached(exe, [flag, url]);
    if (r.ok) return r;
  }
  return Promise.resolve({ ok: false });
}

/**
 * 打开界面，按可靠性逐级降级，并用「首页有没有被请求」判断到底成没成。
 * spawn 成功 ≠ 窗口出现，所以唯一可信的判据是服务端是否收到页面请求。
 */
/** 是否已有界面窗口开着（用窗口标题里的 studio 判断，避免任务栏堆积） */
function appWindowAlive() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq msedge.exe" /V /FO CSV', {
      encoding: 'latin1',
      windowsHide: true,
      timeout: 4000
    });
    return /studio/i.test(out);
  } catch {
    return false;
  }
}

async function openUi(url) {
  if (process.env.NAI_NO_OPEN) {
    console.log('  （已禁用自动打开，请手动访问上面的地址）');
    return;
  }

  // 开窗前先自检：确认服务真的能访问。
  // 服务没起来就开窗只会开出一个错误页/白屏，所以宁可不开。
  let reachable = false;
  for (let i = 0; i < 3 && !reachable; i++) {
    try {
      const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
      reachable = r.ok;
    } catch {
      /* 下一轮再试 */
    }
    if (!reachable) await new Promise((r) => setTimeout(r, 400));
  }
  if (!reachable) {
    console.log('');
    console.log(`  [!] 自检失败：${url} 暂时访问不了，所以没有打开窗口（避免白屏）。`);
    console.log('      请稍等几秒后重新双击。');
    console.log('');
    return;
  }

  const steps = [
    // 首选普通浏览器窗口：用户手动打开 Edge 能正常显示，这条路径最可靠。
    { label: '浏览器普通窗口', run: () => openNormalWindow(url) },
    { label: '系统默认浏览器', run: () => launchSystemBrowser(url) },
    { label: '资源管理器', run: () => launchDetached('explorer.exe', [url]) }
  ];

  let idx = 0;
  let settled = false;

  const finish = (ok) => {
    if (settled) return;
    settled = true;
    if (ok) {
      console.log('  ✓ 界面已加载');
    } else {
      console.log('');
      console.log('  [!] 试了三种方式都没能把窗口拉起来。');
      console.log(`      请手动打开浏览器，访问：${url}`);
      console.log('      服务本身是正常的（上面那行地址能直接访问）。');
    }
    console.log('');
  };

  // 让控制台先画完，新窗口才会盖在上面而不是被压在背后
  await new Promise((r) => setTimeout(r, 500));

  // 基线：只认「本次开窗之后」产生的新请求，历史标记不算数
  const baseline = readUiHit();
  const loaded = () => readUiHit() > baseline;

  const step = async () => {
    if (settled) return;
    if (loaded()) return finish(true);
    if (idx >= steps.length) return finish(false);

    const s = steps[idx++];
    console.log(`  尝试打开（${s.label}）…`);
    try {
      await s.run();
    } catch {
      /* 换下一种 */
    }
    setTimeout(step, loaded() ? 0 : 4000);
  };

  step();
}

const server = app.listen(PORT, HOST, () => {
  const shown = PUBLIC_BIND ? `http://${HOST}:${PORT}` : LOCAL_URL;
  console.log('');
  console.log('  小老虎studio 已启动');
  console.log(`  → ${shown}`);
  console.log(`  画师库 ${ARTISTS.length} 位 · 图片目录 ${IMG_DIR}`);
  console.log('');
  if (activeBackend() === 'novelai' && !cfg.apiKey.trim()) {
    console.log('  [!] 还没配置 API Key，进页面右上角"设置"填 pst- 开头的 Persistent Token');
  }
  if (!cfg.llm.enabled) {
    console.log('  [!] AI 编排未开启：设置里填 Qwen 的接口地址和模型名即可自动搭配画师串');
  }
  console.log('');
  console.log(`  API 令牌：${cfg.apiToken}`);
  console.log('  （调用 /api/v1/* 时放到请求头 Authorization: Bearer <令牌>）');
  console.log('');
  if (PUBLIC_BIND) {
    console.log('  [!] 正在对外监听：所有接口都需要令牌，请勿把令牌公开。');
    console.log('');
  }
  console.log('  用完直接关掉这个窗口即可停止服务。');
  console.log('');

  // 已经有窗口开着就不再开新的，避免任务栏堆一排重复窗口
  if (appWindowAlive()) {
    console.log('  界面窗口已在运行，这次不重复打开');
  } else {
    openUi(LOCAL_URL);
  }

  // 重启后把上次没跑完的队列接着跑
  if (jobs.some((j) => j.status === 'queued')) runWorker();
});

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    // 端口被占：先确认占用者到底是不是我们自己。
    // 如果是别的程序（或者上一个实例正在退出），直接开窗口只会得到一片白屏。
    let alive = false;
    try {
      const r = await fetch(`${LOCAL_URL}/api/health`, { signal: AbortSignal.timeout(2500) });
      const j = await r.json();
      alive = r.ok && j && j.up === true;
    } catch {
      alive = false;
    }

    if (!alive) {
      console.log('');
      console.log(`  [!] 端口 ${PORT} 被占用，但占用的不是本服务（或旧实例正在退出）。`);
      console.log('      没有打开窗口，避免看到一片空白。');
      console.log('      请关掉占用该端口的程序，或等几秒后重新双击。');
      console.log('');
      setTimeout(() => process.exit(1), 6000);
      return;
    }

    console.log('');
    console.log(`  服务已经在运行（端口 ${PORT}）：${LOCAL_URL}`);

    // 防止重复双击堆窗口：最近 60 秒内界面被加载过，就说明窗口还在用，不再开新的。
    // ui-hit 是首页每次被请求时落盘的时间戳，正好可以当"界面是否还活着"的信号。
    const lastHit = readUiHit();
    if (lastHit && Date.now() - lastHit < 60000) {
      console.log('  界面窗口已经开着，这次不重复打开新窗口。');
      console.log('  （如果界面窗口被关掉了，关掉后台的 nai-studio.exe 再双击即可）');
      console.log('');
      setTimeout(() => process.exit(0), 2000);
      return;
    }

    console.log('  界面窗口没在近期加载过，正在重新打开…');
    console.log('  （此窗口会在几秒后自动关闭，请到界面窗口里操作）');
    console.log('');

    // 关键修复：改用普通浏览器窗口（不是 --app 独立窗口），因为 app 窗口
    // 在部分机器上首帧必白屏。普通窗口有地址栏/错误页，且和手动打开Edge一致。
    // 同时验证首页有没有真的被请求，失败就换系统默认浏览器，不再卡在白屏上。
    const baseline = readUiHit();
    openNormalWindow(LOCAL_URL).then((r) => {
      // 给窗口最多 6 秒加载；期间只要首页被请求就算成功。
      const check = (left) => {
        if (readUiHit() > baseline) return;
        if (left <= 0) {
          console.log('  [!] 浏览器窗口未加载出页面，改用系统默认浏览器…');
          launchSystemBrowser(LOCAL_URL);
          return;
        }
        setTimeout(() => check(left - 500), 500);
      };
      if (!r.ok) {
        console.log('  [!] 浏览器窗口启动失败，改用系统默认浏览器…');
        launchSystemBrowser(LOCAL_URL);
      } else {
        check(6000);
      }
    });
    // 留够降级时间再退出，否则降级命令还没发出进程就没了
    setTimeout(() => process.exit(0), 14000);
    return;
  }
  console.error('启动失败：', err.message);
  process.exit(1);
});
