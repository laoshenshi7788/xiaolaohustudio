'use strict';

/**
 * 对话式 AI 助手（小老虎studio）
 *
 *   POST /api/agent/chat     转发到本机/远程 OpenAI 兼容接口，带工具定义
 *   GET  /api/agent/models   可用模型列表
 *   GET  /api/agent/tags     danbooru 词库搜索（服务端内存缓存）
 *
 * 工具分两类：
 *   只读（search_tags / search_recipes / get_queue）在服务端直接执行，
 *   结果作为 role:"tool" 追加后再次请求模型（最多 3 轮）；
 *   动作类（改提示词 / 改参数 / 出图）原样返回给前端，由主界面执行，
 *   前端执行完再把 tool 结果回传，形成闭环。
 *
 * 本机地址（127.0.0.1 / localhost）一律显式绕过代理，避免代理软件劫走本机请求。
 */

const fs = require('fs');
const path = require('path');

const MODEL_CHOICES = ['nai-diffusion-4-5-full', 'nai-diffusion-5-full'];
const SIZE_CHOICES = ['832x1216', '1216x832', '1024x1024'];
const COUNT_CHOICES = [1, 2, 3, 4, 6, 10, 20];
const MAX_ROUNDS = 3;
const MAX_HISTORY = 40;
const LLM_TIMEOUT = 90000;
const LOCAL_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const READONLY = new Set(['search_tags', 'search_recipes', 'get_queue']);

const SYSTEM_PROMPT = `你是「小老虎studio」的出图助手，帮用户用 NovelAI 生成图片。全程用简体中文回答，简短、具体，不说客套话。

你的能力来自工具：
- 改主体提示词、负面提示词、画师串；
- 套用成品配方（画师串配好的风格串）；
- 改模型 / 尺寸 / 步数 / CFG / 种子；
- 搜 danbooru 词库、搜配方、看队列；
- 提交出图任务。

工作规矩：
1. 用户说「画一个 X」这类需求，先把它整理成 danbooru 风格的英文 tag 主体提示词（保留画面关键的姿势、服装、场景、光线、构图），再调用 set_prompt 写进去。不要只回一段话让用户自己填。
2. 写 tag 前如果不确定拼写，先用 search_tags 查词库，不要凭印象编 tag。
3. 提到具体画风、画师、风格串时，先 search_recipes 找配方，再用 pick_recipe 套用。
4. 参数只认这几个值：模型 nai-diffusion-4-5-full（V4.5，画师串手感最熟）或 nai-diffusion-5-full（V5，最强）；尺寸 832x1216（竖）/ 1216x832（横）/ 1024x1024（方）。
5. 出图前必须确认主体提示词不为空。为空就先问用户要画什么，不要直接 generate。
6. 用户说「出图 / 生成 / 来几张」且提示词已就位时，才调用 generate(count)。没明确说要出图就不要自动生成。
7. 一次性把该做的动作都做完再总结。总结只写结果，例如「已设置主体提示词，模型换成 V5，可以出图了」，不要复述参数表。
8. 输入含糊时先问一句最短的澄清问题，不要瞎猜，也不要一次问三个问题。`;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'set_prompt',
      description: '设置主体提示词（画面核心内容，如「雨夜古寺里的女剑客」）。只写主体与画面要素，画风词交给配方。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '主体提示词，逗号分隔的 danbooru 英文 tag，可用少量中文' }
        },
        required: ['prompt'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_negative',
      description: '设置负面提示词（不想要的内容）。用户没提就不要乱改。',
      parameters: {
        type: 'object',
        properties: {
          negative: { type: 'string', description: '负面提示词，逗号分隔' }
        },
        required: ['negative'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_artists',
      description: '设置画师串（如 artist:wlop, artist:bafu）。只有在用户点名画师或画风、且不套配方时才用。',
      parameters: {
        type: 'object',
        properties: {
          artists: { type: 'string', description: '画师串，多个用英文逗号分隔，每项形如 artist:wlop' }
        },
        required: ['artists'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'pick_recipe',
      description: '套用成品配方：整段画师串风格写进风格位，同时覆盖负面词。先用 search_recipes 拿到 recipe_id。',
      parameters: {
        type: 'object',
        properties: {
          recipe_id: { type: 'string', description: '配方 id，来自 search_recipes 的返回结果' }
        },
        required: ['recipe_id'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_recipes',
      description: '按关键词搜索配方（匹配配方名、分类、备注），返回 id / 名称 / 分类 / 画师数。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '关键词，如 厚涂、日系、赛博、3D' }
        },
        required: ['keyword'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_params',
      description: '修改生成参数。model 只支持 nai-diffusion-4-5-full（V4.5）与 nai-diffusion-5-full（V5）；size 只支持 832x1216 / 1216x832 / 1024x1024。',
      parameters: {
        type: 'object',
        properties: {
          model: { type: 'string', enum: MODEL_CHOICES, description: '模型 id' },
          size: { type: 'string', enum: SIZE_CHOICES, description: '尺寸 宽x高' },
          steps: { type: 'integer', minimum: 10, maximum: 50, description: '采样步数，日常 28' },
          guidance: { type: 'number', minimum: 1, maximum: 10, description: 'CFG，日常 5.5' },
          seed: { type: 'integer', minimum: 0, maximum: 4294967295, description: '随机种子，固定可复现' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_tags',
      description: '搜索本地 danbooru 词库（约 4.9 万条），返回英文 tag 名、中文释义与热度。写 tag 前用它确认拼写。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '中文或英文关键词，如 猫耳 / cat ears / 银发' }
        },
        required: ['keyword'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate',
      description: '提交出图任务。只有用户明确要求出图、且主体提示词已经设置时才调用。',
      parameters: {
        type: 'object',
        properties: {
          count: { type: 'integer', enum: COUNT_CHOICES, description: '生成张数，默认 1' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_queue',
      description: '查看当前出图队列：排队数、正在跑的进度、总数、失败数。',
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    }
  }
];

const LABELS = {
  prompt: '主体提示词',
  negative: '负面提示词',
  artists: '画师串',
  style: '风格串（配方）',
  model: '模型',
  size: '尺寸',
  steps: '步数',
  guidance: 'CFG',
  count: '张数'
};

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function normalizeBase(url) {
  let s = String(url || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  s = s.replace(/\/+$/, '').replace(/\/(chat\/completions|completions|models)$/i, '');
  if (!/\/v\d+$/i.test(s)) s += '/v1';
  return s;
}

function clip(value, max = 1400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function textOf(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function pickArg(args, keys) {
  for (const k of keys) {
    const v = args && args[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** 模型偶尔把 arguments 写成对象，统一成字符串，前端好处理 */
function normalizeCalls(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c === 'object')
    .map((c, i) => {
      const fn = c.function || {};
      let args = fn.arguments;
      if (args && typeof args === 'object') args = JSON.stringify(args);
      return {
        id: textOf(c.id) || `call_${Date.now().toString(36)}_${i}`,
        type: 'function',
        function: {
          name: textOf(fn.name),
          arguments: typeof args === 'string' && args.trim() ? args : '{}'
        }
      };
    })
    .filter((c) => c.function.name);
}

/** 只收 OpenAI 协议里认识的字段，顺手砍掉超长历史 */
function sanitizeMessages(raw) {
  const src = Array.isArray(raw) ? raw.slice(-MAX_HISTORY) : [];
  const out = [];
  for (const m of src) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role;
    if (role === 'user' || role === 'assistant') {
      const content = m.content;
      const msg = { role, content: Array.isArray(content) ? content : textOf(content) };
      if (role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        msg.tool_calls = normalizeCalls(m.tool_calls);
      }
      if (!msg.content && !msg.tool_calls) continue;
      out.push(msg);
    } else if (role === 'tool') {
      const id = textOf(m.tool_call_id);
      if (!id) continue;
      out.push({ role: 'tool', tool_call_id: id, content: textOf(m.content).slice(0, 4000) });
    }
  }
  return out;
}

function buildSystemPrompt(context) {
  const c = context && typeof context === 'object' ? context : null;
  if (!c) return SYSTEM_PROMPT;
  const lines = [];
  for (const key of Object.keys(LABELS)) {
    const v = c[key];
    if (v === undefined || v === null || v === '') continue;
    lines.push(`${LABELS[key]}：${textOf(v).slice(0, 400)}`);
  }
  if (!lines.length) return SYSTEM_PROMPT;
  return `${SYSTEM_PROMPT}\n\n【当前表单状态】\n${lines.join('\n')}`;
}

/* ------------------------------------------------------------------ */
/* 注册                                                                */
/* ------------------------------------------------------------------ */

module.exports = function registerAgent(app, ctx) {
  const { cfg = {}, undiciFetch, DATA_DIR, RECIPES = [] } = ctx || {};
  // 不依赖外部传入（SEA 打包后变量名会被重写），自己兜底
  const ok = typeof ctx.ok === 'function' ? ctx.ok : (res, data) => res.json({ ok: true, ...data });
  const bad =
    typeof ctx.bad === 'function'
      ? ctx.bad
      : (res, code, msg) => res.status(code || 400).json({ ok: false, message: msg || '请求失败' });
  const fetchIt = undiciFetch || globalThis.fetch;

  let noProxyAgent = null;
  let proxyAgent = null;
  let proxyKey = '';

  /** 本机直连专用 dispatcher：server.js 可能把全局 dispatcher 设成 EnvHttpProxyAgent，必须显式绕开 */
  function directDispatcher() {
    if (noProxyAgent) return noProxyAgent;
    try {
      const undici = require('undici');
      noProxyAgent = undici.Agent ? new undici.Agent({ connect: { timeout: 15000 } }) : undefined;
    } catch {
      noProxyAgent = undefined;
    }
    return noProxyAgent;
  }

  function proxyDispatcher() {
    const url = String((cfg && cfg.proxy) || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();
    if (!url) return undefined;
    if (proxyAgent && proxyKey === url) return proxyAgent;
    try {
      const undici = require('undici');
      proxyAgent = new undici.ProxyAgent(url);
      proxyKey = url;
      return proxyAgent;
    } catch {
      return undefined;
    }
  }

  /** 无论走不走代理，都保证本机地址直连 */
  async function request(url, opts = {}) {
    const local = LOCAL_RE.test(url);
    const dispatcher = local ? directDispatcher() : proxyDispatcher();
    return fetchIt(url, dispatcher ? { ...opts, dispatcher } : opts);
  }

  /* ---------------- 接口地址与模型 ---------------- */

  const baseCache = { key: '', at: 0, base: '' };
  const modelCache = { key: '', at: 0, list: [] };

  function candidateBases() {
    const list = [];
    const push = (v) => {
      const b = normalizeBase(v);
      if (b && !list.includes(b)) list.push(b);
    };
    push(process.env.NAI_AGENT_LLM_BASE);
    push(cfg && cfg.llm && cfg.llm.baseUrl);
    // 配置里常留着没启动的地址，本机 1235 是这套环境实际在跑的那个
    push('http://127.0.0.1:1235/v1');
    return list;
  }

  async function listModels(base) {
    const now = Date.now();
    if (modelCache.base === base && now - modelCache.at < 60000) return modelCache.list;
    const headers = cfg && cfg.llm && cfg.llm.apiKey ? { Authorization: `Bearer ${cfg.llm.apiKey}` } : {};
    const r = await request(`${base}/models`, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`模型列表返回 HTTP ${r.status}`);
    const data = await r.json();
    const list = (data.data || [])
      .map((x) => x && (x.id || x.name))
      .filter((x) => typeof x === 'string' && x);
    modelCache.list = list;
    modelCache.base = base;
    modelCache.at = now;
    return list;
  }

  /** 依次试候选地址，第一个能拉到模型列表的胜出；全挂就说明连不上 */
  async function resolveBase() {
    const now = Date.now();
    if (baseCache.base && now - baseCache.at < 60000) return baseCache.base;
    const errors = [];
    for (const base of candidateBases()) {
      try {
        await listModels(base);
        baseCache.base = base;
        baseCache.at = now;
        console.log(`[agent] LLM 接口：${base}`);
        return base;
      } catch (e) {
        errors.push(`${base} → ${e.message}`);
      }
    }
    throw new Error(`连不上本机模型接口（${errors.join('；')}）`);
  }

  async function resolveModel(base, wanted) {
    const list = await listModels(base).catch(() => []);
    const prefer = [wanted, cfg && cfg.llm && cfg.llm.model].map(textOf).filter(Boolean);
    for (const p of prefer) {
      if (list.includes(p)) return p;
    }
    const chat = list.find((m) => !/embed|rerank|whisper|tts/i.test(m));
    if (chat) return chat;
    return prefer[0] || '';
  }

  /* ---------------- 词库 ---------------- */

  const vocab = { file: '', list: null, loading: null };

  async function loadVocab() {
    const file = path.join(DATA_DIR, 'vocab', 'danbooru.json');
    if (vocab.list && vocab.file === file) return vocab.list;
    if (vocab.loading && vocab.file === file) return vocab.loading;
    vocab.file = file;
    vocab.loading = (async () => {
      const raw = await fs.promises.readFile(file, 'utf8');
      const arr = JSON.parse(raw);
      const list = Array.isArray(arr) ? arr.filter((x) => x && x.n) : [];
      vocab.list = list;
      vocab.loading = null;
      console.log(`[agent] 词库已加载：${list.length} 条`);
      return list;
    })().catch((e) => {
      vocab.loading = null;
      vocab.list = null;
      throw e;
    });
    return vocab.loading;
  }

  function scanTags(list, keyword, limit) {
    const kws = textOf(keyword).toLowerCase().split(/[\s,，]+/).filter(Boolean);
    const hit = [];
    for (const it of list) {
      const n = String(it.n || '').toLowerCase();
      const t = String(it.t || '');
      if (!kws.length) {
        hit.push(it);
      } else {
        const tl = t.toLowerCase();
        let all = true;
        for (const k of kws) {
          if (!n.includes(k) && !tl.includes(k)) {
            all = false;
            break;
          }
        }
        if (all) hit.push(it);
      }
    }
    hit.sort((a, b) => (b.h || 0) - (a.h || 0));
    return hit.slice(0, limit).map((x) => ({ n: x.n, t: x.t || '' }));
  }

  /* ---------------- 只读工具 ---------------- */

  async function runReadonly(name, args) {
    if (name === 'search_tags') {
      const keyword = pickArg(args, ['keyword', 'q', 'query', 'tag']);
      const list = await loadVocab();
      const items = scanTags(list, keyword, Math.max(1, Math.min(20, Number(args && args.limit) || 15)))
        .map((x) => ({ tag: x.n, cn: x.t }));
      return clip({ keyword, count: items.length, items }, 1600);
    }

    if (name === 'search_recipes') {
      const kw = pickArg(args, ['keyword', 'q', 'query']).toLowerCase();
      const matched = (RECIPES || []).filter((r) => {
        if (!kw) return true;
        const hay = `${r.name || ''} ${r.category || ''} ${r.note || ''}`.toLowerCase();
        return kw.split(/[\s,，]+/).filter(Boolean).every((k) => hay.includes(k));
      });
      const items = matched.slice(0, 10).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        artistCount: Array.isArray(r.artists) ? r.artists.length : 0,
        model: r.model || ''
      }));
      return clip({ keyword: kw, count: matched.length, items }, 1600);
    }

    if (name === 'get_queue') {
      const port = Number(process.env.PORT) || 7788;
      const r = await request(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(8000) });
      const d = await r.json();
      const q = (d && d.queue) || {};
      const jobs = Array.isArray(d && d.jobs) ? d.jobs.slice(-5) : [];
      return clip(
        {
          queued: q.queued || 0,
          running: q.running ? { current: q.running.current, count: q.running.count } : null,
          totalImages: q.total || 0,
          failed: q.failed || 0,
          recent: jobs.map((j) => ({ id: j.id, status: j.status, count: j.count, current: j.current || 0, error: j.error || null }))
        },
        1200
      );
    }

    return clip({ error: `不支持的只读工具 ${name}` });
  }

  /* ---------------- 模型调用 ---------------- */

  async function callChat(base, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg && cfg.llm && cfg.llm.apiKey) headers.Authorization = `Bearer ${cfg.llm.apiKey}`;
    const r = await request(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LLM_TIMEOUT)
    });
    const text = await r.text().catch(() => '');
    if (!r.ok) {
      throw new Error(`模型接口 HTTP ${r.status}：${text.slice(0, 200)}`);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`模型返回的不是 JSON：${text.slice(0, 120)}`);
    }
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    if (!msg) throw new Error('模型返回里没有 message');
    return msg;
  }

  /**
   * 跑一次对话，内部最多 3 轮。
   * 只读工具当场执行；动作类累积起来，最后一次性交回前端。
   */
  async function runChat({ messages, model, context }) {
    const base = await resolveBase();
    const mdl = await resolveModel(base, model);
    if (!mdl) throw new Error('没有可用模型，请先在设置里配置 LLM 接口');

    const msgs = [{ role: 'system', content: buildSystemPrompt(context) }, ...messages];
    const pending = []; // 动作类工具，攒起来最后交给前端
    const notes = []; // 只读工具的查询结果（轮数用尽时当文字返回）

    /** 收尾：待执行动作 + 本轮的动作用同一个 message 返回 */
    const finish = (content, calls) => {
      const all = [...pending];
      for (const c of calls || []) {
        if (!all.some((p) => p.id === c.id)) all.push(c);
      }
      const message = { role: 'assistant', content: textOf(content) };
      if (all.length) message.tool_calls = all;
      return { message, model: mdl, base };
    };

    let last = null;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const msg = await callChat(base, {
        model: mdl,
        messages: msgs,
        tools: TOOLS,
        tool_choice: 'auto',
        temperature: 0.6,
        max_tokens: 800
      });

      const calls = normalizeCalls(msg.tool_calls);
      if (!calls.length) {
        last = { role: 'assistant', content: textOf(msg.content) };
        return finish(msg.content, []);
      }

      const readonly = calls.filter((c) => READONLY.has(c.function.name));
      if (!readonly.length) {
        // 纯动作批：直接交回前端
        last = { role: 'assistant', content: textOf(msg.content), tool_calls: calls };
        return finish(msg.content, calls);
      }

      // 有只读工具：执行后继续问模型
      msgs.push({ role: 'assistant', content: textOf(msg.content), tool_calls: calls });

      for (const c of calls) {
        if (READONLY.has(c.function.name)) {
          let result;
          try {
            result = await runReadonly(c.function.name, safeParse(c.function.arguments));
          } catch (e) {
            result = clip({ error: e.message });
          }
          notes.push(`${c.function.name} → ${result}`);
          msgs.push({ role: 'tool', tool_call_id: c.id, content: result });
        } else {
          if (!pending.some((p) => p.id === c.id)) pending.push(c);
          msgs.push({
            role: 'tool',
            tool_call_id: c.id,
            content: '{"queued":true,"note":"该操作已登记，界面会执行并在下一轮回报结果"}'
          });
        }
      }

      if (round === MAX_ROUNDS - 1) {
        // 轮数用尽：把只读结果写成文字，别让前端拿到执行不了的查询
        const tail = notes.length ? `\n\n（查询结果：${notes.join('；').slice(0, 1200)}）` : '';
        return finish(`${textOf(msg.content)}${tail}`.trim(), []);
      }
    }

    return finish(last && last.content, last && last.tool_calls);
  }

  function safeParse(s) {
    if (s && typeof s === 'object') return s;
    try {
      const v = JSON.parse(textOf(s) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }

  /* ---------------- 路由 ---------------- */

  app.post('/api/agent/chat', async (req, res) => {
    const body = req.body || {};
    const messages = sanitizeMessages(body.messages);
    if (!messages.length) return bad(res, 400, 'messages 不能为空');
    if (!messages.some((m) => m.role === 'user')) return bad(res, 400, '至少要说一句话');

    try {
      const out = await runChat({
        messages,
        model: textOf(body.model),
        context: body.context
      });
      ok(res, { message: out.message, model: out.model });
    } catch (e) {
      console.error('[agent] chat 失败:', e.message);
      bad(res, 502, `模型调用失败：${e.message}`);
    }
  });

  app.get('/api/agent/models', async (req, res) => {
    try {
      const base = await resolveBase();
      const models = await listModels(base);
      ok(res, { models, baseUrl: base, current: textOf(cfg && cfg.llm && cfg.llm.model) });
    } catch (e) {
      // 拉不到不算错误：前端下拉框留空即可
      ok(res, { models: [], baseUrl: '', current: '', error: e.message });
    }
  });

  app.get('/api/agent/tags', async (req, res) => {
    const q = textOf(req.query.q);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
    try {
      const list = await loadVocab();
      const items = scanTags(list, q, limit);
      ok(res, { items, total: items.length, query: q });
    } catch (e) {
      bad(res, 500, `词库读取失败：${e.message}`);
    }
  });

  console.log('[agent] 已注册 /api/agent/chat /api/agent/models /api/agent/tags');
};
