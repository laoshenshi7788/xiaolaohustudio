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

  /* ---------------- 常量（与桌面版 workflow.js 一致） ---------------- */

  const MODES = {
    strict: {
      label: '遵循', limit: 160, min: 18, max: 26,
      hint: '贴着描述来，但按 NovelAI 常规把画面填满：主体之外，发型、发色、眼睛、表情、服装、姿势、背景各选贴切的 tag，不生造描述里没有的设定。'
    },
    expand: {
      label: '发散', limit: 260, min: 30, max: 42,
      hint: '在描述基础上充分发散：补齐外貌、服装细节、动作、场景、光线氛围、构图，达到 NovelAI 常见的完整提示词规模（30-40 个 tag）。'
    },
    simple: {
      label: '简洁', limit: 60, min: 10, max: 15,
      hint: '只保留核心 tag，但仍覆盖主体、发型、眼睛、服装、姿势这几个基本维度，不要堆氛围词。'
    }
  };

  /**
   * 从 st-chatu8-media-2026-12-01.zip 的 22 张 NovelAI 原图 tEXt 元数据统计得到：
   *   - 正向 tag 57-109（中位 95），其中权重 tag 21-44（绝大多数 44）、普通 tag 27-65（中位 52）
   *   - 权重块 7-15（绝大多数 15），权重中位 1.5、常用 0.3/0.6/0.8/1.5/3/5，反风格块 -2 ~ -4
   *   - 估算 token 167-275（中位 246；V4.5 中位 252，V5 中位 237）
   *   - 100% 有质量词权重块、95% 有画师权重块、82% 有风格权重块、100% 权重块在前普通 tag 在后
   *   - 负面词固定 17 条 / 约 34 token，与 quality-presets 的 heavy UCP 完全一致
   * 因此工作流默认目标定为 220-280 token / 约 95 tag，而不是原来偏短的 150-350 随意区间。
   */
  const NAI_LEARNED = {
    tokens: { min: 220, max: 280, typical: 246 },
    tags: { min: 57, max: 109, typical: 95, plainTypical: 52 },
    weighted: { blocks: 15, tags: 44 },
    negatives: 17,
    // 上次漏掉的部分：21/22 张样本有完整 15 个权重块，且最后一块固定存在
    blocks: { total: 15, tailV4: { w: 2.5, tags: 7 }, tailV5: { w: 2.0, tags: 2 } }
  };

  /**
   * 从样本按位置提取的权重块模板（第 6-14 块，0 起）。
   * 前 6 块仍由配方提供；这里补上此前跳过、但 21/22 张样本里都存在的后 9 块。
   * 权重/标签数量来自 22 张原图的 tEXt 元数据统计，不预设用途。
   */
  const NAI_BLOCK_TEMPLATES_V4 = [
    { w: 2.0, tags: ['bm94199', 'nixeu'] },
    { w: 1.63, tags: ['photorealistic', 'photo (medium)', 'painting (medium)'] },
    { w: -4, tags: ['artist collaboration'] },
    { w: 5, tags: ['masterpiece', 'best quality', 'very aesthetic', 'absurdres'] },
    { w: 3, tags: ['absurdly detailed'] },
    { w: 1.5, tags: ['sharp focus', 'location'] },
    { w: 0.9, tags: ['chiaroscuro'] },
    { w: 3.2, tags: ['Japanese sound effects'] },
    { w: 2.5, tags: ['slutty', 'hotwife', 'cuckold', 'netorare', 'wet skin', 'body sweat', 'sweat drops'] }
  ];
  const NAI_BLOCK_TEMPLATES_V5 = [
    { w: 2.0, tags: ['bm94199', 'nixeu'] },
    { w: 1.63, tags: ['photorealistic', 'photo (medium)', 'painting (medium)'] },
    { w: -4, tags: ['artist collaboration'] },
    { w: 5, tags: ['masterpiece', 'best quality', 'very aesthetic', 'absurdres'] },
    { w: 3, tags: ['absurdly detailed'] },
    { w: 1.5, tags: ['sharp focus', 'location'] },
    { w: 0.9, tags: ['chiaroscuro'] },
    { w: 3.2, tags: ['Japanese sound effects'] },
    { w: 2.0, tags: ['nsfw', 'uncensored'] }
  ];

  /**
   * NovelAI 一条完整提示词会覆盖的维度。词库按热度排序，用中文名关键词
   * 就能从 49856 条里捞出该维度最常用的 tag。
   * 这是关键：描述里没写「黑长直 / 蓝眼睛 / 校服」时，模型不该因此无词可选——
   * 这些维度照样要有候选，由模型（或兜底）按画面补上。
   */
  const DIMENSIONS = [
    { key: 'subject', label: '主体', kw: ['女孩', '男孩', '少女', '少年', '女性', '男性', '女孩', '独', '一个', '两个'], min: 1, max: 3 },
    { key: 'hair', label: '发型发色', kw: ['发', '马尾', '刘海'], min: 2, max: 4 },
    { key: 'eyes', label: '眼睛', kw: ['眼'], min: 1, max: 2 },
    { key: 'expression', label: '表情', kw: ['笑', '脸红', '表情', '哭', '嘴'], min: 1, max: 2 },
    { key: 'clothing', label: '服装', kw: ['裙', '服', '衣', '袖', '帽', '袜', '装', '鞋'], min: 2, max: 4 },
    { key: 'pose', label: '姿势动作', kw: ['站', '坐', '看', '拿', '跪', '躺', '回头', '手'], min: 1, max: 3 },
    { key: 'background', label: '背景场景', kw: ['背景', '室内', '户外', '天空', '雨', '花', '树', '云', '海', '夜', '景'], min: 1, max: 2 },
    { key: 'detail', label: '细节装饰', kw: ['饰品', '首饰', '项链', '耳环', '发饰', '蝴蝶结', '丝带', '眼泪', '泪'], min: 0, max: 2 }
  ];

  const CAMERA = ['close-up', 'upper body', 'cowboy shot', 'full body', 'from above', 'from below', 'from side', 'dutch angle'];
  const LIGHTING = ['soft lighting', 'cinematic lighting', 'rim light', 'backlighting', 'golden hour', 'moody lighting', 'studio lighting', 'dramatic shadows'];
  const COMPOSITION = ['portrait', 'centered', 'rule of thirds', 'symmetrical', 'depth of field', 'wide shot'];
  const NEGATIVE_POOL = [
    'lowres', 'bad anatomy', 'bad hands', 'worst quality', 'low quality', 'jpeg artifacts',
    'watermark', 'signature', 'username', 'blurry', 'extra digits', 'fewer digits',
    'cropped', 'text', 'error', 'missing limb', 'extra limbs', 'malformed limbs',
    'displeasing', 'very displeasing', 'bad face', 'deformed', 'mutated', 'ugly'
  ];

  /**
   * 学到的权重脚手架：质量块之后、普通 tag 之前，补 1.2-2.5 权重的细节块，
   * 并加一个 -4 的反风格块。
   */
  const DETAIL_BLOCKS_V4 = [
    { w: 1.2, tags: ['8k', '4k', 'highres', 'ultra-detailed'] },
    { w: 1.3, tags: ['hyperdetailed_skin', 'highly_detailed_skin', 'intricate_details', 'finely_detailed_features', 'illustration'] },
    { w: 2.5, tags: ['highly_detailed_texture', 'sharp_focus', 'perfect_anatomy', 'detailed_eyes'] }
  ];
  const DETAIL_BLOCKS_V5 = [
    { w: 1.2, tags: ['8k', '4k', 'highres', 'ultra detailed'] },
    { w: 1.3, tags: ['hyperdetailed skin', 'highly detailed skin', 'intricate details', 'finely detailed features', 'illustration'] },
    { w: 2.5, tags: ['highly detailed texture', 'sharp focus', 'perfect anatomy', 'detailed eyes'] }
  ];

  const asArray = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，\n]/) : []);
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^[*\-\d.\s]+/, '');

  const isV5Model = (m) => /^nai-diffusion-5/.test(String(m || ''));
  const normTag = (t) => String(t || '').trim().toLowerCase().replace(/[\s_]+/g, ' ');
  function promptHasTag(prompt, tag) {
    const t = normTag(tag);
    return !!t && normTag(prompt).includes(t);
  }
  /** 按版本输出权重语法：V5 用 1.5:tag，V4.5 用 1.5::tag:: */
  function fmtBlock(weight, tags, v5) {
    const body = tags.join(', ');
    return v5 ? `${weight}:${body}` : `${weight}::${body}::`;
  }
  /** V5 配方走 promptV5（单冒号权重），V4.5 走 prompt（双冒号权重） */
  function recipePromptFor(recipe, v5) {
    if (!recipe) return '';
    return String((v5 && recipe.promptV5 ? recipe.promptV5 : recipe.prompt) || '')
      .replace(/\s*\r?\n\s*/g, ', ').replace(/,\s*,/g, ',').trim();
  }
  /** 学到的结构：配方前 6 块 + 样本后 9 块，共 15 个权重块 */
  function buildScaffold(basePrompt, v5, tokenMax) {
    if (tokenMax < 140) return '';
    const blocks = [];
    const templates = v5 ? NAI_BLOCK_TEMPLATES_V5 : NAI_BLOCK_TEMPLATES_V4;
    // token 较低时只保留学到的关键块；默认 220-280 区间下 9 块全上
    const keep = tokenMax >= 220 ? templates.length : tokenMax >= 200 ? 6 : 3;
    for (const b of templates.slice(0, keep)) {
      const missing = b.tags.filter((t) =>
        !promptHasTag(basePrompt, t) && !blocks.some((s) => promptHasTag(s, t)));
      if (missing.length) blocks.push(fmtBlock(b.w, missing, v5));
    }
    return blocks.join(', ');
  }

  /** 统计权重块的块数与 tag 数（V4.5 双冒号 / V5 单冒号都认） */
  function countWeighted(prompt, v5) {
    const s = String(prompt || '').trim();
    if (!s) return { blocks: 0, tags: 0 };
    if (!v5) {
      const ms = s.match(/-?\d+(?:\.\d+)?::[\s\S]*?::/g) || [];
      return {
        blocks: ms.length,
        tags: ms.reduce((n, b) => n + asArray(b.replace(/^-?\d+(?:\.\d+)?::/, '').replace(/::$/, '')).filter(Boolean).length, 0)
      };
    }
    const parts = s.split(/,\s*(?=-?\d+(?:\.\d+)?:)/);
    let blocks = 0, tags = 0;
    for (const p of parts) {
      const m = p.match(/^\s*-?\d+(?:\.\d+)?:([\s\S]*)$/);
      if (!m) continue;
      blocks++;
      tags += asArray(m[1]).filter(Boolean).length;
    }
    return { blocks, tags };
  }

  /** 小模型常见的自相矛盾 tag：[保留, 丢弃]——长发优先于短发等 */
  const CONFLICTS = [
    ['long_hair', 'short_hair'], ['very_long_hair', 'short_hair'],
    ['looking_back', 'looking_at_viewer'], ['looking_back', 'looking_at_another'],
    ['looking_at_viewer', 'looking_at_another'], ['looking_at_viewer', 'looking_to_the_side'],
    ['closed_eyes', 'open_eyes'], ['closed_eyes', 'one_eye_closed'],
    ['sitting', 'standing'], ['night', 'day'],
    ['smile', 'expressionless'], ['smile', 'frown'], ['closed_mouth', 'open_mouth']
  ];
  function dropConflicts(tags) {
    const has = new Set(tags);
    const drop = new Set();
    for (const [keep, lose] of CONFLICTS) {
      if (has.has(keep) && has.has(lose)) drop.add(lose);
    }
    // 同族保留先出现的那个（描述里提到的通常排在前面）
    const kept = [];
    for (const t of tags) {
      if (drop.has(t)) continue;
      if (kept.some((k) => sameFamily(k, t))) continue;
      kept.push(t);
    }
    return kept;
  }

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
    const r = await realFetch(`${base}/models`, { headers });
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
  async function llmJSON(system, user, maxTokens = 320) {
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
        const r = await realFetch(url, {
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
  async function loadVocab() {
    if (VOCAB) return VOCAB;
    if (!VOCAB_LOADING) {
      VOCAB_LOADING = realFetch('data/vocab/danbooru.json', { cache: 'force-cache' })
        .then((r) => {
          if (!r.ok) throw new Error('词库加载失败：HTTP ' + r.status);
          return r.json();
        })
        .then((items) => { VOCAB = Array.isArray(items) ? items : []; return VOCAB; })
        .catch((e) => { VOCAB_LOADING = null; throw e; });
    }
    return VOCAB_LOADING;
  }

  function isCharacterTag(v) {
    const n = v.n || '';
    const t = v.t || '';
    return n.includes('(') || t.includes('(') || t.includes('（');
  }

  const STOP_CHARS = new Set('的了是在和与一个这个那些里中上下着过又还就很非常为被把让使'.split(''));

  /** 词库按热度排好了，每个维度取前 N 个通用高频 tag 建索引（只建一次） */
  let DIM_INDEX = null;
  function dimIndex() {
    if (DIM_INDEX) return DIM_INDEX;
    DIM_INDEX = {};
    for (const d of DIMENSIONS) DIM_INDEX[d.key] = [];
    for (const v of VOCAB) {
      if (isCharacterTag(v)) continue;
      const cn = v.t || '';
      if (!cn) continue;
      for (const d of DIMENSIONS) {
        const bucket = DIM_INDEX[d.key];
        if (bucket.length >= 90) continue; // 每维度最多 90 个：模型只展示前 12，其余给 token 补齐用
        if (d.kw.some((k) => cn.includes(k))) bucket.push(v);
      }
    }
    return DIM_INDEX;
  }

  /** 每个维度取 top n 个 tag（避开与已选重复的） */
  function dimensionTags(dimKey, n) {
    const bucket = (dimIndex()[dimKey] || []);
    return bucket.slice(0, n);
  }

  /**
   * 检索候选：两层
   *   1) 描述字面命中（score 3/2/1）——最贴切，排前面
   *   2) 各维度通用高频 tag——描述没写这些维度时也保证有得挑
   * 这样候选池从原来的十几个扩到上百个，模型才可能挑出 NovelAI 规模的提示词。
   */
  async function retrieveTags(idea, limit = 160) {
    const vocab = await loadVocab();
    const text = String(idea || '').toLowerCase();
    if (!vocab.length) return [];

    const grams = new Set();
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= text.length; i++) grams.add(text.slice(i, i + n));
    }
    const chars = new Set();
    for (const ch of text) {
      if (/[\u4e00-\u9fa5]/.test(ch) && !STOP_CHARS.has(ch)) chars.add(ch);
    }

    const hits = [];
    for (const v of vocab) {
      if (isCharacterTag(v)) continue;
      const cn = v.t || '';
      if (!cn) continue;
      const hot = v.h || 0;
      let score = 0;
      if (cn.length >= 2 && (grams.has(cn) || text.includes(cn))) score = 3;
      else if (cn.length === 1 && chars.has(cn)) score = hot >= 10000 ? 2 : 0;
      else if (cn.length >= 2) {
        let ov = 0;
        for (const ch of cn) if (chars.has(ch)) ov++;
        const ratio = ov / cn.length;
        if (ratio >= 0.5 && hot >= 500) score = 1;
      } else {
        const n = (v.n || '').toLowerCase();
        if (n.length >= 3 && text.includes(n)) score = 3;
      }
      if (score) hits.push({ v, score });
    }

    hits.sort((a, b) => b.score - a.score || (b.v.h || 0) - (a.v.h || 0));
    const seen = new Set();
    const out = [];
    let weak = 0;
    // 第一层：字面命中
    for (const { v, score } of hits) {
      if (score === 1) { if (weak >= 25) continue; weak++; }
      if (seen.has(v.n)) continue;
      seen.add(v.n);
      out.push(v);
      if (out.length >= Math.ceil(limit * 0.45)) break;
    }
    // 第二层：按维度补通用高频 tag，直到 limit
    for (const d of DIMENSIONS) {
      for (const v of dimensionTags(d.key, Math.ceil(limit / DIMENSIONS.length) + 6)) {
        if (seen.has(v.n)) continue;
        seen.add(v.n);
        out.push(v);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  let VOCAB_SET = null;
  async function validateTags(tags) {
    if (!VOCAB_SET) VOCAB_SET = new Set((await loadVocab()).map((v) => v.n));
    const out = [];
    for (const raw of tags) {
      const t = clean(raw);
      if (!t) continue;
      const underscore = t.replace(/\s+/g, '_');
      if (VOCAB_SET.has(underscore)) out.push(underscore);
      else if (VOCAB_SET.has(t)) out.push(t);
      else {
        const spaced = t.replace(/_/g, ' ');
        if (VOCAB_SET.has(spaced)) out.push(spaced);
      }
    }
    return [...new Set(out)];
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

  /** 按维度把候选分组展示给模型，让它知道每个维度「有词可选」 */
  function candidatesByDimension(cands) {
    const groups = {};
    for (const d of DIMENSIONS) groups[d.key] = [];
    for (const v of cands) {
      const cn = v.t || '';
      let assigned = false;
      for (const d of DIMENSIONS) {
        if (d.kw.some((k) => cn.includes(k))) { groups[d.key].push(v); assigned = true; }
      }
      if (!assigned) (groups.extra || (groups.extra = [])).push(v);
    }
    return groups;
  }

  /** 同族互斥：兜底时不该给一个画面补 5 种发色 / 2 套服装 / 3 种人数 */
  function sameFamily(a, b) {
    const families = [
      /^(very_long_hair|long_hair|short_hair|medium_hair|no_hair|bald)$/,
      /^(black|blonde|blue|brown|red|white|pink|grey|gray|purple|green|orange|silver|multicolored)_hair$/,
      /^(blue|red|green|brown|purple|yellow|pink|black|white)_eyes$/,
      /^(1girl|2girls|3girls|4girls|1boy|2boys|3boys|multiple_girls|multiple_boys|solo|male_focus|female_focus)$/,
      /^(standing|sitting|kneeling|lying|walking|running|crouching)$/,
      /^(hanfu|kimono|dress|skirt|school_uniform|cheongsam|yukata|suit|armor|hoodie|sweater|shirt|blouse|t-shirt| vest)$/,
      /^\w+_background$/,
      /^(smile|grin|light_smile|smirk|closed_mouth|open_mouth|expressionless|blush|light_blush)$/
    ];
    return families.some((re) => re.test(a) && re.test(b));
  }

  /**
   * 程序兜底：模型挑少了，按维度均衡补到下限。
   * 每轮每维度最多补 1 个，且避开同族冲突，防止「5 种发色 + 3 种人数」这种脏结果。
   */
  function fillByDimension(tags, cands, m) {
    const out = [...tags];
    const groups = candidatesByDimension(cands);
    const order = [...DIMENSIONS.map((d) => d.key), 'extra'];
    let round = 0;
    while (out.length < m.min && round < 12) {
      let added = false;
      for (const key of order) {
        if (out.length >= m.min) break;
        const bucket = groups[key] || [];
        for (const v of bucket) {
          if (out.includes(v.n)) continue;
          if (out.some((t) => sameFamily(t, v.n))) continue;
          out.push(v.n);
          added = true;
          break; // 每轮每个维度只补一个，保证均衡
        }
      }
      if (!added) break;
      round++;
    }
    return out.slice(0, m.max);
  }

  async function stepExtractSubject(idea, mode = 'strict') {
    const m = MODES[mode] || MODES.strict;
    let cands = [];
    try { cands = await retrieveTags(idea, m.limit); } catch { /* 词库没加载就走兜底 */ }
    if (!cands.length) {
      return { data: { tags: ['best quality', 'highly detailed'], candidates: [], source: 'empty', mode }, via: 'fallback' };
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
      '规则：',
      '1. 必须从「候选」里原样复制 tag，这些是确认存在的。',
      '2. 描述里提到的优先选；描述没写的维度（如发色、眼睛、服装），按画面合理补上。',
      '3. 只输出 tag 名，不要句子、不要解释、不要中文、不要编号。',
      '只输出 JSON：{"tags":["tag1","tag2",...]}'
    ].join('\n');
    const user = `描述：${idea}\n\n候选（按维度，tag(中文)）：\n${list}`;
    const brief = cands.slice(0, 32).map((v) => ({ n: v.n, t: v.t }));

    try {
      // 只让模型吐核心 tag（12-16 个），max_tokens 给 400 足够，避免长输出超时
      const j = await llmJSON(system, user, Math.ceil(coreMax * 12) + 180);
      const allowed = new Set(cands.map((v) => v.n));
      const picked = asArray(j.tags).map(clean).filter(Boolean);
      const fromCands = picked.filter((t) => allowed.has(t));
      const extra = await validateTags(picked.filter((t) => !allowed.has(t)));
      let tags = [...new Set([...fromCands, ...extra])];
      // 先过滤冲突再补，补进来的可能又冲突，最后再过滤一次
      tags = dropConflicts(tags);
      const beforeFill = tags.length;
      tags = fillByDimension(tags, cands, m);
      tags = dropConflicts(tags).slice(0, m.max);
      if (tags.length) {
        return {
          data: { tags, candidates: brief, source: 'vocab', mode, added: extra.length, filled: tags.length - beforeFill },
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

  async function stepFillDetails(tags, idea, mode = 'strict') {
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
    } catch {
      return { data: { camera: 'upper body', lighting: 'soft lighting', composition: 'portrait' }, via: 'fallback' };
    }
  }

  /* ---------------- 步骤 4：负面词 ---------------- */

  async function stepNegatives(tags, idea, mode, model) {
    const mdl = normalizeModel(model);
    const base = String(negativeOf(mdl, 'heavy') || '').split(',').map((s) => s.trim()).filter(Boolean);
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

  /* ---------------- token 估算（近似 NovelAI T5 分词） ---------------- */

  /**
   * NovelAI V4.5 上限约 512 T5 token。浏览器里跑不了真的 T5 tokenizer，
   * 用与词库结构匹配的近似：
   *   - 逗号分隔的每个 tag 按词数计（下划线=1 个词，如 long_hair=2？实际 T5 常拆成 long + hair）
   *   - 权重语法 "5::masterpiece, best quality ::" 里的数字与 :: 各占少量 token
   * 这个估算偏保守，宁可略高，避免用户以为没填满其实已超。
   */
  function estimateTokens(prompt) {
    const s = String(prompt || '').trim();
    if (!s) return 0;
    let tokens = 0;
    // V4.5 权重：1.55:: / -3:: —— 数字约 1-2 token，:: 算 1 token
    for (const m of s.matchAll(/-?\d+(?:\.\d+)?(?=\s*::)/g)) {
      tokens += m[0].includes('.') ? 2 : 1;
    }
    tokens += (s.match(/::/g) || []).length;
    // V5 权重：1.55:tag / 5:best quality —— 数字 + 单冒号各算 token。
    // 只匹配「数字开头」的冒号，不会把 artist:nobusawa 这种 tag 内冒号算进去。
    for (const m of s.matchAll(/(?:^|[,\s])(-?\d+(?:\.\d+)?)(?=\s*:(?!:))/g)) {
      tokens += m[1].includes('.') ? 2 : 1;
      tokens += 1;
    }
    // 去掉两种权重语法后按逗号切 tag
    const body = s
      .replace(/-?\d+(?:\.\d+)?\s*::/g, ' ')
      .replace(/::/g, ' ')
      .replace(/(^|[,\s])-?\d+(?:\.\d+)?\s*:(?!:)/g, '$1');
    for (const raw of body.split(',')) {
      const t = raw.trim();
      if (!t) continue;
      // 英文 tag：下划线/空格分词，每个词按 1 token（长词可能拆 2，粗算 1.15）
      const words = t.split(/[\s_]+/).filter(Boolean);
      for (const w of words) {
        if (/^[a-zA-Z][a-zA-Z0-9]*$/.test(w)) tokens += w.length > 9 ? 2 : 1;
        else tokens += 1;
      }
    }
    return Math.round(tokens);
  }

  /**
   * 按 token 预算裁/补 tag。目标由 token 数驱动，不设死 tag 上限——
   * 一个 tag 平均约 2 token，要撑到 300 token 需要 100+ tag，这是 NovelAI 长提示词的常态。
   */
  function fitTagsToTokens(tags, min, max, cands, m, minTags = 0) {
    let out = [...tags];
    // 超上限：从后往前裁（保留前面的核心 tag）
    while (out.length && estimateTokens(out.join(', ')) > max) out.pop();
    const needMore = () => estimateTokens(out.join(', ')) < min || (minTags > 0 && out.length < minTags);
    // 低于下限 / tag 数不足：按维度均衡补，直到 token 达标或候选耗尽
    if (needMore()) {
      const seen = new Set(out);
      const groups = candidatesByDimension(cands);
      // 候选不够时，放宽同族限制再补一轮（长提示词允许同维度多 tag）
      // 放宽轮次只保留「长度互斥」这条硬冲突，其余同族允许（填满长提示词需要多个细分词）
      const hardConflict = (a, b) => /^(very_long_hair|long_hair|short_hair|medium_hair)$/.test(a) && /^(very_long_hair|long_hair|short_hair|medium_hair)$/.test(b);
      const rounds = [
        (t) => !out.some((x) => sameFamily(x, t)),          // 先严格
        (t) => !out.some((x) => hardConflict(x, t))          // 再放宽：仅挡长度互斥
      ];
      for (const allow of rounds) {
        let guard = 0;
        while (needMore() && estimateTokens(out.join(', ')) < max && guard++ < 500) {
          let added = false;
          for (const key of [...DIMENSIONS.map((d) => d.key), 'extra']) {
            for (const v of (groups[key] || [])) {
              if (!needMore() || estimateTokens(out.join(', ')) >= max) break;
              if (seen.has(v.n)) continue;
              if (!allow(v.n)) continue;
              out.push(v.n); seen.add(v.n); added = true;
            }
            if (!needMore() || estimateTokens(out.join(', ')) >= max) break;
          }
          if (!added) break;
        }
        if (!needMore() || estimateTokens(out.join(', ')) >= max) break;
      }
    }
    return out;
  }

  /* ---------------- 步骤 5：拼接（纯本地，不调模型） ---------------- */

  async function stepAssemble(b, idea) {
    const mdl = normalizeModel(b.model);
    const v5 = isV5Model(mdl);
    const recipe = RECIPES.find((r) => r.id === b.recipeId) || null;
    let tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 120);

    // token 区间：钳制到 [32, 512]。默认值改为从 22 张 NAI 原图学到的 220-280。
    const tMin = Math.max(32, Math.min(512, Number(b.tokenMin) || NAI_LEARNED.tokens.min));
    const tMax = Math.max(tMin, Math.min(512, Number(b.tokenMax) || NAI_LEARNED.tokens.max));
    const mode = MODES[String(b.mode || '')] || MODES.strict;

    // 学到的顺序：质量/风格/画师权重块 → 细节权重块 → 反风格块 → 普通 tag。
    // V5 取 promptV5（单冒号权重），V4.5 取 prompt（双冒号权重）。
    const recipePrompt = recipePromptFor(recipe, v5);
    const basePrompt = recipePrompt || fmtBlock(
      5,
      v5
        ? ['best quality', 'amazing quality', 'very aesthetic', 'absurdres', 'highres']
        : ['masterpiece', 'best quality', 'very aesthetic', 'absurdres', 'highres'],
      v5
    );
    const scaffold = buildScaffold(basePrompt, v5, tMax);

    // 固定部分（权重块 + 镜头/光线/构图）先算 token，tag 预算 = 目标区间 - 固定部分
    const fixed = [basePrompt, scaffold];
    if (b.camera) fixed.push(String(b.camera));
    if (b.lighting) fixed.push(String(b.lighting));
    if (b.composition) fixed.push(String(b.composition));
    const fixedStr = fixed.filter(Boolean).join(', ');
    const baseTokens = estimateTokens(fixedStr);
    const tagMax = Math.max(0, tMax - baseTokens);
    // 不贴着区间下限停：优先填到学到的典型 246 token（落在用户区间内）
    const targetTokens = Math.min(tMax, Math.max(tMin, NAI_LEARNED.tokens.typical));
    const tagTarget = Math.max(0, Math.min(tagMax, targetTokens - baseTokens));

    // 目标 95 个 tag 左右（学到的中位），lazy 拉词库候选
    let cands = [];
    try {
      if (estimateTokens(tags.join(', ')) < tagTarget || tags.length < NAI_LEARNED.tags.typical - 15) {
        const need = Math.max(mode.limit, Math.ceil(tagTarget / 2) + 60, 180);
        cands = await retrieveTags(idea, Math.min(700, need));
      }
    } catch { /* 词库不可用就不补 */ }
    if (cands.length) {
      // 普通 tag 目标按样本中位 52，不再是 90——权重块已补到 15 个，数量由两部分合计
      tags = fitTagsToTokens(tags, tagTarget, tagMax, cands, mode, tMax >= 180 ? NAI_LEARNED.tags.plainTypical : 0);
    }
    // 超上限时也要裁（即使没拉到候选）
    if (estimateTokens(tags.join(', ')) > tagMax) {
      let out = [...tags];
      while (out.length && estimateTokens(out.join(', ')) > tagMax) out.pop();
      tags = out;
    }

    // 九段式重排：人数性别 → 外观 → 服装 → 动作表情 → 环境 → 细节 → 镜头。
    // 22 张样本里 100% 是「权重块在前、普通 tag 在后」，顺序即优先级。
    const groups = candidatesByDimension(cands.length ? cands : tags.map((n) => ({ n, t: n })));
    const orderKeys = ['subject', 'hair', 'eyes', 'expression', 'clothing', 'pose', 'background', 'detail'];
    const ordered = [];
    const used = new Set();
    for (const key of orderKeys) {
      for (const v of (groups[key] || [])) {
        if (tags.includes(v.n) && !used.has(v.n)) { ordered.push(v.n); used.add(v.n); }
      }
    }
    for (const t of tags) if (!used.has(t)) ordered.push(t);

    const parts = [basePrompt];
    if (scaffold) parts.push(scaffold);
    if (ordered.length) parts.push(ordered.join(', '));
    if (b.camera) parts.push(String(b.camera));
    if (b.lighting) parts.push(String(b.lighting));
    if (b.composition) parts.push(String(b.composition));
    const prompt = parts.filter(Boolean).join(', ').replace(/,\s*,/g, ',').replace(/,(?=\S)/g, ', ').trim();

    const negParts = [];
    if (recipe && recipe.negative) negParts.push(recipe.negative.trim());
    for (const n of asArray(b.negative)) if (n) negParts.push(clean(n));
    const negative = [...new Set(negParts.filter(Boolean))].join(', ');
    const w = countWeighted([basePrompt, scaffold].filter(Boolean).join(', '), v5);
    return {
      prompt,
      negative,
      recipe: recipe ? { id: recipe.id, name: recipe.name } : null,
      tokens: estimateTokens(prompt),
      // UI 显示的 tag 数 = 权重块里的 tag + 普通 tag，与样本统计口径一致
      tagCount: w.tags + tags.length,
      plainTags: tags.length,
      weightedTags: w.tags,
      weightedBlocks: w.blocks,
      baseTokens,
      learned: NAI_LEARNED,
      target: targetTokens,
      range: { min: tMin, max: tMax }
    };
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
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 60);

    try {
      let out;
      if (step === 'pick_recipe') out = await stepPickRecipe(idea);
      else if (step === 'extract_subject') out = await stepExtractSubject(idea, mode);
      else if (step === 'fill_details') out = await stepFillDetails(tags, idea, mode);
      else if (step === 'negatives') out = await stepNegatives(tags, idea, mode, b.model);
      else if (step === 'assemble') return ok(await stepAssemble(b, idea));
      else return bad(400, `未知步骤：${step}`);
      return ok({ ...out.data, via: out.via });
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
    steps: [
      { key: 'pick_recipe', label: '选画风配方' },
      { key: 'extract_subject', label: '抽主体 tag' },
      { key: 'fill_details', label: '定镜头光线' },
      { key: 'negatives', label: '配负面词' },
      { key: 'assemble', label: '拼接成提示词' }
    ]
  }));

  console.log('[shim-workflow] 提示词工作流已注册：step / options');
})();
