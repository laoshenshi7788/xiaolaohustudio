/**
 * 提示词工作流（Prompt Chaining）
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
 */

/**
 * 三种生成模式：控制「挑多少 tag」和「允许多大程度的发散」
 *   strict 遵循：贴着你写的来，不额外加戏
 *   expand 发散：在你说的基础上补氛围、环境、情绪
 *   simple 简洁：只留最核心的主体
 */
const MODES = {
  strict: {
    label: '遵循',
    limit: 30,
    min: 5,
    max: 8,
    hint: '严格遵循描述：只挑描述里明确出现或直接暗示的 tag，不要加任何修饰、氛围、情绪词。'
  },
  expand: {
    label: '发散',
    limit: 60,
    min: 10,
    max: 18,
    hint: '在描述基础上适度发散：除了描述里的内容，再补充氛围、环境、光线质感、情绪相关的 tag，让画面更完整。'
  },
  simple: {
    label: '简洁',
    limit: 20,
    min: 4,
    max: 6,
    hint: '只保留最核心的主体 tag，越少越好，不要装饰词、不要氛围词、不要多余细节。'
  }
};
const { qualityOf, negativeOf, normalizeModel } = require('./quality-presets');

const CAMERA = ['close-up', 'upper body', 'cowboy shot', 'full body', 'from above', 'from below', 'from side', 'dutch angle'];
const LIGHTING = ['soft lighting', 'cinematic lighting', 'rim light', 'backlighting', 'golden hour', 'moody lighting', 'studio lighting', 'dramatic shadows'];
const COMPOSITION = ['portrait', 'centered', 'rule of thirds', 'symmetrical', 'depth of field', 'wide shot'];
const NEGATIVE_POOL = [
  'lowres', 'bad anatomy', 'bad hands', 'worst quality', 'low quality', 'jpeg artifacts',
  'watermark', 'signature', 'username', 'blurry', 'extra digits', 'fewer digits',
  'cropped', 'text', 'error', 'missing limb', 'extra limbs', 'malformed limbs',
  'displeasing', 'very displeasing', 'bad face', 'deformed', 'mutated', 'ugly'
];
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

  /* ---------------- 词库检索（工作流的地基） ---------------- */

  let VOCAB = null;
  function loadVocab() {
    if (VOCAB) return VOCAB;
    try {
      VOCAB = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vocab', 'danbooru.json'), 'utf8'));
      if (!Array.isArray(VOCAB)) VOCAB = [];
    } catch (e) {
      VOCAB = [];
    }
    return VOCAB;
  }

  /**
   * 从 4.9 万条 danbooru 里捞出和描述相关的候选。
   * 中文靠「标签中文名是描述的子串」匹配，英文靠直接包含。
   * 只返回候选，选哪一个交给模型——模型没有创作权，只有选择权。
   */
  /** 角色名 / 作品名不是画风 tag，检索时排除（如 kirisame_marisa(雾雨魔理沙-东方Project)） */
  function isCharacterTag(v) {
    const n = v.n || '';
    const t = v.t || '';
    return n.includes('(') || t.includes('(') || t.includes('（');
  }

  // 中文虚词，参与匹配只会制造噪声
  const STOP_CHARS = new Set('的了是在和与一个这个那些里中上下着过又还就很非常为被把让使'.split(''));

  function retrieveTags(idea, limit = 40) {
    const vocab = loadVocab();
    const text = String(idea || '').toLowerCase();
    if (!text || !vocab.length) return [];

    // 2-4 字滑窗（整词匹配）
    const grams = new Set();
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= text.length; i++) grams.add(text.slice(i, i + n));
    }
    // 单字集合（用于「雨」「夜」「剑」这类单字概念）
    const chars = new Set();
    for (const ch of text) {
      if (/[\u4e00-\u9fa5]/.test(ch) && !STOP_CHARS.has(ch)) chars.add(ch);
    }

    const hits = [];
    for (let i = 0; i < vocab.length; i++) {
      const v = vocab[i];
      if (isCharacterTag(v)) continue;
      const cn = v.t || '';
      if (!cn) continue;
      const hot = v.h || 0;

      let score = 0;
      if (cn.length >= 2 && (grams.has(cn) || text.includes(cn))) {
        score = 3; // 整词命中，最可信
      } else if (cn.length === 1 && chars.has(cn)) {
        score = hot >= 10000 ? 2 : 0; // 单字概念（雨/夜/剑），热度别太低
      } else if (cn.length >= 2) {
        // 多字标签：按字数重合度打分（「寺庙」对「古寺」、「夜晚」对「雨夜」）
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
      // 弱匹配限量，防止长描述把候选冲垮
      if (score === 1) {
        if (weak >= 15) continue;
        weak++;
      }
      if (seen.has(v.n)) continue;
      seen.add(v.n);
      out.push(v);
      if (out.length >= limit) break;
    }
    return out;
  }

  /* ---------------- 词库校验 ---------------- */

  let VOCAB_SET = null;
  function vocabSet() {
    if (VOCAB_SET) return VOCAB_SET;
    VOCAB_SET = new Set(loadVocab().map((v) => v.n));
    return VOCAB_SET;
  }

  /** 只保留词库里真实存在的 tag，顺手把空格规范成下划线 */
  function validateTags(tags) {
    const set = vocabSet();
    const out = [];
    for (const raw of tags) {
      const t = clean(raw);
      if (!t) continue;
      const underscore = t.replace(/\s+/g, '_');
      if (set.has(underscore)) out.push(underscore);
      else if (set.has(t)) out.push(t);
      else {
        const spaced = t.replace(/_/g, ' ');
        if (set.has(spaced)) out.push(spaced);
      }
    }
    return [...new Set(out)];
  }
  const fetchIt = undiciFetch || globalThis.fetch;
  const TIMEOUT = 45000;

  /* ---------------- 基础工具 ---------------- */

  function baseUrl() {
    const u = (cfg.llm && cfg.llm.baseUrl) || 'http://localhost:1235/v1';
    return u.replace(/\/+$/, '');
  }

  function modelName() {
    return (cfg.llm && cfg.llm.model) || 'gemma4-12b-qat-uncensored-hauhaucs-balanced';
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

  /** 调一次模型，要求返回 JSON；不支持 response_format 的接口会自动降级重试 */
  async function llmJSON(system, user, maxTokens = 320) {
    const url = `${baseUrl()}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.llm && cfg.llm.apiKey) headers.Authorization = `Bearer ${cfg.llm.apiKey}`;

    const base = {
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

    const variants = [
      { ...base, response_format: { type: 'json_object' }, reasoning_effort: 'none' },
      { ...base, reasoning_effort: 'none' },
      { ...base }
    ];

    let lastErr = null;
    for (const body of variants) {
      try {
        const r = await doFetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT)
        });
        if (!r.ok) {
          const t = await r.text().catch(() => '');
          lastErr = new Error(`HTTP ${r.status} ${t.slice(0, 120)}`);
          continue;
        }
        const data = await r.json();
        const msg = data && data.choices && data.choices[0] && data.choices[0].message;
        const text = (msg && (msg.content || '')) || '';
        const parsed = parseJSON(text);
        if (parsed) return parsed;
        lastErr = new Error('模型没有返回可解析的 JSON');
      } catch (e) {
        lastErr = e;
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

  const asArray = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，\n]/) : []);
  const clean = (v) => String(v || '').trim().toLowerCase().replace(/^[*\-\d.\s]+/, '');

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
    const list = candidates.map((r) => `${r.id} | ${r.name} | ${r.category}`).join('\n');
    const system = [
      '你是分类器，只做一件事：从候选配方里选一个最接近用户描述的。',
      '规则：不要创作，不要解释，不要输出多余文字。',
      '只输出 JSON：{"recipe_id":"候选里的id","why":"10字内理由"}'
    ].join('\n');
    const user = `用户想要：${idea}\n\n候选配方（id | 名称 | 分类）：\n${list}`;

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

  async function stepExtractSubject(idea, mode = 'strict') {
    const m = MODES[mode] || MODES.strict;
    // 先从词库检索候选，再让模型从中挑选——模型没有创作权，只有选择权
    const cands = retrieveTags(idea, m.limit);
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
      // 候选内的直接保留；候选外的必须通过词库校验
      const fromCands = picked.filter((t) => allowed.has(t));
      const extra = validateTags(picked.filter((t) => !allowed.has(t)));
      let tags = [...new Set([...fromCands, ...extra])];
      // 模式兜底：太少了从候选补，太多了截断
      if (tags.length < m.min) {
        for (const v of cands) {
          if (tags.length >= m.min) break;
          if (!tags.includes(v.n)) tags.push(v.n);
        }
      }
      tags = tags.slice(0, m.max);
      if (tags.length) {
        return {
          data: { tags, candidates: brief, source: 'vocab', mode, added: extra.length },
          via: 'model'
        };
      }
    } catch (e) {
      /* 落到兜底 */
    }
    // 兜底：直接用热度最高的候选，保证一定有可用 tag
    return {
      data: { tags: cands.slice(0, m.max).map((v) => v.n), candidates: brief, source: 'vocab', mode },
      via: 'fallback'
    };
  }

  /* ---------------- 步骤 3：补镜头/光线/构图 ---------------- */

  async function stepFillDetails(tags, idea, mode = 'strict') {
    const m = MODES[mode] || MODES.strict;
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
        const hit = pool.find((p) => p === v) || pool.find((p) => v && p.includes(v)) || def;
        return hit;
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
    // 基础负面词用官方按模型调好的那一套（比通用池靠谱），
    // 再让模型从补充池里挑场景相关的几条
    const mdl = normalizeModel(model);
    const base = negativeOf(mdl, 'heavy')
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

  /* ---------------- 路由 ---------------- */

  app.post('/api/workflow/step', async (req, res) => {
    const b = req.body || {};
    const step = String(b.step || '');
    const idea = String(b.idea || '').slice(0, 800);
    const mode = MODES[String(b.mode || '')] ? String(b.mode) : 'strict';
    const tags = asArray(b.tags).map(clean).filter(Boolean).slice(0, 20);

    try {
      let out;
      if (step === 'pick_recipe') {
        out = await stepPickRecipe(idea);
      } else if (step === 'extract_subject') {
        out = await stepExtractSubject(idea, mode);
      } else if (step === 'fill_details') {
        out = await stepFillDetails(tags, idea, mode);
      } else if (step === 'negatives') {
        out = await stepNegatives(tags, idea, mode, b.model);
      } else if (step === 'assemble') {
        // 纯本地拼接，不调模型
        const mdl = normalizeModel(b.model);
        const recipe = RECIPES.find((r) => r.id === b.recipeId) || null;
        const parts = [];
        // 质量词放最前；配方里已经带了就不重复加
        // 配方是多行写的，换行统一折成逗号，避免拼出 "soft shadows,no text, long_hair" 这种粘连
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
        return ok(res, {
          prompt: parts
            .filter(Boolean)
            .join(', ')
            .replace(/,\s*,/g, ',')
            .replace(/,(?=\S)/g, ', ')
            .trim(),
          negative: [...new Set(negParts.filter(Boolean))].join(', '),
          recipe: recipe ? { id: recipe.id, name: recipe.name } : null
        });
      } else {
        return bad(res, 400, `未知步骤：${step}`);
      }
      ok(res, { ...out.data, via: out.via });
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
