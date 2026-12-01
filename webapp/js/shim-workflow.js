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
      label: '遵循', limit: 30, min: 5, max: 8,
      hint: '严格遵循描述：只挑描述里明确出现或直接暗示的 tag，不要加任何修饰、氛围、情绪词。'
    },
    expand: {
      label: '发散', limit: 60, min: 10, max: 18,
      hint: '在描述基础上适度发散：除了描述里的内容，再补充氛围、环境、光线质感、情绪相关的 tag，让画面更完整。'
    },
    simple: {
      label: '简洁', limit: 20, min: 4, max: 6,
      hint: '只保留最核心的主体 tag，越少越好，不要装饰词、不要氛围词、不要多余细节。'
    }
  };

  const CAMERA = ['close-up', 'upper body', 'cowboy shot', 'full body', 'from above', 'from below', 'from side', 'dutch angle'];
  const LIGHTING = ['soft lighting', 'cinematic lighting', 'rim light', 'backlighting', 'golden hour', 'moody lighting', 'studio lighting', 'dramatic shadows'];
  const COMPOSITION = ['portrait', 'centered', 'rule of thirds', 'symmetrical', 'depth of field', 'wide shot'];
  const NEGATIVE_POOL = [
    'lowres', 'bad anatomy', 'bad hands', 'worst quality', 'low quality', 'jpeg artifacts',
    'watermark', 'signature', 'username', 'blurry', 'extra digits', 'fewer digits',
    'cropped', 'text', 'error', 'missing limb', 'extra limbs', 'malformed limbs',
    'displeasing', 'very displeasing', 'bad face', 'deformed', 'mutated', 'ugly'
  ];

  const asArray = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，\n]/) : []);
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^[*\-\d.\s]+/, '');

  /** 小模型常见的自相矛盾 tag：[保留, 丢弃]——长发优先于短发等 */
  const CONFLICTS = [
    ['long_hair', 'short_hair'], ['very_long_hair', 'short_hair'],
    ['looking_back', 'looking_at_viewer'], ['closed_eyes', 'open_eyes'],
    ['sitting', 'standing'], ['night', 'day']
  ];
  function dropConflicts(tags) {
    const has = new Set(tags);
    const drop = new Set();
    for (const [keep, lose] of CONFLICTS) {
      if (has.has(keep) && has.has(lose)) drop.add(lose);
    }
    return tags.filter((t) => !drop.has(t));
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

    const variants = [
      { ...baseBody, reasoning_effort: 'none' },                                  // 本地推理模型最优
      { ...baseBody, response_format: { type: 'json_object' }, reasoning_effort: 'none' }, // OpenAI 兼容
      { ...baseBody }                                                             // 裸接口兜底
    ];

    let lastErr = null;
    for (const body of variants) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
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
        if (e && e.name === 'AbortError') lastErr = new Error('模型响应超时（45 秒）');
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

  async function retrieveTags(idea, limit = 40) {
    const vocab = await loadVocab();
    const text = String(idea || '').toLowerCase();
    if (!text || !vocab.length) return [];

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
    for (const { v, score } of hits) {
      if (score === 1) { if (weak >= 15) continue; weak++; }
      if (seen.has(v.n)) continue;
      seen.add(v.n);
      out.push(v);
      if (out.length >= limit) break;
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

  async function stepExtractSubject(idea, mode = 'strict') {
    const m = MODES[mode] || MODES.strict;
    let cands = [];
    try { cands = await retrieveTags(idea, m.limit); } catch { /* 词库没加载就走兜底 */ }
    if (!cands.length) {
      return { data: { tags: ['best quality', 'highly detailed'], candidates: [], source: 'empty', mode }, via: 'fallback' };
    }
    const list = cands.map((v) => `${v.n} | ${v.t}`).join('\n');
    const system = [
      '你是 Danbooru 标注员，只做一件事：为描述挑选 tag。',
      `本次模式——${m.hint}`,
      `挑 ${m.min}-${m.max} 个。`,
      '规则：',
      '1. 优先从「候选」里原样复制，这些是确认存在的 tag。',
      '2. 如果描述里有候选没覆盖的重要元素（时间、地点、人数、服装类型），可以补充你确定真实存在的 danbooru 英文 tag，但拼写必须标准，否则会被丢弃。',
      '3. 不要输出句子、不要解释、不要中文。',
      '只输出 JSON：{"tags":["tag1","tag2"]}'
    ].join('\n');
    const user = `描述：${idea}\n\n候选（tag | 中文）：\n${list}`;
    const brief = cands.slice(0, 24).map((v) => ({ n: v.n, t: v.t }));

    try {
      const j = await llmJSON(system, user, 400);
      const allowed = new Set(cands.map((v) => v.n));
      const picked = asArray(j.tags).map(clean).filter(Boolean);
      const fromCands = picked.filter((t) => allowed.has(t));
      const extra = await validateTags(picked.filter((t) => !allowed.has(t)));
      let tags = [...new Set([...fromCands, ...extra])];
      if (tags.length < m.min) {
        for (const v of cands) {
          if (tags.length >= m.min) break;
          if (!tags.includes(v.n)) tags.push(v.n);
        }
      }
      // 兜底补进来的 tag 也可能冲突，所以过滤放在最后一步
      tags = dropConflicts(tags).slice(0, m.max);
      if (tags.length) {
        return {
          data: { tags, candidates: brief, source: 'vocab', mode, added: extra.length },
          via: 'model'
        };
      }
    } catch { /* 落到兜底 */ }

    return {
      data: { tags: cands.slice(0, m.max).map((v) => v.n), candidates: brief, source: 'vocab', mode },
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

  /* ---------------- 步骤 5：拼接（纯本地，不调模型） ---------------- */

  function stepAssemble(b) {
    const mdl = normalizeModel(b.model);
    const recipe = RECIPES.find((r) => r.id === b.recipeId) || null;
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 20);
    const parts = [];
    const recipePrompt = recipe && recipe.prompt
      ? String(recipe.prompt).replace(/\s*\r?\n\s*/g, ', ').replace(/,\s*,/g, ',').trim()
      : '';
    const hasQuality = /very aesthetic|best quality|amazing quality/i.test(recipePrompt);
    if (!hasQuality) parts.push(qualityOf(mdl));
    if (recipePrompt) parts.push(recipePrompt);
    if (tags.length) parts.push(tags.join(', '));
    if (b.camera) parts.push(String(b.camera));
    if (b.lighting) parts.push(String(b.lighting));
    if (b.composition) parts.push(String(b.composition));
    const negParts = [];
    if (recipe && recipe.negative) negParts.push(recipe.negative.trim());
    for (const n of asArray(b.negative)) if (n) negParts.push(clean(n));
    return {
      prompt: parts.filter(Boolean).join(', ').replace(/,\s*,/g, ',').replace(/,(?=\S)/g, ', ').trim(),
      negative: [...new Set(negParts.filter(Boolean))].join(', '),
      recipe: recipe ? { id: recipe.id, name: recipe.name } : null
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
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 20);

    try {
      let out;
      if (step === 'pick_recipe') out = await stepPickRecipe(idea);
      else if (step === 'extract_subject') out = await stepExtractSubject(idea, mode);
      else if (step === 'fill_details') out = await stepFillDetails(tags, idea, mode);
      else if (step === 'negatives') out = await stepNegatives(tags, idea, mode, b.model);
      else if (step === 'assemble') return ok(stepAssemble(b));
      else return bad(400, `未知步骤：${step}`);
      return ok({ ...out.data, via: out.via });
    } catch (e) {
      return bad(500, String(e && e.message || e));
    }
  });

  register('GET', '/api/workflow/options', () => ok({
    camera: CAMERA, lighting: LIGHTING, composition: COMPOSITION, negatives: NEGATIVE_POOL,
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
