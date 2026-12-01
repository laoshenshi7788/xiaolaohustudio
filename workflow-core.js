/**
 * workflow-core.js — 提示词工作流共享内核
 *
 * 桌面版（Node：workflow.js 里 require('./workflow-core')）和网页版
 * （浏览器：<script src="js/workflow-core.js"> 后挂在 window.XLW_WORKFLOW_CORE）
 * 共用同一份常量与纯函数。
 *
 * 为什么单独抽出来：之前桌面版和网页版各写一套规则，网页版按 22 张 NovelAI
 * 原图学到 15 个权重块 / 220-280 token 之后，桌面版还停在「遵循 5-8 tag」的旧规则，
 * 同一个页面在 exe 和网页里输出规模完全不一样。现在规则只有一份。
 *
 * 这个文件必须保持「纯」：不碰文件系统、不碰网络、不读配置，
 * 方便桌面端 require、浏览器端直接 script 引入，也方便离线跑测试。
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XLW_WORKFLOW_CORE = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------- 模式：控制「挑多少 tag」和「允许多大程度的发散」 ---------------- */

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
    },
    // NSFW 模式：强制开启成人维度，并且只从成人维度取词（不混入普通题材 tag）
    nsfw: {
      label: 'NSFW', limit: 220, min: 24, max: 40, adultOnly: true,
      hint: '只输出成人向 tag：从成人维度里挑，画面构成仍要完整（人数、体型、服饰状态、姿势、场景），不要混普通题材的装饰词。'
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
    tokens: { min: 130, max: 170, typical: 150 },
    tags: { min: 26, max: 48, typical: 38, plainTypical: 30 },
    weighted: { blocks: 15, tags: 44 },
    negatives: 17,
    // 21/22 张样本有完整 15 个权重块，且最后一块固定存在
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
    { key: 'subject', label: '主体', kw: ['女孩', '男孩', '少女', '少年', '女性', '男性', '女孩', '独', '一个', '两个'], kwEn: ["1girl","1boy","solo","2girls","2boys","multiple_girls","multiple_boys","girl","boy","woman","man","female","male"], min: 1, max: 3 },
    { key: 'hair', label: '发型发色', kw: ['发', '马尾', '刘海'], kwEn: ["hair","bangs","ponytail","twintails","braid","bun"], min: 2, max: 4 },
    { key: 'eyes', label: '眼睛', kw: ['眼'], kwEn: ["eyes","eyelash","pupil"], min: 1, max: 2 },
    { key: 'expression', label: '表情', kw: ['笑', '脸红', '表情', '哭', '嘴'], kwEn: ["smile","blush","crying","open_mouth","expressionless","frown","tears"], min: 1, max: 2 },
    { key: 'clothing', label: '服装', kw: ['裙', '服', '衣', '袖', '帽', '袜', '装', '鞋'], kwEn: ["dress","skirt","shirt","uniform","kimono","hanfu","coat","jacket","sock","stocking","boots","hat","glove","underwear","swimsuit","armor","cape"], min: 2, max: 4 },
    { key: 'pose', label: '姿势动作', kw: ['站', '坐', '看', '拿', '跪', '躺', '回头', '手'], kwEn: ["standing","sitting","kneeling","lying","walking","holding","looking","arms","hand","on_back","crossed_legs"], min: 1, max: 3 },
    { key: 'background', label: '背景场景', kw: ['背景', '室内', '户外', '天空', '雨', '花', '树', '云', '海', '夜', '景'], kwEn: ["background","sky","tree","flower","rain","night","window","room","street","city","forest","water","cloud"], min: 1, max: 2 },
    { key: 'detail', label: '细节装饰', kw: ['饰品', '首饰', '项链', '耳环', '发饰', '蝴蝶结', '丝带', '眼泪', '泪'], kwEn: ["earring","necklace","ribbon","bow","hair_ornament","piercing","jewelry","choker"], min: 0, max: 2 },
    // 成人维度：不靠中文关键词捞，而是按 data/vocab/adult.json 的名字表打标（见 markAdultTags）。
    // 默认跟着描述走：描述里出现成人词才启用，也可以在页面强制开/关。
    { key: 'adult', label: '成人', kw: [], min: 0, max: 2, adult: true }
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

  /** 学到的权重脚手架：质量块之后、普通 tag 之前，补 1.2-2.5 权重的细节块，并加一个 -4 的反风格块。 */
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

  /** 小模型常见的自相矛盾 tag：[保留, 丢弃]——长发优先于短发等 */
  const CONFLICTS = [
    ['long_hair', 'short_hair'], ['very_long_hair', 'short_hair'],
    ['looking_back', 'looking_at_viewer'], ['looking_back', 'looking_at_another'],
    ['looking_at_viewer', 'looking_at_another'], ['looking_at_viewer', 'looking_to_the_side'],
    ['closed_eyes', 'open_eyes'], ['closed_eyes', 'one_eye_closed'],
    ['sitting', 'standing'], ['night', 'day'],
    ['smile', 'expressionless'], ['smile', 'frown'], ['closed_mouth', 'open_mouth']
  ];

  // 中文虚词，参与匹配只会制造噪声
  const STOP_CHARS = new Set('的了是在和与一个这个那些里中上下着过又还就很非常为被把让使'.split(''));

  /* ---------------- 小工具 ---------------- */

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
  /**
   * V4.5 双冒号权重 → V5 单冒号权重：`1.55::artist:x ::` → `1.55:artist:x`。
   * 另外把样本里固定出现的 `masterpiece, best quality` 换成语义相近的
   * `best quality, amazing quality, very aesthetic`——V5 不吃 masterpiece 这种堆叠。
   * 桌面版配方库只存 V4.5 串，靠这个函数也能直接出 V5 版本，不用维护两份配方。
   */
  function toV5Prompt(prompt) {
    const deweighted = String(prompt || '').replace(
      /(-?\d+(?:\.\d+)?)\s*::\s*([\s\S]*?)\s*::/g,
      (m, w, body) => {
        const b = body
          .replace(/\s*\r?\n\s*/g, ', ')
          .replace(/,\s*,/g, ',')
          .replace(/\s+/g, ' ')
          .trim();
        return `${w}:${b}`;
      }
    );
    return deweighted.replace(/masterpiece\s*,\s*best quality/gi, 'best quality, amazing quality, very aesthetic');
  }

  /** V5 配方走 promptV5（单冒号权重），V4.5 走 prompt（双冒号权重）；只有 V4.5 串时现转 */
  function recipePromptFor(recipe, v5) {
    if (!recipe) return '';
    const raw = v5
      ? (recipe.promptV5 || toV5Prompt(recipe.prompt))
      : recipe.prompt;
    return String(raw || '')
      .replace(/\s*\r?\n\s*/g, ', ').replace(/,\s*,/g, ',').trim();
  }
  /** 学到的结构：配方前 6 块 + 样本后 9 块，共 15 个权重块 */
  function buildScaffold(basePrompt, v5, tokenMax, opts) {
    if (tokenMax < 140) return '';
    const optsB = opts || {};
    const adultOn = !!optsB.adult;
    // 关掉成人词时，样本模板里自带的成人块（如末块的 nsfw 词）也要拿掉
    const isAdultTag = typeof optsB.isAdultTag === 'function' ? optsB.isAdultTag : () => false;

    const templates = v5 ? NAI_BLOCK_TEMPLATES_V5 : NAI_BLOCK_TEMPLATES_V4;
    const detailBlocks = v5 ? DETAIL_BLOCKS_V5 : DETAIL_BLOCKS_V4;
    // 配方自己带了画师串 / 质量词时，样本里那些写死的画师块、质量块就不要再塞一遍
    const recipeHasArtist = /artist\s*:/i.test(basePrompt);
    const recipeHasQuality = /best quality|amazing quality|masterpiece|very aesthetic|absurdres/i.test(basePrompt);
    const SAMPLE_ARTIST_BLOCK = /^(bm94199|nixeu)$/i;

    const blocks = [];
    const taken = (t) => !adultOn && isAdultTag(t) ? true : promptHasTag(basePrompt, t) || blocks.some((s) => promptHasTag(s, t));
    const push = (b) => {
      const missing = b.tags.filter((t) => !taken(t));
      if (missing.length) {
        blocks.push(fmtBlock(b.w, missing, v5));
        return true;
      }
      return false;
    };

    // token 较低时只保留学到的关键块；默认 220-280 区间下 9 块全上
    const keep = tokenMax >= 220 ? templates.length : tokenMax >= 200 ? 6 : 3;
    const budget0 = Number.isFinite(optsB.budget) ? optsB.budget : (tokenMax >= 220 ? 9 : 0);
    for (const b of templates.slice(0, keep)) {
      if (tokenMax >= 220 && blocks.length >= budget0) break;
      if (b.tags.some((t) => SAMPLE_ARTIST_BLOCK.test(t)) && recipeHasArtist) continue;
      if (b.w === 5 && b.tags.some((t) => /quality|aesthetic/i.test(t)) && recipeHasQuality) continue;
      push(b);
    }

    // 跳过了样本专属块之后块数会变少，用通用细节块补回结构厚度（不再塞死样本画师名）
    // 目标块数 = 15 − 配方已有块数（没传就按样本常见的 6 块算）
    const budget = budget0;
    const keepInBudget = tokenMax >= 220 ? Math.max(0, budget) : 0;
    for (const b of detailBlocks) {
      if (blocks.length >= keepInBudget) break;
      push(b);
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

  /* ---------------- 画面一致性：同族互斥 / 冲突词 ---------------- */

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

  /* ---------------- 词库：检索 + 维度索引 ---------------- */

  /** 角色名 / 作品名不是画风 tag，检索时排除（如 kirisame_marisa(雾雨魔理沙-东方Project)） */
  function isCharacterTag(v) {
    const n = v.n || '';
    const t = v.t || '';
    return n.includes('(') || t.includes('(') || t.includes('（');
  }

  /** 每个维度最多 90 个：模型只展示前 12，其余给 token 补齐用 */
  const DIM_BUCKET_CAP = 90;
  const ADULT_BUCKET_CAP = 400;

  const DIM_INDEX_CACHE = new WeakMap();
  function buildDimIndex(vocab) {
    if (!Array.isArray(vocab)) return {};
    const cached = DIM_INDEX_CACHE.get(vocab);
    if (cached) return cached;
    const index = {};
    for (const d of DIMENSIONS) index[d.key] = [];
    for (const v of vocab) {
      if (isCharacterTag(v)) continue;
      const cn = v.t || '';
      if (!cn) continue;
      // 成人词单独进 adult 桶，同时也进它字面对应的普通维度（开成人词时两边都能取到）
      // 成人维度单独给更大的池子：NSFW 模式只从这池里取词，90 个不够填满 token 区间
      if (v.adult && index.adult.length < ADULT_BUCKET_CAP) index.adult.push(v);
      const name = v.n || '';
      for (const d of DIMENSIONS) {
        if (d.adult) continue;
        const bucket = index[d.key];
        if (bucket.length >= DIM_BUCKET_CAP) continue;
        // 先按中文译名匹配，再按英文 tag 名兜底：没有中文译名的词也能进维度索引
        if (d.kw.some((k) => cn.includes(k)) || (d.kwEn || []).some((k) => name.includes(k))) bucket.push(v);
      }
    }
    DIM_INDEX_CACHE.set(vocab, index);
    return index;
  }

  /** 每个维度取 top n 个 tag */
  function dimensionTags(vocab, dimKey, n) {
    const bucket = buildDimIndex(vocab)[dimKey] || [];
    return bucket.slice(0, n);
  }

  /**
   * 检索候选：两层
   *   1) 描述字面命中（score 3/2/1）——最贴切，排前面
   *   2) 各维度通用高频 tag——描述没写这些维度时也保证有得挑
   * 这样候选池从原来的十几个扩到上百个，模型才可能挑出 NovelAI 规模的提示词。
   */
  function retrieveTags(idea, vocab, limit = 160, opts) {
    const list = Array.isArray(vocab) ? vocab : [];
    const text = String(idea || '').toLowerCase();
    const adultOnly = !!(opts && opts.adultOnly);
    // NSFW 模式本身就是「只要成人词」，顺手把开关一起打开
    const adultOn = adultOnly || !!(opts && opts.adult);
    if (!list.length) return [];

    const grams = new Set();
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= text.length; i++) grams.add(text.slice(i, i + n));
    }
    const chars = new Set();
    for (const ch of text) {
      if (/[\u4e00-\u9fa5]/.test(ch) && !STOP_CHARS.has(ch)) chars.add(ch);
    }

    const hits = [];
    for (const v of list) {
      if (v.adult ? !adultOn : adultOnly) continue; // 没开成人词就当它不存在；NSFW 模式下普通词也不进候选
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
    const index = buildDimIndex(list);
    for (const d of DIMENSIONS) {
      if (d.adult && !adultOn) continue;
      if (adultOnly && !d.adult) continue; // NSFW 模式不拿普通题材补候选
      // 成人维度在 NSFW 模式下独吞整个候选配额，否则 pool 太小、token 区间填不满
      const perDim = d.adult && adultOnly ? limit : Math.ceil(limit / DIMENSIONS.length) + 6;
      const bucket = (index[d.key] || []).slice(0, perDim);
      for (const v of bucket) {
        if (v.adult ? !adultOn : adultOnly) continue; // 复用的是同一个词库对象，这里也要挡一次
        if (seen.has(v.n)) continue;
        seen.add(v.n);
        out.push(v);
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  /**
   * 解析「逗号分隔的 tag 列表」——专给打标模型（BooruNL 这类只输出 tag 的模型）用。
   * 兼容换行分隔、带序号/项目符号、带下划线或空格、首尾标点。
   */
  function parseTagList(text, limit = 200) {
    const raw = String(text || '').replace(/```[\s\S]*?```/g, (m) => m.replace(/```/g, ''));
    const out = [];
    for (const part of raw.split(/[,，\n;；]/)) {
      const t = part
        .replace(/^[*\-\d.\s\)]+/, '')
        .replace(/["'`。.!?]+$/g, '')
        .trim()
        .toLowerCase();
      if (!t || t.length > 80) continue;
      const name = t.replace(/\s+/g, '_');
      if (!/^[a-z0-9_:()'&.\-]+$/.test(name)) continue;
      if (!out.includes(name)) out.push(name);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 只保留词库里真实存在的 tag，顺手把空格规范成下划线 */
  function validateTags(tags, vocabSet) {
    const set = vocabSet || new Set();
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

  function buildVocabSet(vocab) {
    return new Set((Array.isArray(vocab) ? vocab : []).map((v) => v.n));
  }

  /* ---------------- 成人词开关 ----------------
   *
   * 名单来自 data/vocab/adult.json（由 scripts/build-adult-vocab.js 生成，
   * 已排除未成年 / 强迫 / 近亲 / 猎奇词条）。词库加载后给命中的词打 v.adult 标记，
   * 检索、候选、补齐三条链路都靠这个标记决定要不要放行。
   */

  /** 给词库打成人标记；返回真正打上的条数 */
  function markAdultTags(vocab, names) {
    const set = names instanceof Set ? names : new Set(Array.isArray(names) ? names : []);
    let n = 0;
    for (const v of (Array.isArray(vocab) ? vocab : [])) {
      if (set.has(v.n)) { v.adult = true; n++; }
    }
    return n;
  }

  /** 描述里是否已经出现成人词（英文 tag 或中文译名）——auto 模式靠它判断 */
  function detectAdult(idea, vocab) {
    const text = String(idea || '').toLowerCase();
    if (!text) return false;
    const norm = normTag(text);
    for (const v of (Array.isArray(vocab) ? vocab : [])) {
      if (!v.adult) continue;
      const n = normTag(v.n);
      if (n.length >= 3 && norm.includes(n)) return true;
      const t = String(v.t || '').trim();
      if (t.length >= 2 && text.includes(t.toLowerCase())) return true;
    }
    return false;
  }

  /**
   * 成人词模式：'auto'（默认，描述里出现才开） / 'on'（总是开） / 'off'（总是关）
   * 不做额外的题材判断——开关只决定成人维度参不参与，其余规则和其他维度一样。
   */
  function adultEnabled(mode, idea, vocab) {
    const m = String(mode || 'auto');
    if (m === 'on') return true;
    if (m === 'off') return false;
    return detectAdult(idea, vocab);
  }

  /* ---------------- 别名 / 蕴含（Danbooru 元数据） ----------------
   *
   * 数据来自 scripts/fetch-danbooru-meta.js（Danbooru tag_aliases / tag_implications）。
   * 别名：模型写出了别名（longhair / blushing）时映射回正式 tag，词库命中率能上去。
   * 蕴含：像 kimono → japanese_clothes 这种「画到这个就该带那个」的关系，
   *       补进去能让提示词更完整；只在 token 还有余量时补，且不越过成人词开关。
   */

  /** 把别名换成正式 tag，并去重（顺序保留第一次出现的位置） */
  function applyAliases(tags, aliases) {
    const map = aliases || {};
    const out = [];
    for (const raw of (Array.isArray(tags) ? tags : [])) {
      const t = String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
      if (!t) continue;
      const canonical = map[t] || t;
      if (!out.includes(canonical)) out.push(canonical);
    }
    return out;
  }

  /**
   * 按蕴含关系补齐 tag。
   * @param {string[]} tags
   * @param {object} implications  { tag: [应一起出现的 tag] }
   * @param {object} opts { max, adult, isAdultTag, conflictsWith }
   */
  function expandImplications(tags, implications, opts) {
    const map = implications || {};
    const o = opts || {};
    const max = Number.isFinite(o.max) ? o.max : 12;
    const adultOn = !!o.adult;
    const isAdultTag = typeof o.isAdultTag === 'function' ? o.isAdultTag : () => false;
    const out = [...(Array.isArray(tags) ? tags : [])];
    let added = 0;
    // 「girl」「solo」这类泛词一展开就是一堆互相矛盾的颜/角色 tag，直接跳过
    const GENERIC_SUBJECT = /^(\d+)?(girl|boy|solo|other|multiple_girls|1girl|1boy)$/i;
    for (const t of [...out]) {
      if (added >= max) break;
      if (GENERIC_SUBJECT.test(String(t).trim())) continue;
      for (const implied of (map[t] || [])) {
        if (added >= max) break;
        if (out.includes(implied)) continue;
        if (!adultOn && isAdultTag(implied)) continue;
        if (out.some((x) => sameFamily(x, implied))) continue;
        out.push(implied);
        added++;
      }
    }
    return out;
  }

  /* ---------------- 维度分组 / 兜底补齐 ---------------- */

  /** 按维度把候选分组展示给模型，让它知道每个维度「有词可选」 */
  function candidatesByDimension(cands) {
    const groups = {};
    for (const d of DIMENSIONS) groups[d.key] = [];
    for (const v of (Array.isArray(cands) ? cands : [])) {
      // 成人词只进 adult 组：避免同一批词把服装/姿势维度也占满
      if (v.adult) { groups.adult.push(v); continue; }
      const cn = v.t || '';
      let assigned = false;
      for (const d of DIMENSIONS) {
        if (d.adult) continue;
        if (d.kw.some((k) => cn.includes(k))) { groups[d.key].push(v); assigned = true; }
      }
      if (!assigned) (groups.extra || (groups.extra = [])).push(v);
    }
    return groups;
  }

  /**
   * 程序兜底：模型挑少了，按维度均衡补到下限。
   * 每轮每维度最多补 1 个，且避开同族冲突，防止「5 种发色 + 3 种人数」这种脏结果。
   */
  function fillByDimension(tags, cands, mode) {
    const m = mode || MODES.strict;
    const out = [...tags];
    const groups = candidatesByDimension(cands);
    const order = [...DIMENSIONS.map((d) => d.key), 'extra'];
    // 每维最多补 2 个（发散 3 / 简洁 1）；不设上限会灌进无关细节，出鬼图
    const perDimCap = m === MODES.simple ? 1 : (m === MODES.expand ? 3 : 2);
    const perDimCount = {};
    let round = 0;
    while (out.length < m.min && round < 12) {
      let added = false;
      for (const key of order) {
        if (out.length >= m.min) break;
        if ((perDimCount[key] || 0) >= perDimCap) continue;
        const bucket = groups[key] || [];
        for (const v of bucket) {
          if (out.includes(v.n)) continue;
          if (out.some((t) => sameFamily(t, v.n))) continue;
          out.push(v.n);
          perDimCount[key] = (perDimCount[key] || 0) + 1;
          added = true;
          break; // 每轮每个维度只补一个，保证均衡
        }
      }
      if (!added) break;
      round++;
    }
    return out.slice(0, m.max);
  }

  /* ---------------- token 估算（近似 NovelAI T5 分词） ---------------- */

  /**
   * NovelAI V4.5 上限约 512 T5 token。跑不了真的 T5 tokenizer，用近似：
   *   - 逗号分隔的每个 tag 按词数计（下划线/空格分词，长词可能拆两份）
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
  function fitTagsToTokens(tags, min, max, cands, mode, minTags = 0) {
    const m = mode || MODES.strict;
    let out = [...tags];
    // 超上限：从后往前裁（保留前面的核心 tag）
    while (out.length && estimateTokens(out.join(', ')) > max) out.pop();
    const needMore = () => estimateTokens(out.join(', ')) < min || (minTags > 0 && out.length < minTags);
    if (!needMore()) return out;

    // 低于下限 / tag 数不足：按维度均衡补，直到 token 达标或候选耗尽
    const seen = new Set(out);
    const groups = candidatesByDimension(cands);
    // 候选不够时，放宽同族限制再补一轮（长提示词允许同维度多 tag），
    // 放宽轮次只保留「长度互斥」这条硬冲突。
    const hardConflict = (a, b) => /^(very_long_hair|long_hair|short_hair|medium_hair)$/.test(a) && /^(very_long_hair|long_hair|short_hair|medium_hair)$/.test(b);
    const rounds = [
      (t) => !out.some((x) => sameFamily(x, t)),   // 先严格
      (t) => !out.some((x) => hardConflict(x, t))   // 再放宽：仅挡长度互斥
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
    return out;
  }

  /* ---------------- 拼接（纯本地，不调模型） ---------------- */

  /**
   * 九段式：画师/质量权重块 → 细节权重块 → 反风格块 → 普通 tag（主体→发型→眼睛→
   * 表情→服装→姿势→背景→细节）→ 镜头/光线/构图。顺序即优先级，与 22 张样本一致。
   *
   * @param {object} o
   *   tags            普通 tag（模型挑的 + 兜底补的）
   *   recipe          配方对象（含 prompt/promptV5/negative）
   *   model           已 normalize 的模型 id（用来判 V4.5 / V5）
   *   tokenMin/Max    token 区间
   *   mode            'strict' | 'expand' | 'simple'
   *   idea            原始描述（给 retrieve 补候选用）
   *   camera/lighting/composition  镜头三件套
   *   negative        模型挑的负面词
   *   retrieve        (idea, limit) => 候选数组，用于按 token 补齐
   *   cands           已拿到的候选数组（有就不调 retrieve）
   */
  /**
 * 清洗标签：去掉表情符号 / 噪声 tag / 自相矛盾的主体数量 / 重复项。
 * 之前 assemble 直接吃模型输出，@_@、;q、6girls 这类混进去就会画出鬼图。
 */
function sanitizeTags(list) {
  const NOISE = new Set([
    'no text', 'no_translation', 'translation_request', 'english_translation',
    'twitter_username', 'artist_name', 'signature', 'watermark', 'logo',
    'commentary', 'bad_id', 'bad_twitter', 'bad_pixiv_id', 'speech_bubble',
    'english_text', 'japanese_text', 'chinese_text', 'text'
  ]);
  const out = [];
  const seen = new Set();
  let subject = null;
  for (const raw of (list || [])) {
    let t = String(raw || '').trim().replace(/\s+/g, '_').toLowerCase();
    if (!t) continue;
    if (!/^[a-z0-9_\-'&.() ]+$/.test(t)) continue;
    if (NOISE.has(t)) continue;
    if (/^[^a-z0-9]+$/.test(t)) continue;
    if (/^\d+$/.test(t)) continue;
    if (t.length > 60) continue;
    if (t.split('_').length > 8) continue;
    if (/^(\d+\+?)?(girl|boy|other)s?$/.test(t)) {
      if (subject) continue;
      subject = t;
    }
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** 模板里带了「4girls / 6girls / artist collaboration」这类多人块，
 *  单人场景照抄会直接画出鬼图，这里按主体数量剔掉。 */
function stripMultiSubject(prompt, opts) {
  const wantSingle = !(opts && opts.multi);
  let out = String(prompt || '');
  // 去掉模板里的多人数量 tag
  out = out.replace(/(^|,)\s*\d+\+?\s*(girls?|boys?)\b/gi, '$1');
  // 多人/合作类只清正向的显式数量，负权重块保留
  out = out.replace(/(^|,)\s*(multiple girls|multiple boys|crowd)\b/gi, '$1');
  // 清掉因此产生的空段
  out = out.replace(/,\s*,/g, ',').replace(/^\s*,\s*/, '').replace(/\s*,\s*$/, '');
  return out;
}

/** 最后一道闸：模板里塞进来的垃圾 tag / 多人块 / 非成人模式下的成人块，
 *  必须在这里清掉，否则出图直接是鬼图。 */
function sanitizePrompt(prompt, opts) {
  const adult = !!(opts && opts.adult);
  let out = String(prompt || '');

  // 负权重块（如 -4::artist collaboration::）是有意保留的反风格约束，不删

  // 垃圾 token（表情 / 颜文字 / 无意义符号）
  out = out.replace(/(^|,|::)\s*(@_@|:q|;q|o_o|>_<|\^_\^|x_x|:3|o3o|uwu)\s*(?=,|::|$)/gi, '$1');

  // 多人 / 合作类
  out = out.replace(/(^|,)\s*\d+\+?\s*(girls?|boys?)\b/gi, '$1');
  out = out.replace(/(^|,)\s*(artist collaboration|multiple girls|multiple boys|multiple views|crowd)\b/gi, '$1');

  // 清掉空权重块和多余逗号
  out = out.replace(/-?\d+(?:\.\d+)?::\s*::/g, '');
  out = out.replace(/,\s*,/g, ',').replace(/::\s*,/g, '::').replace(/,\s*::/g, '::');
  out = out.replace(/^\s*,\s*/, '').replace(/\s*,\s*$/, '');
  return out.trim();
}

  const PROMPT_TIERS = {
    light: { id: 'light', label: '精简', tokenMin: 70, tokenMax: 110, tagHint: '16-30' },
    normal: { id: 'normal', label: '标准', tokenMin: 110, tokenMax: 175, tagHint: '22-38' },
    rich: { id: 'rich', label: '丰富', tokenMin: 160, tokenMax: 240, tagHint: '30-48' },
    max: { id: 'max', label: '拉满', tokenMin: 220, tokenMax: 300, tagHint: '57-95' }
  };
  function tierFor(id) {
    return PROMPT_TIERS[String(id || '').toLowerCase()] || PROMPT_TIERS.normal;
  }

  const SCAFFOLD_NOISE = /\b(crying|crying_with_eyes_open|tears|eyepatch|wavy_mouth|mole_under_eye|mole_under_mouth|naughty_face|pink_lips|pout|blush_stickers|finger_to_mouth|dark-skinned_female|dark-skinned_male|demon_girl|magical_girl|fox_girl|looking_at_another|multiple_girls|multiple_boys|crowd|glasses|pantyhose|open_clothes|alternate_costume|thighhighs|hair_ornament|hair_flower|hair_ribbon|hair_bow|hairband|hairclip|sidelocks|parted_bangs|swept_bangs|eyes_visible_through_hair|half-closed_eyes|one_eye_closed|closed_eyes|blue_eyes|grey_eyes|aqua_eyes|orange_eyes)\b/g;

  /** 配方模板里塞了一堆和描述无关的细节 tag，会互相打架（鬼图主因），这里剔掉 */
  function stripNoiseFromScaffold(text) {
    let out = String(text || '');
    out = out.replace(SCAFFOLD_NOISE, '');
    out = out.replace(/,\s*,/g, ',').replace(/,\s*(?=::)/g, ' ').replace(/::\s*,/g, '::');
    out = out.replace(/\s{2,}/g, ' ').replace(/,\s*$/, '').trim();
    return out;
  }

function blocksOnly(text) {
  var blocks = String(text || '').match(/-?\d+(?:\.\d+)?::[^:]*::/g) || [];
  return blocks.join(', ');
}

function assemble(o) {
    const opt = o || {};
    const mdl = String(opt.model || 'nai-diffusion-4-5-full');
    const v5 = isV5Model(mdl);
    const recipe = opt.recipe || null;
    let tags = sanitizeTags(asArray(opt.tags).map(clean).filter(Boolean)).slice(0, 120);

    // token 区间：钳制到 [32, 512]。默认值取 22 张 NAI 原图学到的 220-280。
    const tier = opt.tier ? tierFor(opt.tier) : null;
    const tMin = Math.max(32, Math.min(512, Number(opt.tokenMin) || (tier ? tier.tokenMin : NAI_LEARNED.tokens.min)));
    const tMax = Math.max(tMin, Math.min(512, Number(opt.tokenMax) || (tier ? tier.tokenMax : NAI_LEARNED.tokens.max)));
    const mode = MODES[String(opt.mode || '')] || MODES.strict;
    // NSFW 模式：强制开成人维度，并且普通题材词不参与补齐
    const adultOnly = !!mode.adultOnly;
    const adultOn = adultOnly || !!opt.adult;

    // 别名归一 + 蕴含补齐：都在 token 预算之前做，补进来的词也吃预算
    if (opt.aliases) tags = applyAliases(tags, opt.aliases);
    if (opt.implications) {
      tags = expandImplications(tags, opt.implications, {
        max: 10,
        adult: adultOn,
        isAdultTag: opt.isAdultTag
      });
    }

    // 学到的顺序：质量/风格/画师权重块 → 细节权重块 → 反风格块 → 普通 tag。
    // V5 取 promptV5（单冒号权重），V4.5 取 prompt（双冒号权重）。
    const recipePrompt = stripNoiseFromScaffold(recipePromptFor(recipe, v5));
    const basePrompt = (opt.noFill ? blocksOnly(recipePrompt) : recipePrompt) || fmtBlock(
      5,
      v5
        ? ['best quality', 'amazing quality', 'very aesthetic', 'absurdres', 'highres']
        : ['masterpiece', 'best quality', 'very aesthetic', 'absurdres', 'highres'],
      v5
    );
    // 样本里是 15 个权重块；配方自己带的块先数出来，脚手架只补差额，避免总块数超到 20
    const recipeBlocks = countWeighted(basePrompt, v5).blocks;
    // NSFW 模式补上分级 tag，官方指南里这是显式标注项
    const withRating = mode.adultOnly && !promptHasTag(basePrompt, 'nsfw')
      ? `${basePrompt}, nsfw`
      : basePrompt;
    const scaffold = buildScaffold(withRating, v5, tMax, {
      adult: adultOn,
      isAdultTag: opt.isAdultTag,
      budget: Math.max(0, NAI_LEARNED.blocks.total - (recipeBlocks || 6))
    });

    // 固定部分（权重块 + 镜头/光线/构图）先算 token，tag 预算 = 目标区间 - 固定部分
    const fixed = [withRating, scaffold];
    if (opt.camera) fixed.push(String(opt.camera));
    if (opt.lighting) fixed.push(String(opt.lighting));
    if (opt.composition) fixed.push(String(opt.composition));
    const fixedStr = fixed.filter(Boolean).join(', ');
    const baseTokens = estimateTokens(fixedStr);
    const tagMax = Math.max(0, tMax - baseTokens);
    // 不贴着区间下限停：优先填到学到的典型 246 token（落在用户区间内）
    const targetTokens = Math.min(tMax, Math.max(tMin, NAI_LEARNED.tokens.typical));
    const tagTarget = Math.max(0, Math.min(tagMax, targetTokens - baseTokens));

    // 普通 tag 目标按样本中位 52；只在「确实不够」时才去拉词库候选（检索不便宜）
    let cands = Array.isArray(opt.cands) ? opt.cands : [];
    if (adultOnly) cands = cands.filter((v) => v && v.adult);
    else if (!adultOn) cands = cands.filter((v) => !(v && v.adult));
    const shortOfTags = () =>
      estimateTokens(tags.join(', ')) < tagTarget || tags.length < NAI_LEARNED.tags.typical - 15;
    if (!opt.noFill && !cands.length && shortOfTags() && typeof opt.retrieve === 'function') {
      try {
        const need = Math.max(mode.limit, Math.ceil(tagTarget / 2) + 60, 180);
        cands = opt.retrieve(opt.idea, Math.min(700, need), adultOn, adultOnly) || [];
      // 检索出来的候选里混着与描述无关的细节（eyepatch / dark-skinned_male / crying…），
      // 这些词进了提示词就是鬼图，先在候选层剔掉
      var NOISE_RETRIEVE = /(crying|tears|eyepatch|wavy_mouth|mole_under|naughty_face|pink_lips|pout|blush_stickers|finger_to_mouth|dark-skinned|demon_girl|magical_girl|fox_girl|multiple_girls|multiple_boys|crowd|glasses|pantyhose|open_clothes|alternate_costume|thighhighs|hair_ornament|hair_flower|hair_ribbon|hair_bow|hairband|hairclip|sidelocks|parted_bangs|swept_bangs|eyes_visible_through_hair|half-closed_eyes|one_eye_closed|closed_eyes|blue_eyes|grey_eyes|aqua_eyes|orange_eyes)/i;
      cands = cands.filter(function (c) { var n = (c && (c.n || c)) || ''; return !NOISE_RETRIEVE.test(n); });
        if (adultOnly) cands = cands.filter((v) => v && v.adult);
        else if (!adultOn) cands = cands.filter((v) => !(v && v.adult));
      } catch {
        cands = [];
      }
    }
    if (cands.length) {
      if (!opt.noFill) tags = fitTagsToTokens(tags, tagTarget, tagMax, cands, mode, tMax >= 180 ? NAI_LEARNED.tags.plainTypical : 0);
    }
    // 超上限时也要裁（即使没拉到候选）
    if (estimateTokens(tags.join(', ')) > tagMax) {
      const out = [...tags];
      while (out.length && estimateTokens(out.join(', ')) > tagMax) out.pop();
      tags = out;
    }

    // 九段式重排：人数性别 → 外观 → 服装 → 动作表情 → 环境 → 细节 → 镜头。
    // 22 张样本里 100% 是「权重块在前、普通 tag 在后」，顺序即优先级。
    const groups = candidatesByDimension(cands.length ? cands : tags.map((n) => ({ n, t: n })));
    const orderKeys = ['subject', 'hair', 'eyes', 'expression', 'clothing', 'pose', 'background', 'detail', 'adult'];
    const ordered = [];
    const used = new Set();
    for (const key of orderKeys) {
      for (const v of (groups[key] || [])) {
        if (tags.includes(v.n) && !used.has(v.n)) { ordered.push(v.n); used.add(v.n); }
      }
    }
    for (const t of tags) if (!used.has(t)) ordered.push(t);

    const parts = [withRating];
    if (scaffold) parts.push(stripNoiseFromScaffold(scaffold));
    if (ordered.length) parts.push(ordered.join(', '));
    if (opt.camera) parts.push(String(opt.camera));
    if (opt.lighting) parts.push(String(opt.lighting));
    if (opt.composition) parts.push(String(opt.composition));
    const prompt = sanitizePrompt(stripMultiSubject(parts.filter(Boolean).join(', ').replace(/,\s*,/g, ',').replace(/,(?=\S)/g, ', ').trim(), opt), opt);

    const negParts = [];
    if (recipe && recipe.negative) negParts.push(String(recipe.negative).trim());
    for (const n of asArray(opt.negative)) if (n) negParts.push(clean(n));
    const negative = [...new Set(negParts.filter(Boolean))].join(', ');

    const w = countWeighted([basePrompt, stripNoiseFromScaffold(scaffold)].filter(Boolean).join(', '), v5);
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

  /** 前端兜底估算（没有服务端返回 tokens 时用），与上面 estimateTokens 同口径 */
  const estTokens = estimateTokens;

  return {
    MODES,
    NAI_LEARNED,
    PROMPT_TIERS,
    tierFor,
    NAI_BLOCK_TEMPLATES_V4,
    NAI_BLOCK_TEMPLATES_V5,
    DIMENSIONS,
    CAMERA,
    LIGHTING,
    COMPOSITION,
    NEGATIVE_POOL,
    DETAIL_BLOCKS_V4,
    DETAIL_BLOCKS_V5,
    CONFLICTS,
    STOP_CHARS,
    asArray,
    clean,
    normTag,
    promptHasTag,
    isV5Model,
    fmtBlock,
    toV5Prompt,
    recipePromptFor,
    buildScaffold,
    countWeighted,
    sameFamily,
    dropConflicts,
    isCharacterTag,
    buildDimIndex,
    dimensionTags,
    retrieveTags,
    validateTags,
    parseTagList,
    applyAliases,
    expandImplications,
    buildVocabSet,
    markAdultTags,
    detectAdult,
    adultEnabled,
    candidatesByDimension,
    fillByDimension,
    estimateTokens,
    estTokens,
    fitTagsToTokens,
    assemble,
    stripNoiseFromScaffold,

    sanitizeTags,

    sanitizeTags
  };
});
