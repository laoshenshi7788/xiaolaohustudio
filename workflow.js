/**
 * 提示词工作流（Prompt Chaining）· 桌面端
 *
 * 核心思路：不让模型「自由发挥」，而是把「一句话 → 提示词」拆成固定的几步，
 * 每步只做一件事、只输出一小段 JSON，程序负责校验和拼接。
 *
 * 为什么这样更快更准：
 *   1. 每步的指令极短，模型没有空间跑偏
 *   2. 关掉思维链（reasoning_effort: none），直接给答案
 *   3. temperature = 0，同样的输入几乎总是同样的输出
 *   4. 每步都有规则兜底，模型不可用也能走完
 *
 * 第 5 步（拼接）是纯代码，不消耗任何模型调用。
 *
 * 规则本体在 workflow-core.js：桌面版和网页版共用同一份常量与拼接逻辑，
 * 这样 exe 和网页出来的提示词规模不会再各走一套。
 */

const CORE = require('./workflow-core');
const { qualityOf, negativeOf, normalizeModel } = require('./quality-presets');

const {
  MODES,
  NAI_LEARNED,
  CAMERA,
  LIGHTING,
  COMPOSITION,
  NEGATIVE_POOL,
  DIMENSIONS,
  asArray,
  clean,
  retrieveTags,
  parseTagList,
  buildVocabSet,
  markAdultTags,
  adultEnabled,
  validateTags,
  candidatesByDimension,
  dropConflicts,
  fillByDimension
} = CORE;

module.exports = function registerWorkflow(app, ctx) {
  const { cfg = {}, undiciFetch, RECIPES = [] } = ctx;
  // 不依赖外部传入（SEA 打包后变量名会被重写），自己兜底
  const ok = typeof ctx.ok === 'function' ? ctx.ok : (res, data) => res.json({ ok: true, ...data });
  const bad =
    typeof ctx.bad === 'function'
      ? ctx.bad
      : (res, code, msg) => res.status(code || 400).json({ ok: false, message: msg || '请求失败' });

  const fs = require('fs');
  const path = require('path');
  const DATA_DIR = ctx.DATA_DIR || path.join(process.cwd(), 'data');

  /* ---------------- 词库（工作流的地基） ---------------- */

  let VOCAB = null;
  let ADULT_NAMES = null;
  let TAGMETA = null;

  /** Danbooru 别名 / 蕴含表（scripts/fetch-danbooru-meta.js 生成），没有就空着 */
  function tagMeta() {
    if (TAGMETA) return TAGMETA;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vocab', 'tagmeta.json'), 'utf8'));
      TAGMETA = { aliases: j.aliases || {}, implications: j.implications || {} };
    } catch (e) {
      TAGMETA = { aliases: {}, implications: {} };
    }
    return TAGMETA;
  }

  /** 成人词名单（data/vocab/adult.json 的 allowed），读不到就当空名单 */
  function adultNames() {
    if (ADULT_NAMES) return ADULT_NAMES;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vocab', 'adult.json'), 'utf8'));
      ADULT_NAMES = new Set(j.allowed || []);
    } catch (e) {
      ADULT_NAMES = new Set();
    }
    return ADULT_NAMES;
  }

  /** tag 是否属于成人词（下划线/空格两种写法都认），给权重块脚手架过滤用 */
  function isAdultTag(t) {
    const set = adultNames();
    if (!set.size) return false;
    const n = String(t || '').trim().toLowerCase();
    return set.has(n.replace(/\s+/g, '_')) || set.has(n.replace(/_/g, ' '));
  }

  function loadVocab() {
    if (VOCAB) return VOCAB;
    try {
      VOCAB = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vocab', 'danbooru.json'), 'utf8'));
      if (!Array.isArray(VOCAB)) VOCAB = [];
    } catch (e) {
      VOCAB = [];
    }
    // 成人词名单：给词库打标记，检索/候选/补齐靠这个标记放行
    if (VOCAB.length && adultNames().size) markAdultTags(VOCAB, adultNames());
    return VOCAB;
  }

  let VOCAB_SET = null;
  function vocabSet() {
    if (!VOCAB_SET) VOCAB_SET = buildVocabSet(loadVocab());
    return VOCAB_SET;
  }

  /** 快速模式：配了打标模型时，镜头/光线/构图和负面词就不要再调通用模型了（占 10s+ 且收益很小） */
  function fastDetails() {
    const v = cfg.llm && cfg.llm.fastDetails;
    if (v !== undefined) return !!v;
    return !!taggerModel();
  }

  /** 严格候选约束：默认开。开了之后模型只能从候选里挑词，候选外的写法一律丢弃并回报 */
  function strictCandidates() {
    const v = cfg.llm && cfg.llm.strictCandidates;
    return v === undefined ? true : !!v;
  }

  /** 检索交给共享内核，桌面端只负责同步读词库；adultOnly = NSFW 模式，只放成人词 */
  function retrieve(idea, limit, adult, adultOnly) {
    return retrieveTags(idea, loadVocab(), limit, { adult: !!adult, adultOnly: !!adultOnly });
  }

  /** auto/on/off → 本次是否启用成人维度；NSFW 模式无条件启用 */
  function wantAdult(mode, idea) {
    const m = MODES[String(mode || '')];
    if (m && m.adultOnly) return true;
    return adultEnabled(mode, idea, loadVocab());
  }

  /* ---------------- LLM 调用 ---------------- */

  const fetchIt = undiciFetch || globalThis.fetch;
  const TIMEOUT_LOCAL = 90000;   // 本机 12B 模型单次要 40s+，给足时间
  const TIMEOUT_REMOTE = 45000;

  function baseUrl() {
    const u = (cfg.llm && cfg.llm.baseUrl) || 'http://localhost:1235/v1';
    return String(u).replace(/\/+$/, '');
  }

  function modelName() {
    return (cfg.llm && cfg.llm.model) || 'gemma4-12b-qat-uncensored-hauhaucs-balanced';
  }

  /**
   * 专用打标模型（可选）。BooruNL-0.8B 这类模型只要一句「描述」就吐 tag，
   * 比让 12B 通用模型按 JSON 作答快一个数量级，也更容易出干净结果。
   * 配置：llm.taggerModel（模型名）+ llm.taggerBaseUrl（默认同 llm.baseUrl）
   */
  function taggerModel() {
    return String((cfg.llm && cfg.llm.taggerModel) || '').trim();
  }
  function taggerBase() {
    const u = (cfg.llm && cfg.llm.taggerBaseUrl) || baseUrl();
    return String(u).replace(/\/+$/, '');
  }

  function isLocal(url) {
    try {
      const h = new URL(url).hostname;
      return h === 'localhost' || h === '127.0.0.1' || h === '::1';
    } catch {
      return true;
    }
  }

  async function doFetch(url, opts) {
    // 本机模型必须直连，否则会被全局代理挡掉
    if (isLocal(url)) {
      const undici = require('undici');
      const Agent = undici.Agent;
      return fetchIt(url, { ...opts, dispatcher: Agent ? new Agent({ connect: { timeout: 15000 } }) : undefined });
    }
    return fetchIt(url, opts);
  }

  /**
   * 调一次模型，要求返回 JSON。
   *
   * 针对本地推理模型（gemma4 / qwen3.5 等）和网页版保持同一套降级顺序：
   *   1. 第一发先带 reasoning_effort:'none'——不关思考会把 max_tokens 烧在
   *      reasoning_content 上，content 直接是空的
   *   2. 本地接口多半不认 response_format:json_object（传了直接 400），
   *      所以本机只发「关思考」和「裸请求」两发，远端才加 json_object
   *   3. content 为空时回捞 reasoning_content（部分推理模型把 JSON 写在那儿）
   */
  /** 重试配置：次数 / 退避起点 / 总时限 */
  function llmRetryCfg() {
    const c = (cfg && cfg.llm) || {};
    return {
      tries: Math.max(1, Math.min(6, Number(c.retryTries) || 3)),
      delay: Math.max(200, Math.min(10000, Number(c.retryDelayMs) || 1200)),
      deadline: Math.max(5000, Math.min(600000, Number(c.retryDeadlineMs) || 180000))
    };
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * 带重试的模型调用：1.2s → 2.4s → 4.8s 退避，次数或总时限任一到达就停，
   * 错误信息里带上重试次数和耗时，方便判断是模型挂了还是本来就慢。
   */
  async function llmJSON(system, user, maxTokens = 320) {
    const r = llmRetryCfg();
    const started = Date.now();
    let lastErr = null;
    for (let attempt = 1; attempt <= r.tries; attempt++) {
      try {
        return await llmJSONOnce(system, user, maxTokens);
      } catch (e) {
        lastErr = e;
        const used = Date.now() - started;
        const backoff = r.delay * Math.pow(2, attempt - 1);
        if (attempt >= r.tries || used + backoff > r.deadline) break;
        console.warn('[workflow] 模型调用失败，' + Math.round(backoff / 1000) + 's 后重试（' + attempt + '/' + r.tries + '）：' + (e && e.message));
        await wait(backoff);
      }
    }
    const err = new Error((lastErr && lastErr.message ? lastErr.message : '模型调用失败') +
      '（已重试 ' + r.tries + ' 次 / ' + Math.round((Date.now() - started) / 1000) + 's）');
    err.attempts = r.tries;
    throw err;
  }

  async function llmJSONOnce(system, user, maxTokens = 320) {
    const base = baseUrl();
    const url = `${base}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.llm && cfg.llm.apiKey) headers.Authorization = `Bearer ${cfg.llm.apiKey}`;

    const body = {
      model: modelName(),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0,
      top_p: 0.9,
      max_tokens: maxTokens,
      stream: false
    };

    const local = isLocal(base);
    // 结构化输出：Ollama / 新版 llama.cpp 支持 response_format: json_schema，
    // 能显著减少「模型不吐 JSON」的失败。默认对 Ollama 端口自动启用，
    // 也可以用 cfg.llm.structured = true/false 强制。
    const structuredWanted = cfg.llm && typeof cfg.llm.structured === 'boolean'
      ? cfg.llm.structured
      : /:(11434)\b/.test(base);
    const schemaVariant = structuredWanted
      ? [{
          ...body,
          reasoning_effort: 'none',
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'tags',
              strict: true,
              schema: {
                type: 'object',
                properties: { tags: { type: 'array', items: { type: 'string' } } },
                required: ['tags'],
                additionalProperties: false
              }
            }
          }
        }]
      : [];
    const variants = local
      ? [...schemaVariant, { ...body, reasoning_effort: 'none' }, { ...body }]
      : [
          { ...body, reasoning_effort: 'none' },
          { ...body, response_format: { type: 'json_object' }, reasoning_effort: 'none' },
          { ...body }
        ];
    const timeoutMs = local ? TIMEOUT_LOCAL : TIMEOUT_REMOTE;

    let lastErr = null;
    for (const v of variants) {
      try {
        const r = await doFetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(v),
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!r.ok) {
          const t = await r.text().catch(() => '');
          lastErr = new Error(`HTTP ${r.status} ${t.slice(0, 120)}`);
          continue;
        }
        const data = await r.json();
        const msg = data && data.choices && data.choices[0] && data.choices[0].message;
        const text = (msg && (msg.content || msg.reasoning_content)) || '';
        const parsed = parseJSON(text);
        if (parsed) return parsed;
        lastErr = new Error('模型没有返回可解析的 JSON');
      } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
          lastErr = new Error(`模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`);
        } else lastErr = e;
      }
    }
    throw lastErr || new Error('模型调用失败');
  }

  function parseJSON(text) {
    if (!text) return null;
    let s = String(text).trim();
    // 去掉 ```json 围栏
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    // 截取第一个 { 到最后一个 }
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a === -1 || b === -1 || b <= a) return null;
    try {
      return JSON.parse(s.slice(a, b + 1));
    } catch {
      return null;
    }
  }

  /* ---------------- 步骤 1：选配方 ---------------- */

  function scoreRecipes(idea) {
    const text = String(idea || '').toLowerCase();
    const chars = [...new Set(text.replace(/\s+/g, ''))];
    return RECIPES.map((r) => {
      const hay = `${r.name || ''}${r.category || ''}${r.note || ''}`.toLowerCase();
      let score = 0;
      for (const c of chars) if (c && hay.includes(c)) score += 1;
      return { r, score };
    })
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((x) => x.r);
  }

  async function stepPickRecipe(idea) {
    const candidates = scoreRecipes(idea);
    const list = candidates
      .map((r) => `${r.id} | ${r.name} | ${r.category} | ${String(r.note || '').slice(0, 40)}`)
      .join('\n');
    const system = [
      '你是画风分类器：从候选配方里选画风最接近用户描述的一个。',
      '判断依据：看画面题材和画风，不要被「电影感/质感/细节」这类通用形容词带偏。',
      '古风、武侠、水墨题材优先选二次元立绘 / 华丽日系 / 水墨 / 浮世绘；',
      '写实人像才选 3D写实；赛璐璐适合动画平涂。',
      '只输出 JSON：{"recipe_id":"候选里的id","why":"10字内理由"}'
    ].join('\n');
    const user = `用户想要：${idea}\n\n候选配方（id | 名称 | 分类 | 说明）：\n${list}`;

    try {
      const j = await llmJSON(system, user, 160);
      const id = String(j.recipe_id || '').trim();
      const hit = candidates.find((r) => r.id === id) || RECIPES.find((r) => r.id === id);
      if (hit) {
        return {
          data: { recipe_id: hit.id, name: hit.name, category: hit.category, why: String(j.why || '').slice(0, 40) },
          via: 'model'
        };
      }
    } catch (e) {
      /* 落到兜底 */
    }
    const fb = candidates[0] || RECIPES[0] || null;
    return {
      data: fb
        ? { recipe_id: fb.id, name: fb.name, category: fb.category, why: '按关键词匹配' }
        : { recipe_id: '', name: '无可用配方', category: '', why: '配方库为空' },
      via: 'fallback'
    };
  }

  /* ---------------- 步骤 2：抽主体 ---------------- */

  /**
   * 用打标模型直接生成 tag：走 /completions（这类模型是 base 模型 + 固定模板，
   * 走 chat 模板反而会掉质量），prompt 按 BooruNL 的 README 写。
   */
  async function llmTags(idea) {
    const model = taggerModel();
    if (!model) return null;
    const url = taggerBase() + '/completions';
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.llm && cfg.llm.apiKey) headers.Authorization = `Bearer ${cfg.llm.apiKey}`;
    const body = {
      model,
      // 实测（BooruNL-0.8B）：给维度提示能让 tag 数从 10 涨到 16-24，中文描述尤其明显
      prompt: `### Input:\nTag this prompt covering subject, hair, eyes, expression, clothing, pose, background, details: ${idea}\n### Tags:\n`,
      max_tokens: 384,
      temperature: 0.05,
      top_p: 0.9,
      repeat_penalty: 1.0,
      stream: false
    };
    const r = await doFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_LOCAL)
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error(`打标模型 HTTP ${r.status} ${t.slice(0, 120)}`);
    }
    const data = await r.json();
    const text = (data && data.choices && data.choices[0] && (data.choices[0].text || '')) || '';
    const tags = parseTagList(text);
    return tags.length ? tags : null;
  }

  async function stepExtractSubject(idea, mode = 'strict', adult = false) {
    const m = MODES[mode] || MODES.strict;
    // 先从词库检索候选，再让模型从中挑选——模型没有创作权，只有选择权
    let cands = [];
    try {
      cands = retrieve(idea, m.limit, adult, !!m.adultOnly);
    } catch (e) {
      /* 词库没加载就走兜底 */
    }
    if (!cands.length) {
      return { data: { tags: ['best quality', 'highly detailed'], candidates: [], source: 'empty', mode }, via: 'fallback' };
    }

    const brief = cands.slice(0, 32).map((v) => ({ n: v.n, t: v.t }));

    // 配了打标模型就走它：描述直接变 tag 列表，程序只做词库校验和维度补齐
    if (taggerModel()) {
      try {
        const tagged = await llmTags(idea);
        if (tagged && tagged.length) {
          const allowed = new Set(cands.map((v) => v.n));
          const vocabOk = new Set(loadVocab().map((v) => v.n));
          const adultSet = adultNames();
          const aliasMap = tagMeta().aliases;
          const strict = strictCandidates();
          const droppedTags = [];
          const outOfCands = [];
          // 别名先归一，再按严格/宽松两种口径过滤
          let tags = tagged
            .map((t) => aliasMap[t] || t)
            .filter((t) => {
              if (adultSet.has(t) && !adult) return false;
              if (strict) {
                if (!allowed.has(t)) {
                  if (outOfCands.length < 10) outOfCands.push(t);
                  return false;
                }
                return true;
              }
              const keep = allowed.has(t) || vocabOk.has(t);
              if (!keep && droppedTags.length < 10) droppedTags.push(t);
              return keep;
            });
          tags = dropConflicts(tags);
          tags = fillByDimension(tags, cands, m);
          tags = dropConflicts(tags).slice(0, m.max);
          if (tags.length) {
            return {
              data: {
                tags, candidates: brief, source: 'tagger', mode, tagged: tagged.length,
                filled: tags.length, strict,
                dropped: droppedTags.length, droppedTags,
                outOfCandidates: outOfCands.length, outOfCandidatesSample: outOfCands.slice(0, 8)
              },
              via: 'model'
            };
          }
        }
      } catch (e) {
        // 打标模型挂了就退回原来的 chat 挑选路径（排查时设 NAI_WF_DEBUG=1 看原因）
        if (process.env.NAI_WF_DEBUG) console.error('[tagger] 失败：', e && e.message);
      }
    }

    const groups = candidatesByDimension(cands);
    // 每维度只展示 12 个候选：够挑即可，太长会把小模型的 max_tokens 烧在重复 token 上
    const list = DIMENSIONS
      .map((d) => `【${d.label}】${(groups[d.key] || []).slice(0, 12).map((v) => `${v.n}(${v.t})`).join(' ')}`)
      .filter((s) => !s.endsWith('】'))
      .join('\n');
    // 模型只挑 12-16 个核心 tag，其余数量由程序按维度补齐（本地小模型吐 30+ tag 容易超时/截断）
    const coreMax = Math.min(m.max, 16);
    const coreMin = Math.min(m.min, 12);
    const system = [
      '你是 Danbooru 标注员，为描述挑选 tag，产出 NovelAI 风格的提示词。',
      `本次模式——${m.hint}`,
      `挑 ${coreMin}-${coreMax} 个最贴切的核心 tag；程序会按维度补到约 ${NAI_LEARNED.tags.typical} 个 tag / ${NAI_LEARNED.tokens.typical} token。`,
      '按维度覆盖：主体、发型发色、眼睛、表情、服装、姿势动作、背景场景——每个维度都选一两个，不要只堆同一类。',
      m.adultOnly
        ? '本次是 NSFW 模式：候选里只有【成人】维度的词，全部从这里挑，普通题材的装饰词不要用。'
        : adult ? '本次允许成人向 tag：候选里的【成人】维度按画面需要挑选，和其他维度同等对待。' : '',
      '规则：',
      '1. 必须从「候选」里原样复制 tag，这些是确认存在的。',
      '2. 描述里提到的优先选；描述没写的维度（如发色、眼睛、服装），按画面合理补上。',
      strictCandidates() ? '3. 只能从上面的候选里原样复制；候选里没有的概念宁可不写，不要自己拼英文词。' : '3. 只输出 tag 名，不要句子、不要解释、不要中文、不要编号。',
      strictCandidates() ? '4. 数量宁少勿多：覆盖住画面就停，不要用近义词凑数。' : '',
      '只输出 JSON：{"tags":["tag1","tag2",...]}'
    ].filter(Boolean).join('\n');
    const user = `描述：${idea}\n\n候选（按维度，tag(中文)）：\n${list}`;

    try {
      const j = await llmJSON(system, user, Math.ceil(coreMax * 12) + 180);
      const allowed = new Set(cands.map((v) => v.n));
      const aliasMap = tagMeta().aliases;
      const strict = strictCandidates();
      const picked = asArray(j.tags).map(clean).filter(Boolean);
      // 先过别名：longhair → long_hair，再判断在不在候选里
      const normalizedPicked = picked.map((t) => aliasMap[t.replace(/\s+/g, '_')] || t).filter(Boolean);
      const fromCands = normalizedPicked.filter((t) => allowed.has(t));
      const extra = strict ? [] : validateTags(normalizedPicked.filter((t) => !allowed.has(t)), vocabSet());
      const outOfCands = strict ? normalizedPicked.filter((t) => !allowed.has(t)) : [];
      let tags = [...new Set([...fromCands, ...extra])];
      // 先过滤冲突再补，补进来的可能又冲突，最后再过滤一次
      tags = dropConflicts(tags);
      const beforeFill = tags.length;
      tags = fillByDimension(tags, cands, m);
      tags = dropConflicts(tags).slice(0, m.max);
      if (tags.length) {
        return {
          data: {
            tags, candidates: brief, source: 'vocab', mode, added: extra.length,
            filled: tags.length - beforeFill,
            dropped: Math.max(0, normalizedPicked.length - (fromCands.length + extra.length)),
            outOfCandidates: outOfCands.length,
            outOfCandidatesSample: outOfCands.slice(0, 8),
            strict
          },
          via: 'model'
        };
      }
    } catch (e) {
      /* 落到兜底 */
    }
    // 兜底也按维度均衡挑，别直接 slice 词库前 N 个（会混入 6+girls 之类弱匹配）
    const tags = fillByDimension([], cands, m);
    return {
      data: { tags: dropConflicts(tags).slice(0, m.max), candidates: brief, source: 'vocab', mode },
      via: 'fallback'
    };
  }

  /* ---------------- 步骤 3：镜头 / 光线 / 构图 ---------------- */

  async function stepFillDetails(tags, idea, mode = 'strict') {
    // 快速模式：按描述稳定地挑一组镜头/光线/构图，不调模型
    if (fastDetails()) {
      const seed = [...String(idea || '')].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 100000, 7);
      const pick = (pool, off) => pool[(seed + off) % pool.length];
      return {
        data: {
          camera: pick(CAMERA, 0),
          lighting: mode === 'strict' ? pick(['soft lighting', 'studio lighting'], 1) : pick(LIGHTING, 1),
          composition: pick(COMPOSITION, 2)
        },
        via: 'rule'
      };
    }
    const system = [
      '你是摄影指导，只做一件事：从给定选项里各选一个。',
      `镜头可选：${CAMERA.join(' / ')}`,
      `光线可选：${LIGHTING.join(' / ')}`,
      `构图可选：${COMPOSITION.join(' / ')}`,
      '必须从选项里原样选，不能自创。',
      mode === 'strict' ? '严格贴合描述：描述里没提到的，选最中性、最不抢戏的选项。' : '可以选最有氛围感的组合。',
      '只输出 JSON：{"camera":"...","lighting":"...","composition":"..."}'
    ].join('\n');

    try {
      const j = await llmJSON(system, `画面：${idea}\n已有tag：${tags.join(', ')}`, 120);
      const pick = (val, pool, def) => {
        const v = clean(val);
        return pool.find((p) => p === v) || pool.find((p) => v && p.includes(v)) || def;
      };
      return {
        data: {
          camera: pick(j.camera, CAMERA, 'upper body'),
          lighting: pick(j.lighting, LIGHTING, 'soft lighting'),
          composition: pick(j.composition, COMPOSITION, 'portrait')
        },
        via: 'model'
      };
    } catch (e) {
      return { data: { camera: 'upper body', lighting: 'soft lighting', composition: 'portrait' }, via: 'fallback' };
    }
  }

  /* ---------------- 步骤 4：负面词 ---------------- */

  async function stepNegatives(tags, idea, mode, model) {
    // 基础负面词用官方按模型调好的那一套（比通用池靠谱），再让模型从补充池里挑场景相关的几条
    const mdl = normalizeModel(model);
    if (fastDetails()) {
      // 快速模式：直接用官方 heavy 负面词，不再为挑 3-6 个词付一次模型往返
      const baseFast = String(negativeOf(mdl, 'heavy') || '').split(',').map((x) => x.trim()).filter(Boolean);
      return { data: { negative: baseFast, model: mdl, base: baseFast }, via: 'preset' };
    }
    const base = String(negativeOf(mdl, 'heavy') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const system = [
      '你是质检员，只做一件事：从词池里挑出这个画面最该排除的。',
      `词池：${NEGATIVE_POOL.join(', ')}`,
      '必须从池里原样选，不要新增。挑 3-6 个。',
      '只输出 JSON：{"negative":["lowres","bad hands"]}'
    ].join('\n');

    try {
      const j = await llmJSON(system, `画面：${idea}\n已有tag：${tags.join(', ')}`, 180);
      const extra = asArray(j.negative)
        .map(clean)
        .filter((t) => NEGATIVE_POOL.includes(t));
      return {
        data: { negative: [...new Set([...base, ...extra])], model: mdl, base },
        via: extra.length ? 'model' : 'preset'
      };
    } catch (e) {
      return { data: { negative: base, model: mdl, base }, via: 'preset' };
    }
  }

  /* ---------------- 步骤 5：拼接（共享内核，纯本地） ---------------- */

  function stepAssemble(b, idea) {
    const mdl = normalizeModel(b.model);
    const recipe = RECIPES.find((r) => r.id === b.recipeId) || null;
    const adult = wantAdult(b.adult, idea);
    return CORE.assemble({
      tags: b.tags,
      recipe,
      model: mdl,
      tokenMin: b.tokenMin,
      tokenMax: b.tokenMax,
      mode: b.mode,
      idea,
      adult,
      isAdultTag,
      aliases: tagMeta().aliases,
      implications: tagMeta().implications,
      camera: b.camera,
      lighting: b.lighting,
      composition: b.composition,
      negative: b.negative,
      retrieve
    });
  }

  /* ---------------- 路由 ---------------- */

  app.post('/api/workflow/step', async (req, res) => {
    const b = req.body || {};
    const step = String(b.step || '');
    const idea = String(b.idea || '').slice(0, 800);
    const mode = MODES[String(b.mode || '')] ? String(b.mode) : 'strict';
    const adultMode = ['auto', 'on', 'off'].includes(String(b.adult || '')) ? String(b.adult) : 'auto';
    const adult = (MODES[mode] && MODES[mode].adultOnly) ? true : wantAdult(adultMode, idea);
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 60);

    try {
      if (step === 'assemble') {
        // 纯本地拼接，不调模型
        const out = stepAssemble({ ...b, adult: adultMode }, idea);
        return ok(res, { ...out, adult });
      }
      let out;
      if (step === 'pick_recipe') out = await stepPickRecipe(idea);
      else if (step === 'extract_subject') out = await stepExtractSubject(idea, mode, adult);
      else if (step === 'fill_details') out = await stepFillDetails(tags, idea, mode);
      else if (step === 'negatives') out = await stepNegatives(tags, idea, mode, b.model);
      else return bad(res, 400, `未知步骤：${step}`);
      ok(res, { ...out.data, via: out.via, adult });
    } catch (e) {
      bad(res, 500, e.message);
    }
  });

  app.get('/api/workflow/options', (req, res) => {
    ok(res, {
      camera: CAMERA,
      lighting: LIGHTING,
      composition: COMPOSITION,
      negatives: NEGATIVE_POOL,
      modes: Object.keys(MODES).map((k) => ({ key: k, ...MODES[k] })),
      token: {
        min: 32,
        max: 512,
        defaultMin: NAI_LEARNED.tokens.min,
        defaultMax: NAI_LEARNED.tokens.max,
        note: '从 22 张 NovelAI 原图学到：常规约 240-260 token / 90-100 tag（V4.5 中位 252，V5 中位 237）。上限 512，为近似估算。'
      },
      learned: NAI_LEARNED,
      adult: {
        default: 'auto',
        modes: [
          { key: 'auto', label: '跟随描述' },
          { key: 'on', label: '总是启用' },
          { key: 'off', label: '关闭' }
        ],
        note: '成人词名单见 data/vocab/adult.json（已排除未成年/强迫/近亲/猎奇）；开关只决定成人维度参不参与，其他规则不变。'
      },
      steps: [
        { key: 'pick_recipe', label: '选画风配方' },
        { key: 'extract_subject', label: '抽主体 tag' },
        { key: 'fill_details', label: '定镜头光线' },
        { key: 'negatives', label: '配负面词' },
        { key: 'assemble', label: '拼接成提示词' }
      ]
    });
  });
};
