/**
 * shim-workflow.js — 提示词工作流（Prompt Chaining）浏览器版
 *
 * 从桌面版 workflow.js 移植：把「一句话 → 提示词」拆成 5 步，每步只做一件事、
 * 只输出一小段 JSON，程序校验后往下传；模型不可用时用规则兜底，流程照样走完。
 *
 * 与桌面版的差异：
 *   - 配置读 window.SHIM.store('config') 里的 llm（与设置面板同源）
 *   - 词库从 data/vocab/danbooru.json 用真实 fetch 加载（不走 /api 拦截）
 *   - 模型调用统一用 SHIM.realFetch（绕过 /api 拦截，避免命中「暂无实现」）
 *   - 针对本地推理模型（gemma4/qwen3.5 等）优化：优先 reasoning_effort=none，
 *     且 json_object 会被这类接口拒绝，所以「无 response_format」优先，绝不空转 3 次
 *
 * 端点：
 *   POST /api/workflow/step     执行一步
 *   GET  /api/workflow/options  步骤与候选清单
 */
(function () {
  'use strict';
  if (!window.SHIM) {
    console.error('[shim-workflow] 未找到 shim-base.js');
    return;
  }
  if (window.__shimWorkflowLoaded) return;
  window.__shimWorkflowLoaded = true;

  const { ok, bad, store, register, realFetch } = window.SHIM;
  const LIB = window.__libs || {};

  /* ---------------- 规则本体：workflow-core.js（桌面版与网页版共用的唯一一份） ---------------- */

  const CORE = window.XLW_WORKFLOW_CORE;
  if (!CORE) {
    console.error('[shim-workflow] 未找到 workflow-core.js，请在本脚本之前引入');
    return;
  }
  const {
    MODES, NAI_LEARNED, DIMENSIONS, CAMERA, LIGHTING, COMPOSITION, NEGATIVE_POOL,
    asArray, clean, retrieveTags, buildVocabSet, validateTags, candidatesByDimension,
    dropConflicts, fillByDimension, assemble, sanitizeTags, markAdultTags, adultEnabled, parseTagList
  } = CORE;

  /* ---------------- 配置 ---------------- */

  function llmCfg() {
    const c = store.get('config', {}) || {};
    const llm = Object.assign({}, c.llm || {});
    // 默认落到用户本机 1235 端点（与桌面版一致），这样装好就能走工作流
    if (!llm.baseUrl) llm.baseUrl = 'http://localhost:1235/v1';
    return llm;
  }

  function baseUrl(llm) {
    return String(llm.baseUrl || '').replace(/\/+$/, '');
  }

  async function resolveModel(llm, base) {
    if (llm.model && String(llm.model).trim()) return String(llm.model).trim();
    // 没填模型就拉列表，跳过 embedding 类，取第一个能聊天的
    const headers = llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {};
    const r = await (window.cacheDataFetch || realFetch)(`${base}/models`, { headers });
    if (!r.ok) throw new Error(`拉取模型列表失败（HTTP ${r.status}），请在设置里填模型名`);
    const d = await r.json();
    const list = (d.data || []).map((m) => m.id).filter((id) => !/embed|rerank/i.test(id));
    if (!list.length) throw new Error('接口没返回可用模型，请在设置里手动填模型名');
    return list[0];
  }

  function localCorsHint(url) {
    const m = String(url || '').match(/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?/i);
    if (!m) return '';
    const port = m[2] || '';
    if (port === '11434') return 'Ollama 需设置 OLLAMA_ORIGINS=* 并重启';
    if (port === '1234') return 'LM Studio 需开启 Enable CORS';
    if (port === '1235') return '本机小模型接口需允许跨域（该端点的 /v1/* 若未放开 CORS，请改用允许 * 的端口）';
    return '本地服务需允许跨域访问';
  }

  /* ---------------- 模型调用：一次请求拿 JSON ---------------- */

  function parseJSON(text) {
    if (!text) return null;
    let s = String(text).trim();
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a === -1 || b === -1 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  }

  /**
   * 调一次模型，要求返回 JSON。
   *
   * 针对本地推理模型做了优化：
   *   1. 第一发就带 reasoning_effort:'none'——推理模型关掉思考后 1~2 秒就回，
   *      否则会把 max_tokens 全烧在 reasoning_content 上，content 是空的
   *   2. 第一发不带 response_format——gemma4 / qwen3.5 这类接口只认
   *      json_schema / text，传 json_object 直接 400
   *   3. 400 / 空 content 时按序降级，最多 3 次，不再空转
   */
  /** 重试配置：次数 / 退避起点 / 总时限，都能在 settings 里覆盖 */
  function llmRetryCfg() {
    const c = (store.get('config', {}) || {}).llm || {};
    return {
      tries: Math.max(1, Math.min(6, Number(c.retryTries) || 3)),
      delay: Math.max(200, Math.min(10000, Number(c.retryDelayMs) || 1200)),
      deadline: Math.max(5000, Math.min(600000, Number(c.retryDeadlineMs) || 180000))
    };
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * 带重试的模型调用：失败按 1.2s → 2.4s → 4.8s 退避，
   * 次数用完或超过总时限（默认 3 分钟）就抛出最后一次错误，绝不无限重试。
   */
  async function llmJSON(system, user, maxTokens = 320) {
    const cfg2 = llmRetryCfg();
    const started = Date.now();
    let lastErr = null;
    for (let attempt = 1; attempt <= cfg2.tries; attempt++) {
      try {
        return await llmJSONOnce(system, user, maxTokens);
      } catch (e) {
        lastErr = e;
        const used = Date.now() - started;
        const backoff = cfg2.delay * Math.pow(2, attempt - 1);
        if (attempt >= cfg2.tries || used + backoff > cfg2.deadline) break;
        console.warn('[shim-workflow] 模型调用失败，' + Math.round(backoff / 1000) + 's 后重试（' + attempt + '/' + cfg2.tries + '）：' + (e && e.message));
        await wait(backoff);
      }
    }
    const used = Math.round((Date.now() - started) / 1000);
    const err = new Error((lastErr && lastErr.message ? lastErr.message : '模型调用失败') + '（已重试 ' + cfg2.tries + ' 次 / ' + used + 's）');
    err.attempts = cfg2.tries;
    err.elapsedMs = Date.now() - started;
    throw err;
  }

  async function llmJSONOnce(system, user, maxTokens = 320) {
    const llm = llmCfg();
    const base = baseUrl(llm);
    if (!base) throw new Error('未配置 LLM 接口地址');
    const model = await resolveModel(llm, base);
    const url = `${base}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (llm.apiKey) headers.Authorization = `Bearer ${llm.apiKey}`;

    const baseBody = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0,
      top_p: 0.9,
      max_tokens: maxTokens,
      stream: false
    };

    const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(base);
    // 本地 12B 模型单次要 40s+：给 90s 超时，且去掉会被拒的 json_object 变体，
    // 只保留「关思考」和「裸请求」两发，避免慢模型被误判超时后白等两轮。
    const variants = isLocal
      ? [{ ...baseBody, reasoning_effort: 'none' }, { ...baseBody }]
      : [
          { ...baseBody, reasoning_effort: 'none' },
          { ...baseBody, response_format: { type: 'json_object' }, reasoning_effort: 'none' },
          { ...baseBody }
        ];
    const timeoutMs = isLocal ? 90000 : 45000;

    let lastErr = null;
    for (const body of variants) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const r = await (window.cacheDataFetch || realFetch)(url, {
          method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal
        });
        if (!r.ok) {
          const t = await r.text().catch(() => '');
          lastErr = new Error(`HTTP ${r.status} ${t.slice(0, 120)}`);
          continue;
        }
        const data = await r.json();
        const msg = data && data.choices && data.choices[0] && data.choices[0].message;
        // 推理模型可能把 JSON 写在 reasoning_content 里，content 留空
        const text = (msg && msg.content) || (msg && msg.reasoning_content) || '';
        const parsed = parseJSON(text);
        if (parsed) return parsed;
        lastErr = new Error('模型没有返回可解析的 JSON');
      } catch (e) {
        if (e && e.name === 'AbortError') lastErr = new Error(`模型响应超时（${Math.round(timeoutMs / 1000)} 秒）`);
        else if (/Failed to fetch/i.test(String(e && e.message))) {
          lastErr = new Error(`无法连接 ${url}（跨域或被拒绝）。${localCorsHint(url)}`);
        } else lastErr = e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error('模型调用失败');
  }

  /* ---------------- 词库：懒加载 3.2MB danbooru ---------------- */

  let VOCAB = null;
  let VOCAB_LOADING = null;
  let ADULT_SET = new Set();
  let TAGMETA = { aliases: {}, implications: {} };
  /** 成人词名单单独一份，加载失败就只是不开成人维度，不影响其余维度 */
  async function loadAdult(vocab) {
    try {
      const r = await (window.cacheDataFetch || realFetch)('data/vocab/adult.json', { cache: 'force-cache' });
      if (!r.ok) return vocab;
      const j = await r.json();
      ADULT_SET = new Set((j && j.allowed) || []);
      markAdultTags(vocab, ADULT_SET);
      // 别名 / 蕴含表：拿不到就空着，不影响主流程
      try {
        const mr = await (window.cacheDataFetch || realFetch)('data/vocab/tagmeta.json', { cache: 'force-cache' });
        if (mr.ok) {
          const mj = await mr.json();
          TAGMETA = { aliases: mj.aliases || {}, implications: mj.implications || {} };
        }
      } catch (e) { /* 没有就算了 */ }
    } catch (e) {
      /* 没名单就不启用成人维度 */
    }
    return vocab;
  }

  /** tag 是否属于成人词（下划线/空格两种写法都认），给权重块脚手架过滤用 */
  function isAdultTag(t) {
    if (!ADULT_SET.size) return false;
    const n = String(t || '').trim().toLowerCase();
    return ADULT_SET.has(n.replace(/\s+/g, '_')) || ADULT_SET.has(n.replace(/_/g, ' '));
  }
  async function loadVocab() {
    if (VOCAB) return VOCAB;
    if (!VOCAB_LOADING) {
      VOCAB_LOADING = (window.cacheDataFetch || realFetch)('data/vocab/danbooru.json', { cache: 'force-cache' })
        .then((r) => {
          if (!r.ok) throw new Error('词库加载失败：HTTP ' + r.status);
          return r.json();
        })
        .then((items) => {
          VOCAB = Array.isArray(items) ? items : [];
          return loadAdult(VOCAB);
        })
        .catch((e) => { VOCAB_LOADING = null; throw e; });
    }
    return VOCAB_LOADING;
  }


  /* ---------------- 专用打标模型（BooruNL 这类）：描述直接变 tag ---------------- */

  /** 快速模式：配了打标模型时，镜头/负面不再调通用模型 */
  function fastDetails() {
    const c = (store.get('config', {}) || {}).llm || {};
    if (c.fastDetails !== undefined) return !!c.fastDetails;
    return !!taggerModel();
  }

  /** 严格候选约束：默认开，和桌面版同一套语义 */
  function strictCandidates() {
    const c = (store.get('config', {}) || {}).llm || {};
    return c.strictCandidates === undefined ? true : !!c.strictCandidates;
  }

  function taggerModel() {
    const c = (store.get('config', {}) || {}).llm || {};
    return String(c.taggerModel || '').trim();
  }
  function taggerBase() {
    const c = (store.get('config', {}) || {}).llm || {};
    return String(c.taggerBaseUrl || c.baseUrl || 'http://localhost:1234/v1').replace(/\/+$/, '');
  }

  /**
   * 走 /completions（base 模型 + 固定模板，聊天模板反而会掉质量），
   * prompt 按 BooruNL README 的 ### Input / ### Tags 格式。
   */
  async function llmTags(idea) {
    const model = taggerModel();
    if (!model) return null;
    const c = (store.get('config', {}) || {}).llm || {};
    const headers = { 'Content-Type': 'application/json' };
    if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
    const r = await (window.cacheDataFetch || realFetch)(taggerBase() + '/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        // 与桌面版一致：维度提示能显著提高 tag 覆盖（实测 10 → 16-24）
        prompt: `### Input:\nTag this prompt covering subject, hair, eyes, expression, clothing, pose, background, details: ${idea}\n### Tags:\n`,
        max_tokens: 384,
        temperature: 0.05,
        top_p: 0.9,
        repeat_penalty: 1.0,
        stream: false
      })
    });
    if (!r.ok) throw new Error('打标模型 HTTP ' + r.status);
    const d = await r.json();
    const text = (d && d.choices && d.choices[0] && d.choices[0].text) || '';
    const tags = parseTagList(text);
    return tags.length ? tags : null;
  }

  /** 检索交给共享内核：桌面版和网页版用同一份打分规则；adultOnly = NSFW 模式 */
  async function retrieve(idea, limit, adult, adultOnly) {
    return retrieveTags(idea, await loadVocab(), limit, { adult: !!adult, adultOnly: !!adultOnly });
  }

  /** auto/on/off → 本次是否启用成人维度；NSFW 模式无条件启用 */
  async function wantAdult(mode, idea) {
    const m = MODES[String(mode || '')];
    if (m && m.adultOnly) return true;
    return adultEnabled(mode, idea, await loadVocab());
  }

  let VOCAB_SET = null;
  function vocabSet() {
    if (!VOCAB_SET) VOCAB_SET = buildVocabSet(VOCAB || []);
    return VOCAB_SET;
  }
  /* ---------------- 质量预设（来自 lib-bundle） ---------------- */

  const QP = LIB['quality-presets'] || {};
  const qualityOf = QP.qualityOf || (() => 'best quality, amazing quality, very aesthetic');
  const negativeOf = QP.negativeOf || (() => 'lowres, bad anatomy, worst quality, low quality');
  const normalizeModel = QP.normalizeModel || ((m) => String(m || 'nai-diffusion-4-5-full'));

  const RECIPES = (LIB.recipes && LIB.recipes.RECIPES) || [];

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
    } catch { /* 落到兜底 */ }

    const fb = candidates[0] || RECIPES[0] || null;
    return {
      data: fb
        ? { recipe_id: fb.id, name: fb.name, category: fb.category, why: '按关键词匹配' }
        : { recipe_id: '', name: '无可用配方', category: '', why: '配方库为空' },
      via: 'fallback'
    };
  }

  /* ---------------- 步骤 2：抽主体 ---------------- */

  /** 描述里的概念 tag 优先：先把中文翻成 tag，再合并模型挑的、剔除噪声 */
    /** 按 variant 打乱候选顺序，让同一条描述每次挑到的词不完全一样 */
  function variantShuffle(list, variant) {
    var arr = (list || []).slice();
    var seed = (Number(variant) || 0) * 2654435761 % 4294967296;
    for (var i = arr.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      var j = seed % (i + 1);
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }


  async function stepAuthorPrompt(idea, mode, adult, variant) {
    const llm = llmCfg();
    const base = baseUrl(llm);
    if (!base || !llm.enabled) return null;
    const cands = retrieveTags(idea, 400, !!adult, false) || [];
    const groups = candidatesByDimension(cands);
    const lines = Object.keys(groups).map(function (k) {
      return k + ': ' + groups[k].slice(0, 60).map(function (v) { return v.n; }).join(', ');
    }).filter(Boolean);
    const sys = [
      '你是 NovelAI 提示词作者。根据画面描述，从下面的词库里挑词，写一条可直接出图的 Danbooru 风格提示词。',
      '规则：',
      '1) 只能用词库里出现的 tag，不要自造。',
      '2) 主体、发型、发色、眼睛、服装、姿势、背景、氛围各挑 1-3 个，总量 20-40 个 tag。',
      '3) 不要加入描述里没有的人物、道具、天气；不要写多个人物。',
      '4) 不要输出质量词（masterpiece 等由系统拼）。',
      '5) 只输出 JSON：{"tags":["1girl","long_hair"]}',
      '词库候选：'
    ].concat(lines).join('\n');
    try {
      const body = {
        model: llm.model,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: '画面：' + idea }],
        temperature: 0.85, top_p: 0.95, max_tokens: 400, stream: false
      };
      const r = await (window.cacheDataFetch || realFetch)(base + '/chat/completions', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, llm.apiKey ? { Authorization: 'Bearer ' + llm.apiKey } : {}),
        body: JSON.stringify(body)
      });
      if (!r.ok) return null;
      const data = await r.json();
      const msg = data && data.choices && data.choices[0] && data.choices[0].message;
      const text = (msg && (msg.content || msg.reasoning_content)) || '';
      const m = String(text).match(/\{[\s\S]*\}/);
      if (!m) return null;
      const parsed = JSON.parse(m[0]);
      let tags = asArray(parsed.tags).map(function (t) { return String(t).trim().toLowerCase().replace(/\s+/g, '_'); }).filter(Boolean);
      if (!tags.length) return null;
      const vocabSet = buildVocabSet(cands);
      const valid = tags.filter(function (t) { return vocabSet.has(t); });
      const cleaned = sanitizeTags(dropConflicts(valid.length ? valid : tags));
      if (!cleaned.length) return null;
      return { data: { tags: cleaned, source: 'author' }, via: 'model-author' };
    } catch (e) { return null; }
  }

async function stepExtractSubject(idea, mode, adult, variant) {
    const r = await stepExtractSubjectRaw(idea, mode, adult);
    if (r && r.data && r.data.candidates) r.data.candidates = variantShuffle(r.data.candidates, variant);
    const C = (typeof window !== 'undefined' && window.XLW_CONCEPTS) || null;
    if (!C || !r || !r.data) return r;
    const matched = C.matchTags(idea);
    const merged = [];
    matched.forEach((t) => { if (merged.indexOf(t) < 0) merged.push(t); });
    C.filterTags(r.data.tags || [], matched).forEach((t) => { if (merged.indexOf(t) < 0) merged.push(t); });
    return { data: Object.assign({}, r.data, { tags: merged, matched, conceptCount: matched.length }), via: r.via };
  }

async function stepExtractSubjectRaw(idea, mode = 'strict', adult = false) {
    const m = MODES[mode] || MODES.strict;
    let cands = [];
    try { cands = await retrieve(idea, m.limit, adult, !!m.adultOnly); } catch { /* 词库没加载就走兜底 */ }
    if (!cands.length) {
      return { data: { tags: ['best quality', 'highly detailed'], candidates: [], source: 'empty', mode }, via: 'fallback' };
    }

    const brief = cands.slice(0, 32).map((v) => ({ n: v.n, t: v.t }));

    // 配了打标模型就走它：描述直接变 tag 列表，程序只做词库校验、去冲突和维度补齐
    if (taggerModel()) {
      try {
        const tagged = await llmTags(idea);
        if (tagged && tagged.length) {
          const vocab = await loadVocab();
          const vocabOk = new Set(vocab.map((v) => v.n));
          const allowed = new Set(cands.map((v) => v.n));
          const adultSet = new Set(vocab.filter((v) => v.adult).map((v) => v.n));
          const aliasMap = TAGMETA.aliases || {};
          const strict = strictCandidates();
          const droppedTags = [];
          const outOfCands = [];
          // 与桌面版一致：先别名归一，再按严格/宽松两种口径过滤
          let tags = tagged
            .map((t) => aliasMap[t] || t)
            .filter((t) => {
              if (adultSet.has(t) && !adult) return false;
              if (strict) {
                if (!allowed.has(t)) { if (outOfCands.length < 10) outOfCands.push(t); return false; }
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
                tags, candidates: brief, source: 'tagger', mode,
                tagged: tagged.length, filled: tags.length, strict,
                dropped: droppedTags.length, droppedTags,
                outOfCandidates: outOfCands.length, outOfCandidatesSample: outOfCands.slice(0, 8)
              },
              via: 'model'
            };
          }
        }
      } catch (e) {
        /* 打标模型挂了就退回 chat 路径 */
      }
    }

    const groups = candidatesByDimension(cands);
    // 每维度只展示 12 个候选：够挑即可，太长会把小模型的 max_tokens 烧在重复 token 上
    const list = DIMENSIONS
      .map((d) => `【${d.label}】${(groups[d.key] || []).slice(0, 12).map((v) => `${v.n}(${v.t})`).join(' ')}`)
      .filter((s) => !s.endsWith('】'))
      .join('\n');
    // 让模型挑 12-16 个「最贴切的核心 tag」即可，剩余数量由程序按维度补齐。
    // 本地小模型输出 30+ tag 的 JSON 容易超时（45s）或中途截断，核心 tag 短输出更稳。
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
      // 只让模型吐核心 tag（12-16 个），max_tokens 给 400 足够，避免长输出超时
      const j = await llmJSON(system, user, Math.ceil(coreMax * 12) + 180);
      const allowed = new Set(cands.map((v) => v.n));
      const strict = strictCandidates();
      const picked = asArray(j.tags).map(clean).filter(Boolean);
      const normalizedPicked = picked.map((t) => (TAGMETA.aliases ? TAGMETA.aliases[t.replace(/\s+/g, '_')] : t) || t).filter(Boolean);
      const fromCands = normalizedPicked.filter((t) => allowed.has(t));
      const extra = strict ? [] : await validateTags(normalizedPicked.filter((t) => !allowed.has(t)), vocabSet());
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
          dropped: picked.length - tags.length,
          outOfCandidates: outOfCands.length,
          outOfCandidatesSample: outOfCands.slice(0, 8),
          strict
        },
          via: 'model'
        };
      }
    } catch { /* 落到兜底 */ }

    // 兜底也按维度均衡挑，别直接 slice 词库前 N 个（会混入 6+girls 之类弱匹配）
    let tags = fillByDimension([], cands, m);
    return {
      data: { tags: dropConflicts(tags).slice(0, m.max), candidates: brief, source: 'vocab', mode },
      via: 'fallback'
    };
  }

  /* ---------------- 步骤 3：镜头 / 光线 / 构图 ---------------- */

  /** 多张图时把三件套在池子里错开，避免每张都是同一个镜头 */
  function rotatePool(pool, value, variant) {
    const i = pool.indexOf(value);
    if (i < 0) return value;
    return pool[(i + (Math.max(0, Number(variant) || 0) % pool.length)) % pool.length];
  }

  async function stepFillDetails(tags, idea, mode = 'strict', variant = 0) {
    if (fastDetails()) {
      const seed = ([...String(idea || '')].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 100000, 7) + (Number(variant) || 0) * 17) % 100000;
      const off = Math.max(0, Number(variant) || 0) * 3;
      const pick = (pool, o) => pool[(seed + o + off) % pool.length];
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
          camera: rotatePool(CAMERA, pick(j.camera, CAMERA, 'upper body'), variant),
          lighting: rotatePool(LIGHTING, pick(j.lighting, LIGHTING, 'soft lighting'), variant),
          composition: rotatePool(COMPOSITION, pick(j.composition, COMPOSITION, 'portrait'), variant)
        },
        via: 'model'
      };
    } catch {
      return { data: { camera: 'upper body', lighting: 'soft lighting', composition: 'portrait' }, via: 'fallback' };
    }
  }

  /* ---------------- 步骤 4：负面词 ---------------- */

  async function stepNegatives(tags, idea, mode, model) {
    const mdl = normalizeModel(model);
    const base = String(negativeOf(mdl, 'heavy') || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (fastDetails()) {
      return { data: { negative: base, model: mdl, base }, via: 'preset' };
    }
    const system = [
      '你是质检员，只做一件事：从词池里挑出这个画面最该排除的。',
      `词池：${NEGATIVE_POOL.join(', ')}`,
      '必须从池里原样选，不要新增。挑 3-6 个。',
      '只输出 JSON：{"negative":["lowres","bad hands"]}'
    ].join('\n');

    try {
      const j = await llmJSON(system, `画面：${idea}\n已有tag：${tags.join(', ')}`, 180);
      const extra = asArray(j.negative).map(clean).filter((t) => NEGATIVE_POOL.includes(t));
      return {
        data: { negative: [...new Set([...base, ...extra])], model: mdl, base },
        via: extra.length ? 'model' : 'preset'
      };
    } catch {
      return { data: { negative: base, model: mdl, base }, via: 'preset' };
    }
  }

  /* ---------------- 步骤 5：拼接（纯本地，不调模型） ---------------- */

/** 配方模板里混着与描述无关的细节 tag，拼接前先剔掉 */
  const RECIPE_NOISE = /\b(crying|crying_with_eyes_open|tears|eyepatch|wavy_mouth|mole_under_eye|mole_under_mouth|naughty_face|pink_lips|pout|blush_stickers|finger_to_mouth|dark-skinned_female|dark-skinned_male|demon_girl|magical_girl|fox_girl|looking_at_another|multiple_girls|multiple_boys|crowd|glasses|pantyhose|open_clothes|alternate_costume|thighhighs|hair_ornament|hair_flower|hair_ribbon|hair_bow|hairband|hairclip|sidelocks|parted_bangs|swept_bangs|eyes_visible_through_hair|half-closed_eyes|one_eye_closed|closed_eyes|blue_eyes|grey_eyes|aqua_eyes|orange_eyes)\b/g;
  function stripRecipeNoise(text) {
    let out = String(text || '').replace(RECIPE_NOISE, '');
    out = out.replace(/,\s*,/g, ',').replace(/,\s*(?=::)/g, ' ').replace(/::\s*,/g, '::');
    return out.replace(/\s{2,}/g, ' ').replace(/,\s*$/, '').trim();
  }

  async function stepAssemble(b, idea) {
    const mdl = normalizeModel(b.model);
    const recipe = RECIPES.find((r) => r.id === b.recipeId) || null;
    let vocab = [];
    try { vocab = await loadVocab(); } catch { /* 词库不可用就不补 */ }
    const adult = adultEnabled(b.adult, idea, vocab);
    // 拼接规则（15 个权重块 / token 区间 / 九段式排序）全在共享内核里
    if (b && b.recipe && typeof b.recipe.prompt === 'string') {
      b = Object.assign({}, b, { recipe: Object.assign({}, b.recipe, { prompt: stripRecipeNoise(b.recipe.prompt) }) });
    }
    const out = assemble({
      tags: b.tags,
      noFill: !!b.noFill,
      tier: b.tier,
      recipe,
      model: mdl,
      tokenMin: b.tokenMin,
      tokenMax: b.tokenMax,
      mode: b.mode,
      idea,
      adult,
      isAdultTag,
      aliases: TAGMETA.aliases,
      implications: TAGMETA.implications,
      camera: b.camera,
      lighting: b.lighting,
      composition: b.composition,
      negative: b.negative,
      retrieve: (q, limit, wantAdultTags, adultOnly) => retrieveTags(q, vocab, limit, { adult: !!wantAdultTags, adultOnly: !!adultOnly })
    });
    return { ...out, adult };
  }

  /* ---------------- 路由 ---------------- */

  register('POST', '/api/workflow/step', async (init) => {
    const b = await (async () => {
      const raw = init && init.body;
      if (typeof raw !== 'string' || !raw) return {};
      try { return JSON.parse(raw); } catch { return {}; }
    })();
    const step = String(b.step || '');
    const idea = String(b.idea || '').slice(0, 800);
    const mode = MODES[String(b.mode || '')] ? String(b.mode) : 'strict';
    const adultMode = ['auto', 'on', 'off'].includes(String(b.adult || '')) ? String(b.adult) : 'auto';
    let adult = false;
    if (MODES[mode] && MODES[mode].adultOnly) adult = true;
    else try { adult = await wantAdult(adultMode, idea); } catch { adult = adultMode === 'on'; }
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 60);

    try {
      let out;
      if (step === 'pick_recipe') out = await stepPickRecipe(idea);
      else if (step === 'author') out = await stepAuthorPrompt(idea, mode, adult, b.variant);
    else if (step === 'extract_subject') out = await stepExtractSubject(idea, mode, adult, b.variant);
      else if (step === 'fill_details') out = await stepFillDetails(tags, idea, mode, b.variant);
      else if (step === 'negatives') out = await stepNegatives(tags, idea, mode, b.model);
      else if (step === 'assemble') return ok(await stepAssemble({ ...b, adult: adultMode }, idea));
      else return bad(400, `未知步骤：${step}`);
      return ok({ ...out.data, via: out.via, adult });
    } catch (e) {
      return bad(500, String(e && e.message || e));
    }
  });

  register('GET', '/api/workflow/options', () => ok({
    camera: CAMERA, lighting: LIGHTING, composition: COMPOSITION, negatives: NEGATIVE_POOL,
    token: {
      min: 32, max: 512,
      defaultMin: NAI_LEARNED.tokens.min, defaultMax: NAI_LEARNED.tokens.max,
      note: '从 22 张 NovelAI 原图学到：常规约 240-260 token / 90-100 tag（V4.5 中位 252，V5 中位 237）。上限 512，浏览器为近似估算。'
    },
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
      { key: 'author', label: '模型自己写提示词' },
    { key: 'fill_details', label: '定镜头光线' },
      { key: 'negatives', label: '配负面词' },
      { key: 'assemble', label: '拼接成提示词' }
    ]
  }));

  console.log('[shim-workflow] 提示词工作流已注册：step / options');
})();
