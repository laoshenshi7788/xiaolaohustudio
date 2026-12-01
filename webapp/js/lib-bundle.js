/* 自动打包的静态数据/逻辑模块（源 nai-studio 项目，仅浏览器适配：require -> __lib） */
window.__libs={};
function __lib(n){ return window.__libs[n]; }
;(function(){ const module={exports:{}};
'use strict';

/**
 * 提示词方法论（可执行的规则，不只是文档）
 *
 * 设计前提：调用方可能是 8B~9B 级别的小模型，写不好自由文本提示词，
 * 所以这里把「怎么写」全部编码成规则，模型只需要做「选择题」：
 *   选风格 → 选氛围 → 从候选里挑 2-3 个画师
 * 剩下的画师串权重、技法词、光线词、质量词、负面词、段落顺序，全部由这里拼。
 */

/* ------------------------------------------------------------------ */
/* 一、词汇表                                                          */
/* ------------------------------------------------------------------ */

/** 质量词：模型自己加容易画蛇添足，统一由这里给 */
const QUALITY_TAGS = {
  v55: 'best quality, amazing quality, very aesthetic, absurdres',
  v4: 'best quality, amazing quality, very aesthetic, highres, incredibly absurdres',
  v3: 'best quality, amazing quality, very aesthetic, highres'
};

/** 画法/技法词：决定"怎么画"，跟画师串互补，不要重复 */
const TECHNIQUE = {
  厚涂写实: 'thick coating, painterly, detailed skin, rich shading, depth of field',
  韩系厚涂: 'semi-realistic, thick coating, detailed face, studio lighting, elegant proportions',
  清透日系: 'clear color, soft lighting, bright ambient light, delicate details',
  赛璐璐动画: 'flat color, clear lines, sharp outlines, anime coloring',
  华丽细节: 'intricate details, ornate, elaborate background, glowing particles',
  暗调氛围: 'dark theme, muted colors, dramatic contrast, painterly',
  质感特化: 'detailed texture, fine details, soft lighting'
};

/** 光线/色调：按氛围选，直接决定成片气质 */
const LIGHTING = {
  日常: 'natural lighting, soft light, warm tones, daylight',
  夜雨: 'cinematic lighting, rainy, wet surface, cool color, moody atmosphere, night',
  黄昏: 'golden hour, sunset, warm backlight, long shadows',
  雪景: 'snow, cold color, overcast light, soft contrast',
  战斗: 'dramatic lighting, motion blur, high contrast, dust particles',
  情绪: 'dim lighting, focus on face, shallow depth of field, melancholic',
  幻想: 'ethereal lighting, glow, floating particles, volumetric light',
  科幻: 'neon lights, cyberpunk, rim light, cool color, high contrast',
  古风: 'mist, muted colors, ink wash painting, traditional media, soft light',
  室内: 'warm indoor light, lamp light, cozy',
  水下: 'underwater, caustics, blue tint, god rays'
};

/** 构图：避免小模型漏掉"半身还是全身"这种关键信息 */
const COMPOSITION = {
  半身: 'upper body, looking at viewer',
  全身: 'full body, standing',
  特写: 'close-up, portrait, looking at viewer',
  场景: 'wide shot, scenery, no humans',
  动态: 'dynamic pose, motion, from side',
  背影: 'from behind, walking away'
};

/** 负面词库：按需组合，不要无脑全塞 */
const NEGATIVE = {
  base: 'lowres, bad anatomy, bad hands, text, error, missing finger, extra digits, fewer digits, cropped, worst quality, low quality, signature, watermark, username, blurry',
  hands: 'bad hands, extra fingers, fewer fingers, mutated hands, fused fingers, extra arms, poorly drawn hands, malformed limbs',
  text: 'text, watermark, signature, username, logo, speech bubble, english text, chinese text',
  nsfw: 'nsfw, nude, nipples, explicit, sex, areola, panties, suggestive, loli, child',
  style: '3d, realistic, photorealistic, photo (medium), oil painting, sketch, monochrome',
  clean: 'blurry, jpeg artifacts, chromatic aberration, overexposed, oversaturated'
};

/** 氛围枚举：给模型选的，不给它自由发挥 */
const MOODS = ['日常', '夜雨', '黄昏', '雪景', '战斗', '情绪', '幻想', '科幻', '古风', '室内', '水下'];

const COMPOSITIONS = ['半身', '全身', '特写', '场景', '动态', '背影'];

/* ------------------------------------------------------------------ */
/* 二、画师串搭配规则                                                   */
/* ------------------------------------------------------------------ */

const COMBO_RULES = {
  size: { min: 2, max: 4, ideal: 3 },
  roles: [
    '主画师：定整体画风，权重最高，选风格最贴题的那位',
    '副画师：补质感或光影，风格要跟主画师有差异，不要同挂',
    '第三位：只在需要更多细节/装饰时加，否则两个就够'
  ],
  conflicts: [
    { a: '赛璐璐动画', b: '厚涂写实', why: '平涂硬边线稿 + 厚涂软过渡会互相打架，出图容易糊' },
    { a: '赛璐璐动画', b: '韩系厚涂', why: '同上，一个要线一个不要线' },
    { a: '华丽细节', b: '暗调氛围', why: '极繁装饰 + 低饱和暗调，容易变成一坨细节' }
  ],
  tips: [
    '两个画师通常比四个稳，第三个开始收益递减',
    '三个以上同一风格分组，画风会糊成平均值，不如只留最强的那个',
    '权重别乱加：1.0 附近几乎无感，要压就压到 0.8 以下',
    '想要某位画师的特征更强，与其加权，不如少放几个别的画师'
  ]
};

/* ------------------------------------------------------------------ */
/* 三、可执行函数                                                       */
/* ------------------------------------------------------------------ */

const styleOf = (a) => (a && a.style) || '';

/** 检查画师组合是否有明显冲突 */
function auditCombo(artists) {
  const warnings = [];
  const list = (artists || []).filter(Boolean);

  if (list.length < COMBO_RULES.size.min) {
    warnings.push('画师少于 2 个，画风容易没特点');
  }
  if (list.length > COMBO_RULES.size.max) {
    warnings.push(`画师 ${list.length} 个偏多，建议 ${COMBO_RULES.size.ideal} 个以内`);
  }

  const styles = list.map(styleOf);
  const uniq = new Set(styles);
  if (list.length >= 3 && uniq.size === 1) {
    warnings.push(`三个画师同属「${styles[0]}」，画风会糊成平均值，建议换掉一个`);
  }

  for (const c of COMBO_RULES.conflicts) {
    if (styles.includes(c.a) && styles.includes(c.b)) {
      warnings.push(`「${c.a}」和「${c.b}」冲突：${c.why}`);
    }
  }
  return warnings;
}

/** 按模型版本生成权重语法；不传权重就返回裸标签 */
function weightTag(tag, weight, model) {
  const w = Number(weight);
  if (!w || Math.abs(w - 1) < 0.001) return `artist:${tag}`;

  const m = String(model || '');
  if (m.startsWith('nai-diffusion-3')) {
    // V3：{} 加强 / [] 减弱
    return w > 1 ? `{artist:${tag}}` : `[artist:${tag}]`;
  }
  if (m.startsWith('nai-diffusion-5')) {
    // V5：权重:内容
    return `${w.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}:artist:${tag}`;
  }
  // V4 / V4.5：1.2::内容::
  return `${w.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}::artist:${tag}::`;
}

/**
 * 拼最终提示词。顺序即优先级，这是五段链：
 * 画师串 → 技法 → 光线 → 质量 → 主体 → 构图
 */
function buildPrompt(opts = {}) {
  const {
    artists = [],
    style = '',
    mood = '',
    subject = '',
    composition = '',
    model = 'nai-diffusion-5-full',
    quality = true,
    weights = false,
    extraNegative = ''
  } = opts;

  const isV5 = String(model).startsWith('nai-diffusion-5');
  const isV3 = String(model).startsWith('nai-diffusion-3');

  // 画师串：主画师权重略高，副画师压低一点
  const artistPart = artists
    .map((a, i) => {
      const tag = typeof a === 'string' ? a : a.tag;
      if (!weights) return `artist:${tag}`;
      const w = typeof a === 'object' && a.weight != null ? a.weight : i === 0 ? 1.05 : 0.9;
      return weightTag(tag, w, model);
    })
    .join(', ');

  const qualityTag = quality ? (isV5 ? QUALITY_TAGS.v55 : isV3 ? QUALITY_TAGS.v3 : QUALITY_TAGS.v4) : '';

  const parts = [
    artistPart,
    style ? TECHNIQUE[style] || style : '',
    mood ? LIGHTING[mood] || '' : '',
    qualityTag,
    subject,
    composition ? COMPOSITION[composition] || composition : ''
  ].filter(Boolean);

  // 去掉完全重复的条目（比如光线词和主体里都写了 night）
  const seen = new Set();
  const deduped = parts
    .join(', ')
    .split(/,\s*/)
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => {
      const k = t.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

  const neg = [NEGATIVE.base, extraNegative].filter(Boolean).join(', ');

  return { prompt: deduped.join(', '), negative: neg };
}

/** 从中文描述里猜氛围（确定性规则，弱模型不用参与） */
function inferMood(text) {
  const t = String(text || '');
  const rules = [
    [/雪/, '雪景'],
    [/雨/, '夜雨'],
    [/夜/, '夜雨'],
    [/黄昏|夕阳|傍晚/, '黄昏'],
    [/战|打斗|厮杀|对峙/, '战斗'],
    [/血|哭|悲|孤|寂/, '情绪'],
    [/幻|魔法|精灵|仙境/, '幻想'],
    [/赛博|机械|义肢|未来|机甲/, '科幻'],
    [/古|武侠|剑|汉服|仙侠|寺|客栈/, '古风'],
    [/室内|房间|卧|榻/, '室内'],
    [/水下|海底/, '水下']
  ];
  for (const [re, mood] of rules) if (re.test(t)) return mood;
  return '日常';
}

/** 从中文描述里猜构图 */
function inferComposition(text) {
  const t = String(text || '');
  if (/特写|脸|表情|肖像/.test(t)) return '特写';
  if (/全身|立绘|站在/.test(t)) return '全身';
  if (/背影|背对/.test(t)) return '背影';
  if (/战斗|奔跑|跃|挥/.test(t)) return '动态';
  if (/风景|空镜|背景|无人/.test(t)) return '场景';
  return '半身';
}

/* ------------------------------------------------------------------ */
/* 四、给模型看的说明书                                                 */
/* ------------------------------------------------------------------ */

const METHODOLOGY_MD = `# NovelAI 提示词方法论

## 一、正向提示词是一条五段链，顺序就是优先级

\`\`\`
画师串 → 画法技法 → 光线色调 → 质量词 → 主体(人物/动作/场景) → 构图
\`\`\`

越靠前影响越大。换画风只改前两段，换构图只改最后一段，中间三段基本不动。

## 二、画师串怎么搭

1. **数量**：2 个最稳，3 个是上限，4 个开始互相稀释。
2. **分工**：1 个主画师定画风（风格最贴题的），1 个副画师补质感或光影。
3. **要异质**：副画师跟主画师不要同一挂。全是厚涂会糊，全是平涂会平。
4. **别硬加权**：1.0 附近几乎无感；真要压就压到 0.8 以下。想让某位更突出，少放别的画师比加权有效。
5. **冲突组合**（实测容易翻车）：
   - 赛璐璐动画 + 厚涂写实 → 一个要硬线稿一个不要，互相打架
   - 华丽细节 + 暗调氛围 → 极繁装饰配低饱和，容易糊成一坨

## 三、权重语法按模型版本不同

| 模型 | 加强 | 减弱 |
| --- | --- | --- |
| V5 | \`1.2:artist:x\` | \`0.8:artist:x\` |
| V4.5 / V4 | \`1.2::artist:x::\` | \`0.8::artist:x::\` |
| V3 | \`{artist:x}\` | \`[artist:x]\` |

写错版本等于没写。

## 四、正面提示词各段怎么写

- **画法技法**：thick coating（厚涂）/ flat color（平涂）/ clear lines（清晰线稿）/ no lineart（无轮廓线）
- **光线色调**：cinematic lighting / volumetric lighting / rim light / golden hour / cool color
- **质量词**：best quality, amazing quality, very aesthetic, absurdres —— 这四个够了，别堆十个
- **主体**：先写人数（1girl / 1boy / 2girls），再写发色瞳色、服装、动作、场景
- **构图**：upper body / full body / close-up / wide shot

## 五、负面提示词

只写真的会出问题的，不要无脑全塞（塞太多会削掉细节）：

\`\`\`
基础修复：lowres, bad anatomy, bad hands, text, error, worst quality, low quality, signature, watermark, blurry
专治手崩：bad hands, extra fingers, fewer fingers, mutated hands, fused fingers, extra arms
去文字水印：text, watermark, signature, logo, speech bubble
\`\`\`

注意：想让画面有分镜就正面写 \`multiple views\`，**不要**写进负面。缺什么用 \`no xxx\` 在正面补（如 \`no text\`）。

## 六、给弱模型的推荐流程

先想清楚一件事：**能用成品配方就不要自己搭**。库里 26 组配方都是实测过的成品串，权重、顺序、负面都调好了，
直接套用再补主体，比现场拼十个画师稳得多。

### 路线 A：套配方（最稳，推荐 8B~14B）

1. \`GET /api/tools/list_recipes?category=水墨\` —— 看有哪些配方
2. \`POST /api/tools/apply_recipe {"id":"ink-wuxia","subject":"1girl, solo, hanfu, holding sword"}\`
   —— 返回拼好的完整提示词
3. 拿去 \`/api/v1/generate\`

模型只需要选一个 id + 写主语，几乎不会出错。

### 路线 B：自己搭（模型较强时）

1. \`GET /api/tools/search_artist?q=<中文关键词>\` —— 先搜画师，拿到带风格描述的候选
2. 从候选里挑 2-3 个，注意别选同一风格分组的
3. \`POST /api/tools/build_prompt\` —— 把画师、风格、氛围、主体交给服务端拼装
4. 用返回的 prompt / negative 调 \`/api/v1/generate\`

### 路线 C：一句话全自动

\`POST /api/v1/auto {"idea":"雨夜古寺女剑客","recipeId":"ink-wuxia"}\` —— 配方定风格，主体由服务端从中文翻译。
`;

module.exports = {
  QUALITY_TAGS,
  TECHNIQUE,
  LIGHTING,
  COMPOSITION,
  NEGATIVE,
  MOODS,
  COMPOSITIONS,
  COMBO_RULES,
  METHODOLOGY_MD,
  auditCombo,
  weightTag,
  buildPrompt,
  inferMood,
  inferComposition
};

window.__libs["methodology"]=module.exports; })();
;(function(){ const module={exports:{}};
/**
 * 官方质量词与负面词预设（按模型版本区分）
 *
 * 来源：st-chatu8 插件里的 AQT / UCP 表（作者整理的 NovelAI 官方推荐值）。
 * 这块比通用的负面词池靠谱得多——不同模型版本需要的负面词不一样，
 * 比如 V4.5 Full 要防 film grain 和 dithering，V5 要防 sepia 和 white haze。
 */

const QUALITY = {
  'nai-diffusion-4-5-full': {
    label: 'V4.5 Full',
    aqt: 'very aesthetic, masterpiece, no text',
    ucp: {
      heavy:
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
      light:
        'lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page',
      human:
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
      furry:
        '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-4-5-curated': {
    label: 'V4.5 Curated',
    aqt: 'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general',
    ucp: {
      heavy:
        'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
      light:
        'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
      human:
        'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page',
      furry:
        '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-4-full': {
    label: 'V4 Full',
    aqt: 'no text, best quality, very aesthetic, absurdres',
    ucp: {
      heavy:
        'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page',
      light: 'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, white blank page, blank page'
    }
  },
  'nai-diffusion-5-full': {
    label: 'V5 Full',
    aqt: 'very aesthetic, amazing quality, no text',
    ucp: {
      heavy:
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
      light: 'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
      human:
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
      furry:
        '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic'
    }
  },
  'nai-diffusion-5-curated': {
    label: 'V5 Curated',
    aqt: 'very aesthetic, masterpiece, no text',
    ucp: {
      heavy:
        'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page'
    }
  },
  'nai-diffusion-3': {
    label: 'V3',
    aqt: 'best quality, amazing quality, very aesthetic, absurdres',
    ucp: {
      heavy:
        'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]',
      light: 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing',
      human:
        'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad anatomy, bad hands, @_@, mismatched pupils, heart-shaped pupils, glowing eyes'
    }
  }
};

/** 取某个模型的质量词；不认识就退回 V4.5 Full 的 */
function qualityOf(model) {
  return (QUALITY[model] || QUALITY['nai-diffusion-4-5-full']).aqt;
}

/** 取某个模型的负面词，intensity: heavy / light / human / furry */
function negativeOf(model, intensity = 'heavy') {
  const q = QUALITY[model] || QUALITY['nai-diffusion-4-5-full'];
  return q.ucp[intensity] || q.ucp.heavy || '';
}

/** 把模型 id 归一化（区分 curated 和 full） */
function normalizeModel(model) {
  const m = String(model || '').trim();
  if (QUALITY[m]) return m;
  if (/5/.test(m)) return m.includes('curated') ? 'nai-diffusion-5-curated' : 'nai-diffusion-5-full';
  if (/4-5/.test(m) || /4\.5/.test(m)) return m.includes('curated') ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full';
  if (/nai-diffusion-4/.test(m)) return 'nai-diffusion-4-full';
  if (/nai-diffusion-3/.test(m)) return 'nai-diffusion-3';
  return 'nai-diffusion-4-5-full';
}

module.exports = { QUALITY, qualityOf, negativeOf, normalizeModel };

window.__libs["quality-presets"]=module.exports; })();
;(function(){ const module={exports:{}};
'use strict';

/**
 * 画风预设 / 画师串 / 提示词模板 / 负面预设
 * 说明：
 *  - artists 字段是"画师串"，是控制画风的主力，会拼在正向提示词最前面。
 *  - style 字段是配套的画法/光线/技法词，决定"怎么画"，跟着画师串后面。
 *  - 最终 input = artists + ", " + style + ", " + 主体提示词
 *  - 画师名按 Danbooru tag 书写（小写、括号补充名照抄），大小写不敏感。
 */

const STYLE_PRESETS = [
  {
    id: 'cinematic-thick',
    name: '厚涂 · 影视光',
    note: '最稳的"贵图"画风，光感强、皮肤质感好，适合人像与立绘',
    artists: 'artist:wlop, artist:bafu, artist:wanke',
    style:
      'thick coating, dramatic lighting, cinematic lighting, volumetric lighting, rich colors, detailed skin, depth of field',
    tags: ['人像', '氛围', '稳']
  },
  {
    id: 'clear-anime',
    name: '清透 · 日系插画',
    note: '干净通透、颜色亮，日常/少女向首选',
    artists: 'artist:atdan, artist:mignon, artist:rella',
    style:
      'clear color, bright ambient light, soft lighting, delicate details, pastel colors, glossy skin',
    tags: ['清透', '少女', '日常']
  },
  {
    id: 'cel-anime',
    name: '赛璐璐 · 动画质感',
    note: '硬边线稿 + 平涂，最接近 TV 动画截图',
    artists: 'artist:tsunako, artist:shirabi, artist:hisasi',
    style:
      'flat color, clear lines, sharp outlines, anime coloring, anime screencap, vibrant colors',
    tags: ['动画', '平涂', '线稿']
  },
  {
    id: 'kr-thick',
    name: '韩系厚涂 · 精致立绘',
    note: '半写实五官 + 厚涂上色，手游立绘感',
    artists: 'artist:ciloranko, artist:ask (askzy), artist:liduke',
    style:
      'semi-realistic, thick coating, detailed face, rich shading, elegant proportions, studio lighting',
    tags: ['立绘', '半写实', '手游']
  },
  {
    id: 'cyber-cold',
    name: '机械 · 赛博冷调',
    note: '冷色高对比、机械结构清楚，适合科幻/都市',
    artists: 'artist:huke, artist:redjuice, artist:neco',
    style:
      'cyberpunk, neon lights, cool color, mechanical details, sharp lines, high contrast',
    tags: ['科幻', '冷调', '机械']
  },
  {
    id: 'ink-wuxia',
    name: '水墨 · 暗黑武侠',
    note: '水墨质感 + 强明暗，古风武侠场景/人物',
    artists: 'artist:yoshitaka amano, artist:wlop',
    style:
      'ink wash painting, sumi-e, chinese ink painting, muted colors, mist, dramatic contrast, traditional media, wuxia, flowing robes',
    tags: ['古风', '水墨', '武侠']
  },
  {
    id: 'soft-girl',
    name: '柔和 · 少女杂志',
    note: '低对比柔光 + 胶片颗粒，安静情绪片',
    artists: 'artist:kantoku, artist:misaki kurehito, artist:yashiro azuki',
    style:
      'soft light, gentle expression, film grain, warm tones, minimal background, fashion magazine',
    tags: ['柔光', '情绪', '胶片']
  },
  {
    id: 'ornate-fantasy',
    name: '华丽幻想 · 高细节',
    note: '信息量爆炸的奇幻风，服饰/背景细节多',
    artists: 'artist:rella, artist:wagashi (dagashiya), artist:ciloranko',
    style:
      'intricate details, ornate, fantasy, glowing particles, elaborate background, jewelry, painterly',
    tags: ['奇幻', '高细节', '华丽']
  },
  {
    id: 'figure-3d',
    name: '3D · 手办质感',
    note: '不要画师串，纯靠 3D/写实词堆出来，出粘土小人很准',
    artists: '',
    style:
      '(1.75::3d, blender (medium), 1.8::realistic, detailed skin, detailed texture, figure stage, subsurface scattering), white background, simple background',
    tags: ['3D', '手办', '写实']
  }
];

const PROMPT_TEMPLATES = [
  {
    id: 'portrait',
    name: '单人半身立绘',
    prompt:
      '1girl, solo, looking at viewer, upper body, standing, simple background, high complexity, 1.4:detailed eyes'
  },
  {
    id: 'wuxia-scene',
    name: '武侠 · 竹林',
    prompt:
      '1girl, solo, hanfu, long black hair, holding sword, bamboo forest, mist, falling leaves, full body, dynamic pose, ancient china, high complexity'
  },
  {
    id: 'wuxia-inn',
    name: '武侠 · 客栈夜谈',
    prompt:
      '1girl, 1boy, indoors, old wooden inn, candle light. She sits sideways on the table edge with one leg crossed, sword resting against her knee, and glances up at him while he pours wine into her cup. Warm candlelight, dust in the air, medium shot, high complexity'
  },
  {
    id: 'vn-bg',
    name: '视觉小说背景',
    prompt:
      'no humans, visual novel background, ancient chinese courtyard, stone path, lanterns, night, moonlight, detailed scenery'
  },
  {
    id: 'poster',
    name: '平面海报',
    prompt:
      '1girl, solo, poster, minimalism, bold colors, geometric background, clean lines, negative space, graphic design'
  }
];

const NEGATIVE_PRESETS = [
  {
    id: 'standard',
    name: '常规修复',
    value:
      'lowres, bad anatomy, bad hands, text, error, missing finger, extra digits, fewer digits, cropped, worst quality, low quality, low score, bad score, average score, signature, watermark, username, blurry'
  },
  {
    id: 'hands',
    name: '专治手崩',
    value:
      'bad hands, extra fingers, fewer fingers, mutated hands, fused fingers, extra arms, poorly drawn hands, malformed limbs, missing fingers'
  },
  {
    id: 'sfw',
    name: '全年龄屏蔽',
    value:
      'nsfw, nude, nipples, explicit, sex, areola, cameltoe, panties, cleavage, suggestive, loli, child'
  },
  {
    id: 'text',
    name: '去文字水印',
    value:
      'text, signature, watermark, username, logo, letterboxing, border, speech bubble, english text, chinese text, japanese text'
  }
];

const MODELS = [
  { id: 'nai-diffusion-5-full', label: 'V5 Full', group: 'V5', note: '最强，2026-07 数据集' },
  { id: 'nai-diffusion-5-curated', label: 'V5 Curated', group: 'V5', note: '更干净的数据集' },
  { id: 'nai-diffusion-4-5-full', label: 'V4.5 Full', group: 'V4.5', note: '画师串手感最熟' },
  { id: 'nai-diffusion-4-5-curated', label: 'V4.5 Curated', group: 'V4.5', note: 'V4.5 精选' },
  { id: 'nai-diffusion-4-full', label: 'V4 Full', group: 'V4', note: '旧版' },
  { id: 'nai-diffusion-3', label: 'V3', group: 'V3', note: '老模型，权重语法不同' }
];

const SIZE_PRESETS = [
  { id: '832x1216', label: '竖图 832×1216', w: 832, h: 1216, free: true },
  { id: '1216x832', label: '横图 1216×832', w: 1216, h: 832, free: true },
  { id: '1024x1024', label: '方图 1024×1024', w: 1024, h: 1024, free: true },
  { id: '768x1024', label: '轻量 768×1024', w: 768, h: 1024, free: true },
  { id: '512x768', label: '快速 512×768', w: 512, h: 768, free: true },
  { id: '1472x1472', label: '大图 1472×1472（扣点数）', w: 1472, h: 1472, free: false },
  { id: '1920x1080', label: '壁纸 1920×1080（扣点数）', w: 1920, h: 1080, free: false }
];

module.exports = {
  STYLE_PRESETS,
  PROMPT_TEMPLATES,
  NEGATIVE_PRESETS,
  MODELS,
  SIZE_PRESETS
};

window.__libs["presets"]=module.exports; })();
;(function(){ const module={exports:{}};
'use strict';

/**
 * 画师库
 *
 * 字段说明：
 *   tag      Danbooru 画师标签，也就是 NovelAI 里 `artist:` 后面那个名字（大小写不敏感）
 *   cn       中文显示名
 *   style    风格归类，用于筛选
 *   desc     一句话风格描述（给人和给模型看的都是它）
 *   kw       中文检索关键词，用户用中文搜也能命中
 *   weight   建议权重，1.0 表示不用加权
 *   hot      热度（0-100），仅用于排序
 *
 * 说明：这些 tag 都是社区里长期在用的画师名。Danbooru 的标签会变，
 * 页面上提供「联网校验」按钮，可以实时查这个 tag 在 Danbooru 上是否存在。
 * 想加自己的画师：编辑本文件，或在 data/artists.custom.json 里追加（格式相同）。
 */

const CATALOG = [
  /* ---------------- 厚涂 / 半写实 ---------------- */
  {
    tag: 'wlop',
    cn: 'WLOP',
    style: '厚涂写实',
    desc: '影视级打光，布料与空气感极强，皮肤通透，最稳的"贵图"画风',
    kw: ['厚涂', '光影', '人像', '大气', '电影感', '血', '战斗', '雨'],
    weight: 1.0,
    hot: 98
  },
  {
    tag: 'wanke',
    cn: '万可',
    style: '厚涂写实',
    desc: '笔触厚重，色块概括，氛围浓郁，偏绘画感',
    kw: ['厚涂', '色块', '氛围', '笔触'],
    weight: 1.0,
    hot: 86
  },
  {
    tag: 'ask (askzy)',
    cn: 'ASK',
    style: '厚涂写实',
    desc: '红黑白高对比，剪影清晰，设计感强',
    kw: ['厚涂', '对比', '设计', '剪影'],
    weight: 1.0,
    hot: 88
  },
  {
    tag: 'ciloranko',
    cn: 'Ciloranko',
    style: '韩系厚涂',
    desc: '精致五官，冷调肤质，手游立绘质感',
    kw: ['韩系', '立绘', '半写实', '手游'],
    weight: 1.0,
    hot: 90
  },
  {
    tag: 'liduke',
    cn: 'Liduke',
    style: '厚涂写实',
    desc: '细节密度高，金属与织物质感扎实',
    kw: ['厚涂', '细节', '质感'],
    weight: 1.0,
    hot: 80
  },
  {
    tag: 'guweiz',
    cn: 'Guweiz',
    style: '厚涂写实',
    desc: '电影感打光，暗部层次丰富，偏写实',
    kw: ['写实', '光影', '电影感', '暗部'],
    weight: 1.0,
    hot: 82
  },
  {
    tag: 'bafu',
    cn: 'Bafu',
    style: '厚涂写实',
    desc: '前卫配色，笔触粗放，适合做风格化底子',
    kw: ['厚涂', '配色', '风格化'],
    weight: 0.9,
    hot: 72
  },
  {
    tag: 'tony taka',
    cn: 'Tony',
    style: '厚涂写实',
    desc: '圆润人体，暖光，经典商业插画质感',
    kw: ['厚涂', '暖光', '商业', '人体'],
    weight: 1.0,
    hot: 78
  },
  {
    tag: 'ogipote',
    cn: 'Ogipote',
    style: '厚涂写实',
    desc: '体积感强，暖调肤质，少女厚涂',
    kw: ['厚涂', '少女', '体积感'],
    weight: 0.9,
    hot: 70
  },
  {
    tag: 'nardack',
    cn: 'Nardack',
    style: '厚涂写实',
    desc: '浓郁配色，幻想氛围，装饰性强',
    kw: ['厚涂', '幻想', '浓郁'],
    weight: 0.9,
    hot: 68
  },

  /* ---------------- 清透 / 日系 ---------------- */
  {
    tag: 'atdan',
    cn: 'Atdan',
    style: '清透日系',
    desc: '干净通透，光斑与空气感强，颜色明亮',
    kw: ['清透', '明亮', '空气感', '干净'],
    weight: 1.0,
    hot: 92
  },
  {
    tag: 'mignon',
    cn: 'Mignon',
    style: '清透日系',
    desc: '极柔光，肌肤通透，慵懒氛围',
    kw: ['柔光', '肌肤', '氛围', '柔软'],
    weight: 1.0,
    hot: 88
  },
  {
    tag: 'kantoku',
    cn: 'カントク',
    style: '清透日系',
    desc: '淡雅配色，柔焦，日常感强',
    kw: ['柔和', '淡色', '日常', '柔焦'],
    weight: 1.0,
    hot: 84
  },
  {
    tag: 'misaki kurehito',
    cn: '三崎くらひろ',
    style: '清透日系',
    desc: '细腻线条，暖色肤质，柔和过渡',
    kw: ['柔和', '细腻', '暖色'],
    weight: 0.9,
    hot: 76
  },
  {
    tag: 'yashiro azuki',
    cn: '矢代あずき',
    style: '清透日系',
    desc: '明亮眼妆，通透上色，少女感',
    kw: ['清亮', '少女', '眼妆'],
    weight: 0.9,
    hot: 74
  },
  {
    tag: 'torino aqua',
    cn: 'とりのあくあ',
    style: '清透日系',
    desc: '高明度蓝天，通透水感，夏日氛围',
    kw: ['清透', '蓝天', '夏日', '水感'],
    weight: 0.9,
    hot: 75
  },
  {
    tag: 'rurudo',
    cn: 'rurudo',
    style: '清透日系',
    desc: '柔焦浅色，梦幻感，适合少女特写',
    kw: ['柔光', '梦幻', '浅色'],
    weight: 0.9,
    hot: 73
  },
  {
    tag: 'namie',
    cn: 'namie',
    style: '清透日系',
    desc: '干净构图，清爽配色，设计感',
    kw: ['清透', '设计', '干净'],
    weight: 0.9,
    hot: 70
  },
  {
    tag: 'anmi',
    cn: 'Anmi',
    style: '清透日系',
    desc: '干净通透，柔和配色，少女向',
    kw: ['清透', '少女', '柔和'],
    weight: 0.9,
    hot: 72
  },
  {
    tag: 'hiten',
    cn: 'Hiten',
    style: '清透日系',
    desc: '柔焦光影，细腻肤质，日系轻小说感',
    kw: ['柔光', '细腻', '轻小说'],
    weight: 0.9,
    hot: 70
  },

  /* ---------------- 赛璐璐 / 动画 ---------------- */
  {
    tag: 'tsunako',
    cn: 'つなこ',
    style: '赛璐璐动画',
    desc: '硬边线稿，标准 TV 动画上色',
    kw: ['赛璐璐', '动画', '平涂', '线稿'],
    weight: 1.0,
    hot: 82
  },
  {
    tag: 'shirabi',
    cn: 'しらび',
    style: '赛璐璐动画',
    desc: '干净线稿，清透阴影，动画质感',
    kw: ['赛璐璐', '清亮', '线稿'],
    weight: 1.0,
    hot: 80
  },
  {
    tag: 'hisasi',
    cn: 'Hisasi',
    style: '赛璐璐动画',
    desc: '平涂与厚涂混合，明快配色',
    kw: ['平涂', '明快', '混合'],
    weight: 0.9,
    hot: 76
  },
  {
    tag: 'kishida mel',
    cn: '岸田メル',
    style: '赛璐璐动画',
    desc: '柔光平涂，通透肤色，治愈系',
    kw: ['平涂', '治愈', '柔光'],
    weight: 0.9,
    hot: 74
  },
  {
    tag: 'buriki',
    cn: 'ブリキ',
    style: '赛璐璐动画',
    desc: '低饱和，纤细线条，清淡',
    kw: ['赛璐璐', '低饱和', '纤细'],
    weight: 0.9,
    hot: 68
  },
  {
    tag: 'pako',
    cn: 'pako',
    style: '赛璐璐动画',
    desc: '稳定线条，游戏卡面质感',
    kw: ['动画', '卡面', '稳定'],
    weight: 0.9,
    hot: 66
  },
  {
    tag: 'shigure ui',
    cn: '時雨羽衣',
    style: '赛璐璐动画',
    desc: '明亮配色，可爱变形，轻快',
    kw: ['明亮', '可爱', '轻快'],
    weight: 0.8,
    hot: 64
  },

  /* ---------------- 华丽 / 高细节 ---------------- */
  {
    tag: 'rella',
    cn: 'Rella',
    style: '华丽细节',
    desc: '极繁服饰与光效，透明质感，信息量爆炸',
    kw: ['华丽', '高细节', '光效', '透明'],
    weight: 1.0,
    hot: 95
  },
  {
    tag: 'fuzichoco',
    cn: '藤ちょこ',
    style: '华丽细节',
    desc: '高饱和和风，金箔与花纹，装饰性强',
    kw: ['和风', '华丽', '高饱和', '花纹', '古风', '和风'],
    weight: 1.0,
    hot: 85
  },
  {
    tag: 'mika pikazo',
    cn: 'Mika Pikazo',
    style: '华丽细节',
    desc: '高饱和荧光撞色，波普感',
    kw: ['高饱和', '波普', '撞色', '荧光'],
    weight: 1.0,
    hot: 80
  },
  {
    tag: 'kuroboshi kouhaku',
    cn: '黒星紅白',
    style: '华丽细节',
    desc: '清爽线条，奇幻设定，装备细节好',
    kw: ['奇幻', '清爽', '设定'],
    weight: 0.9,
    hot: 76
  },
  {
    tag: 'lack',
    cn: 'Lack',
    style: '华丽细节',
    desc: '锐利构图，戏剧化光影，强对比',
    kw: ['对比', '设计', '戏剧'],
    weight: 1.0,
    hot: 78
  },
  {
    tag: 'yoneyama mai',
    cn: '米山舞',
    style: '华丽细节',
    desc: '强动态，色块流动，舞台感',
    kw: ['动态', '色块', '舞台'],
    weight: 1.0,
    hot: 82
  },
  {
    tag: 'terada tera',
    cn: '寺田てら',
    style: '华丽细节',
    desc: '甜美变形，鲜明配色，插画海报感',
    kw: ['甜美', '撞色', '海报'],
    weight: 0.8,
    hot: 64
  },
  {
    tag: 'qys3',
    cn: 'QYS3',
    style: '华丽细节',
    desc: '大色块，版式感强，极简设计',
    kw: ['极简', '版式', '大色块'],
    weight: 0.8,
    hot: 58
  },

  /* ---------------- 暗调 / 氛围 ---------------- */
  {
    tag: 'modare',
    cn: 'Modare',
    style: '暗调氛围',
    desc: '阴郁冷调，雾气质感，情绪向',
    kw: ['暗调', '氛围', '雾气', '冷', '雨', '夜', '阴郁'],
    weight: 1.0,
    hot: 78
  },
  {
    tag: 'yoshitaka amano',
    cn: '天野喜孝',
    style: '暗调氛围',
    desc: '幻想油画，飘逸线条，装饰性极强，暗黑幻想',
    kw: ['油画', '幻想', '装饰', '暗黑', '水墨', '古风', '武侠', '剑', '寺庙'],
    weight: 1.0,
    hot: 80
  },
  {
    tag: 'huke',
    cn: 'huke',
    style: '暗调氛围',
    desc: '冷色调，机械与少女反差，锐利',
    kw: ['冷调', '机械', '锐利', '反差', '夜', '血', '战斗'],
    weight: 1.0,
    hot: 84
  },
  {
    tag: 'redjuice',
    cn: 'redjuice',
    style: '暗调氛围',
    desc: '强对比，风格化笔触，概念感',
    kw: ['对比', '风格化', '概念'],
    weight: 1.0,
    hot: 79
  },
  {
    tag: 'neco',
    cn: 'neco',
    style: '暗调氛围',
    desc: '极简冷淡，机能风服装，疏离感',
    kw: ['机能', '冷淡', '极简', '服装', '赛博', '机械', '都市'],
    weight: 1.0,
    hot: 80
  },
  {
    tag: 'saitom',
    cn: 'saitom',
    style: '暗调氛围',
    desc: '未来感装备，冷光，科幻设定',
    kw: ['科幻', '机能', '未来'],
    weight: 0.9,
    hot: 68
  },

  /* ---------------- 其余常用 ---------------- */
  {
    tag: 'kedama milk',
    cn: 'けだまみるく',
    style: '质感特化',
    desc: '毛发与柔软织物极细腻，绒毛质感',
    kw: ['绒毛', '质感', '织物'],
    weight: 0.8,
    hot: 60
  },
  {
    tag: 'wagashi (dagashiya)',
    cn: '和菓子',
    style: '质感特化',
    desc: '低饱和和风，静谧氛围',
    kw: ['和风', '淡雅', '静谧'],
    weight: 0.9,
    hot: 68
  },
  {
    tag: 'danimaru',
    cn: 'だにまる',
    style: '质感特化',
    desc: '明快上色，圆润人体，轻快',
    kw: ['明亮', '圆润', '轻快'],
    weight: 0.8,
    hot: 62
  },
  {
    tag: 'karory',
    cn: 'karory',
    style: '质感特化',
    desc: '安定线条，柔和阴影，标准美少女',
    kw: ['柔和', '安定', '美少女'],
    weight: 0.8,
    hot: 62
  },
  {
    tag: 'greatmosu',
    cn: 'greatmosu',
    style: '质感特化',
    desc: '强体积感，暗部通透，厚涂底子好',
    kw: ['厚涂', '体积', '暗部'],
    weight: 0.8,
    hot: 60
  },
  {
    tag: 'marushin (denwa0214)',
    cn: 'まるしん',
    style: '质感特化',
    desc: '轻量厚涂，日常少女，柔软',
    kw: ['轻厚涂', '日常', '柔软'],
    weight: 0.8,
    hot: 58
  },
  {
    tag: 'nanahara fuyuki',
    cn: '七原ふゆき',
    style: '质感特化',
    desc: '通透上色，明快光感',
    kw: ['清亮', '光感', '通透'],
    weight: 0.8,
    hot: 60
  },
  {
    tag: 'rourou (been)',
    cn: 'ろうろう',
    style: '质感特化',
    desc: '柔光厚涂，细腻肤质',
    kw: ['柔和', '厚涂', '肤质'],
    weight: 0.8,
    hot: 58
  },
  {
    tag: 'ritzchrono',
    cn: 'ritzchrono',
    style: '厚涂写实',
    desc: '影视打光，整体色调统一，画面干净',
    kw: ['电影感', '厚涂', '色调'],
    weight: 0.9,
    hot: 66
  }
];

/** 风格分类（用于筛选，顺序即展示顺序） */
const STYLE_GROUPS = [
  '厚涂写实',
  '韩系厚涂',
  '清透日系',
  '赛璐璐动画',
  '华丽细节',
  '暗调氛围',
  '质感特化'
];

module.exports = { CATALOG, STYLE_GROUPS };

window.__libs["artists"]=module.exports; })();
;(function(){ const module={exports:{}};
'use strict';

/**
 * 画师串配方库
 *
 * 来源：
 *   1. 用户提供的《画师集合.xlsx》（26 组实测配方，每组带效果图）。
 *   2. zhangsan 大佬的 nai4 画师串预设（17 组，source = "zhangsan nai4 预设"）。
 * 每一条都是**成品串**——权重已经调好、顺序已经排好，直接用，不要拆开重组。
 *
 * 结构说明：
 *   prompt    原始正向串（含 N::xxx:: 权重语法，属于 V4.5 / V5 通用写法）
 *   negative  该配方配套的负面；为空表示沿用通用负面
 *   artists   解析出的画师与权重，方便检索与展示
 *   category  归类，用于分组
 *   source    来源标注
 *
 * 用法：整段替换主体提示词，不要再叠加画师串，否则权重会翻倍。
 */

const RECIPES = [
  {
    "id": "r3d-basic",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 写实人像 · 基础",
    "category": "3D写实",
    "note": "jagercoke 领衔的 3D 人像线，-5 压死 2D，出真人质感",
    "source": "画师集合.xlsx 第 2 行",
    "artists": [
      {
        "tag": "jagercoke",
        "w": 1.75
      },
      {
        "tag": "tangerine_(dudu)",
        "w": 1.55
      },
      {
        "tag": "nixeu",
        "w": 1.15
      },
      {
        "tag": "naohiro_ito",
        "w": 0.65
      },
      {
        "tag": "bm94199",
        "w": 1.25
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::, 1.75::Artist:jagercoke ::,1.55::Artist:tangerine_(dudu) ::, 1.15::Artist:nixeu ::, 0.65::Artist:naohiro_ito ::,1.25::Artist:bm94199 ::,1.05::artist:seven_(sixplusone) ::,-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "low quality, worst quality,artist collaboration ,bad anatomy,extra fingers,extra legs, missing legs, missing fingers, unnatural body, bad proportions, deformed hands, unrealistic eyes, plastic skin, doll-like, blurry background, poorly drawn face, text, watermark, abstract background, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic, 1.75:Artist:jagercoke,1.55:Artist:tangerine_(dudu), 1.15:Artist:nixeu, 0.65:Artist:naohiro_ito,1.25:Artist:bm94199,1.05:artist:seven_(sixplusone),-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "r3d-light",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 写实人像 · 轻量",
    "category": "3D写实",
    "note": "同上精简版，画师少、更稳、不容易糊",
    "source": "画师集合.xlsx 第 3 行",
    "artists": [
      {
        "tag": "tangerine_(dudu)",
        "w": 1.35
      },
      {
        "tag": "jagercoke",
        "w": 1.15
      },
      {
        "tag": "nixeu",
        "w": 1.15
      },
      {
        "tag": "ria_(baka-neearts)",
        "w": 0.65
      }
    ],
    "prompt": "best quality, masterpiece, \n2.00::3D ::,\n1.35::Artist:tangerine_(dudu) ::,\n1.15::Artist:jagercoke ::,\n1.15::Artist:nixeu ::,\n0.65::Artist:ria_(baka-neearts) ::,\n-0.85::2D ::,\n-0.85::anime ::,\nrealistic, photorealistic, no text, volumetric lighting, soft shadows,",
    "negative": "",
    "promptV5": "best quality, masterpiece, \n2.00:3D,\n1.35:Artist:tangerine_(dudu),\n1.15:Artist:jagercoke,\n1.15:Artist:nixeu,\n0.65:Artist:ria_(baka-neearts),\n-0.85:2D,\n-0.85:anime,\nrealistic, photorealistic, no text, volumetric lighting, soft shadows,",
  },
  {
    "id": "r3d-sculpt",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 雕塑感",
    "category": "3D写实",
    "note": "ruanjia + Michelangelo，古典雕塑的体块与转折",
    "source": "画师集合.xlsx 第 4 行",
    "artists": [
      {
        "tag": "ruanjia",
        "w": 1.75
      },
      {
        "tag": "tangerine_(dudu)",
        "w": 1.15
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "Michelangelo",
        "w": 0.85
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 1.05
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,\n1.75::Artist:ruanjia ::,\n1.15::Artist:tangerine_(dudu) ::,\n1.05::artist:seven_(sixplusone) ::, \n0.85::Artist:Michelangelo ::,\n0.85::Artist:shal.e ::,\n1.05::Artist:nixeu ::,\n-5::2D ::, \nyear2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,\n1.75:Artist:ruanjia,\n1.15:Artist:tangerine_(dudu),\n1.05:artist:seven_(sixplusone), \n0.85:Artist:Michelangelo,\n0.85:Artist:shal.e,\n1.05:Artist:nixeu,\n-5:2D, \nyear2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "r3d-ruanjia",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 写实 · ruanjia 主",
    "category": "3D写实",
    "note": "ruanjia 权重上提，人物更立体",
    "source": "画师集合.xlsx 第 5 行",
    "artists": [
      {
        "tag": "bm94199",
        "w": 1.75
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.05
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,1.75::Artist:bm94199 ::,1.35::Artist:ruanjia ::,1.05::Artist:wo_jiushi_kanbudong ::,1.05::artist:seven_(sixplusone) ::,0.85::Artist:shal.e ::,0.75::Artist:nixeu ::,-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,1.75:Artist:bm94199,1.35:Artist:ruanjia,1.05:Artist:wo_jiushi_kanbudong,1.05:artist:seven_(sixplusone),0.85:Artist:shal.e,0.75:Artist:nixeu,-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "r3d-photo",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 摄影级 · bm94199",
    "category": "3D写实",
    "note": "bm94199 2.25 压阵，接近棚拍",
    "source": "画师集合.xlsx 第 6 行",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "yueko (jiayue wu)",
        "w": 1.85
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,\n2.25::Artist:bm94199 ::,\n1.85::Artist:yueko (jiayue wu) ::,\n1.35::Artist:ruanjia ::,\n1.35::Artist:wo_jiushi_kanbudong ::,\n1.05::artist:seven_(sixplusone) ::,\n1.05::Artist:slash (slash-soft) ::,\n0.85::Artist:shal.e ::,\n0.75::Artist:nixeu ::,\n-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,\n2.25:Artist:bm94199,\n1.85:Artist:yueko (jiayue wu),\n1.35:Artist:ruanjia,\n1.35:Artist:wo_jiushi_kanbudong,\n1.05:artist:seven_(sixplusone),\n1.05:Artist:slash (slash-soft),\n0.85:Artist:shal.e,\n0.75:Artist:nixeu,\n-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "r3d-photo-hi",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 摄影级 · 高细节",
    "category": "3D写实",
    "note": "在摄影级基础上加质感词与 -1::vivid::",
    "source": "画师集合.xlsx 第 7 行",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "yueko (jiayue wu)",
        "w": 1.85
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      },
      {
        "tag": "billyhhyb",
        "w": 0.55
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,2.25::Artist:bm94199 ::,1.85::Artist:yueko (jiayue wu) ::,1.35::Artist:ruanjia ::,1.35::Artist:wo_jiushi_kanbudong ::,1.05::artist:seven_(sixplusone) ::,1.05::Artist:slash (slash-soft) ::,0.85::Artist:shal.e ::,0.75::Artist:nixeu ::,0.55::Artist:billyhhyb ::,-5::2D ::,-1::vivid::, year2025, cinematic , 0.9::lighting, volumetric lighting, no text, realistic, photo, real, artbook ::, 0.2::monochrome ::, 1.2::small eyes ::, 0.8::clean, normal ::,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,2.25:Artist:bm94199,1.85:Artist:yueko (jiayue wu),1.35:Artist:ruanjia,1.35:Artist:wo_jiushi_kanbudong,1.05:artist:seven_(sixplusone),1.05:Artist:slash (slash-soft),0.85:Artist:shal.e,0.75:Artist:nixeu,0.55:Artist:billyhhyb,-5:2D,-1:vivid, year2025, cinematic , 0.9:lighting, volumetric lighting, no text, realistic, photo, real, artbook, 0.2:monochrome, 1.2:small eyes, 0.8:clean, normal,no text,",
  },
  {
    "id": "r3d-dslr",
    "model": "nai-diffusion-4-5-full",
    "name": "3D 摄影级 · DSLR",
    "category": "3D写实",
    "note": "加 DSLR / 8k / 金光线，最像照片",
    "source": "画师集合.xlsx 第 8 行",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "yueko (jiayue wu)",
        "w": 1.85
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      },
      {
        "tag": "billyhhyb",
        "w": 0.55
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::realistic, photorealistic ::,2.25::Artist:bm94199 ::,1.85::Artist:yueko (jiayue wu) ::,1.35::Artist:ruanjia ::,1.35::Artist:wo_jiushi_kanbudong ::,1.05::artist:seven_(sixplusone) ::,1.05::Artist:slash (slash-soft) ::,0.85::Artist:shal.e ::,0.75::Artist:nixeu ::,0.55::Artist:billyhhyb ::,-5::2D ::,1.5::3D ::,cinematic, artistic, DSLR photo, 8k, sharp focus, extremely detailed,{{{cinematic lighting}}}, beautiful color grading, golden hour lighting, lens flare, depth of field,{muted color palette},no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:realistic, photorealistic,2.25:Artist:bm94199,1.85:Artist:yueko (jiayue wu),1.35:Artist:ruanjia,1.35:Artist:wo_jiushi_kanbudong,1.05:artist:seven_(sixplusone),1.05:Artist:slash (slash-soft),0.85:Artist:shal.e,0.75:Artist:nixeu,0.55:Artist:billyhhyb,-5:2D,1.5:3D,cinematic, artistic, DSLR photo, 8k, sharp focus, extremely detailed,{{{cinematic lighting}}}, beautiful color grading, golden hour lighting, lens flare, depth of field,{muted color palette},no text,",
  },
  {
    "id": "anime-official",
    "model": "nai-diffusion-4-5-full",
    "name": "官方立绘 · 完整",
    "category": "二次元立绘",
    "note": "nobusawa + tedain 双主，官方 game cg 质感",
    "source": "画师集合.xlsx 第 9 行",
    "artists": [
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "tedain",
        "w": 1.55
      },
      {
        "tag": "houkisei",
        "w": 0.65
      },
      {
        "tag": "blue_gk",
        "w": 0.85
      },
      {
        "tag": "kcccc",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2025 ::, 1.55::artist:nobusawa_osamu ::, 1.55::artist:tedain ::, 0.65::artist:houkisei ::,\n\n0.85::artist:blue_gk ::,0.65::artist:kcccc ::,-2::3D, chibi,realistic ::, no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2025, 1.55:artist:nobusawa_osamu, 1.55:artist:tedain, 0.65:artist:houkisei,\n\n0.85:artist:blue_gk,0.65:artist:kcccc,-2:3D, chibi,realistic, no text,",
  },
  {
    "id": "anime-min",
    "model": "nai-diffusion-4-5-full",
    "name": "官方立绘 · 极简",
    "category": "二次元立绘",
    "note": "只有三个画师，最不容易翻车，适合日常",
    "source": "画师集合.xlsx 第 10 行",
    "artists": [
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "tedain",
        "w": 1.55
      },
      {
        "tag": "houkisei",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2025 ::, 1.55::artist:nobusawa_osamu ::, 1.55::artist:tedain ::, 0.65::artist:houkisei ::, -2::3D, chibi,realistic ::, no text",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2025, 1.55:artist:nobusawa_osamu, 1.55:artist:tedain, 0.65:artist:houkisei, -2:3D, chibi,realistic, no text",
  },
  {
    "id": "anime-pastel",
    "model": "nai-diffusion-4-5-full",
    "name": "低饱和粉彩",
    "category": "二次元立绘",
    "note": "desaturated / pastel，阴天柔光文艺片",
    "source": "画师集合.xlsx 第 11 行",
    "artists": [
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "tedain",
        "w": 1.35
      },
      {
        "tag": "asou_(asabu202)",
        "w": 0.95
      },
      {
        "tag": "kcccc",
        "w": 1.05
      },
      {
        "tag": "nixeu",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 0.75
      }
    ],
    "prompt": "masterpiece, best quality,year2025,anime style, official art style,\n\n1.55::artist:nobusawa_osamu ::,\n\n1.35::artist:tedain ::,\n\n0.95::artist:asou_(asabu202) ::,\n\n1.05::Artist:kcccc ::,\n\n1.05::Artist:nixeu ::,\n\n0.75::Artist:rella ::,\n\ndesaturated, muted colors, pastel palette, soft lighting,\n\nlow contrast, gentle shading, matte background,\n\novercast sky, natural lighting, cinematic atmosphere,\n\nsoft focus, delicate details, ambient occlusion,no text,",
    "negative": "",
    "promptV5": "best quality, amazing quality, very aesthetic,year2025,anime style, official art style,\n\n1.55:artist:nobusawa_osamu,\n\n1.35:artist:tedain,\n\n0.95:artist:asou_(asabu202),\n\n1.05:Artist:kcccc,\n\n1.05:Artist:nixeu,\n\n0.75:Artist:rella,\n\ndesaturated, muted colors, pastel palette, soft lighting,\n\nlow contrast, gentle shading, matte background,\n\novercast sky, natural lighting, cinematic atmosphere,\n\nsoft focus, delicate details, ambient occlusion,no text,",
  },
  {
    "id": "anime-rella",
    "model": "nai-diffusion-4-5-full",
    "name": "官方立绘 · rella 混搭",
    "category": "二次元立绘",
    "note": "官方立绘里掺 rella 的细节量",
    "source": "画师集合.xlsx 第 12 行",
    "artists": [
      {
        "tag": "nobusawa_osamu",
        "w": 1.95
      },
      {
        "tag": "bilibili_xiaolu",
        "w": 1.05
      },
      {
        "tag": "houkisei",
        "w": 1.75
      },
      {
        "tag": "as109",
        "w": 0.75
      },
      {
        "tag": "qiandaiyiyu",
        "w": 0.75
      },
      {
        "tag": "rella",
        "w": 1.25
      },
      {
        "tag": "void_0",
        "w": 0.85
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,1.95::Artist:nobusawa_osamu ::,1.05::Artist:bilibili_xiaolu ::,1.75::Artist:houkisei ::,0.75::Artist:as109 ::,0.75::Artist:qiandaiyiyu ::,1.25::Artist:rella ::,0.85::Artist:void_0 ::,no text,",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,1.95:Artist:nobusawa_osamu,1.05:Artist:bilibili_xiaolu,1.75:Artist:houkisei,0.75:Artist:as109,0.75:Artist:qiandaiyiyu,1.25:Artist:rella,0.85:Artist:void_0,no text,",
  },
  {
    "id": "anime-takase",
    "model": "nai-diffusion-4-5-full",
    "name": "官方立绘 · takase 主",
    "category": "二次元立绘",
    "note": "takase_akiko 领衔，八人混色",
    "source": "画师集合.xlsx 第 13 行",
    "artists": [
      {
        "tag": "takase_akiko",
        "w": 1.45
      },
      {
        "tag": "houkisei",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 0.85
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 0.75
      },
      {
        "tag": "qiandaiyiyu",
        "w": 0.75
      },
      {
        "tag": "vardan",
        "w": 0.75
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      },
      {
        "tag": "john_hathway",
        "w": 0.55
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n\n1.45::Artist:takase_akiko ::,\n\n1.05::Artist:houkisei ::,\n\n0.85::Artist:rella ::,\n\n0.75::Artist:hiten_(hitenkei) ::,\n\n0.75::Artist:qiandaiyiyu ::,\n\n0.75::Artist:vardan ::,\n\n0.75::Artist:wo_jiushi_kanbudong ::,\n\n0.55::Artist:john_hathway ::,\n\n-3::3D ::,\n\nno text,",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n\n1.45:Artist:takase_akiko,\n\n1.05:Artist:houkisei,\n\n0.85:Artist:rella,\n\n0.75:Artist:hiten_(hitenkei),\n\n0.75:Artist:qiandaiyiyu,\n\n0.75:Artist:vardan,\n\n0.75:Artist:wo_jiushi_kanbudong,\n\n0.55:Artist:john_hathway,\n\n-3:3D,\n\nno text,",
  },
  {
    "id": "contrast-basic",
    "model": "nai-diffusion-4-5-full",
    "name": "高对比电影光 · 基础",
    "category": "高对比",
    "note": "youngjoo kjy 2.25 + rim light，暗部压得干净",
    "source": "画师集合.xlsx 第 14 行",
    "artists": [
      {
        "tag": "youngjoo kjy",
        "w": 2.25
      },
      {
        "tag": "nardack",
        "w": 1.45
      },
      {
        "tag": "rella",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.05
      },
      {
        "tag": "atdan",
        "w": 1.05
      },
      {
        "tag": "void_0",
        "w": 0.85
      },
      {
        "tag": "stu_dts",
        "w": 0.65
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024, year2025 ::,2.25::Artist:youngjoo kjy ::,1.45::artist:nardack ::,1.25::Artist:rella ::,1.05::Artist:qiandaiyiyu ::,1.05::Artist:atdan ::,0.85::Artist:void_0 ::,0.65::Artist:stu_dts ::,0.75::Artist:wo_jiushi_kanbudong ::,0.75::Artist:nixeu ::,-3::3D ::,1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::,no text,",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024, year2025,2.25:Artist:youngjoo kjy,1.45:artist:nardack,1.25:Artist:rella,1.05:Artist:qiandaiyiyu,1.05:Artist:atdan,0.85:Artist:void_0,0.65:Artist:stu_dts,0.75:Artist:wo_jiushi_kanbudong,0.75:Artist:nixeu,-3:3D,1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting,no text,",
  },
  {
    "id": "contrast-full",
    "model": "nai-diffusion-4-5-full",
    "name": "高对比电影光 · 完整",
    "category": "高对比",
    "note": "十人版，信息量更大，适合大场景",
    "source": "画师集合.xlsx 第 15 行",
    "artists": [
      {
        "tag": "youngjoo kjy",
        "w": 1.85
      },
      {
        "tag": "zer0.zer0",
        "w": 1.35
      },
      {
        "tag": "stu_dts",
        "w": 1.15
      },
      {
        "tag": "ogipote",
        "w": 1.15
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 1.25
      },
      {
        "tag": "atdan",
        "w": 1.05
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.25
      },
      {
        "tag": "ask_(askzy)",
        "w": 0.65
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "2::official art, year2024, year2025 ::,1.85::Artist:youngjoo kjy ::,1.35::Artist:zer0.zer0 ::,1.15::Artist:stu_dts ::,1.15::artist:ogipote ::,1.05::Artist:qiandaiyiyu ::,1.25::Artist:rella ::,1.05::Artist:atdan ::,1.25::Artist:wo_jiushi_kanbudong ::,0.65::Artist:ask_(askzy) ::,0.75::Artist:nixeu ::,-3::3D ::,-1.5::artist collaboration ::,1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::,  {no text,realistic, 8k }, 1.63::photorealistic::, 20::best quality, absurdres, very aesthetic, detailed, masterpiece::, no text,",
    "negative": "",
    "promptV5": "2:official art, year2024, year2025,1.85:Artist:youngjoo kjy,1.35:Artist:zer0.zer0,1.15:Artist:stu_dts,1.15:artist:ogipote,1.05:Artist:qiandaiyiyu,1.25:Artist:rella,1.05:Artist:atdan,1.25:Artist:wo_jiushi_kanbudong,0.65:Artist:ask_(askzy),0.75:Artist:nixeu,-3:3D,-1.5:artist collaboration,1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting,  {no text,realistic, 8k }, 1.63:photorealistic, 20:best quality, absurdres, very aesthetic, detailed, masterpiece, no text,",
  },
  {
    "id": "gorgeous-tori",
    "model": "nai-diffusion-4-5-full",
    "name": "华丽幻想 · toriyama",
    "category": "华丽日系",
    "note": "toriyama akira 领衔，十二人堆细节",
    "source": "画师集合.xlsx 第 16 行",
    "artists": [
      {
        "tag": "toriyama akira",
        "w": 2.25
      },
      {
        "tag": "youngjoo kjy",
        "w": 1.65
      },
      {
        "tag": "liduke",
        "w": 1.55
      },
      {
        "tag": "rella",
        "w": 1.45
      },
      {
        "tag": "yoneyama mai",
        "w": 1.35
      },
      {
        "tag": "ogipote",
        "w": 1.25
      },
      {
        "tag": "fuzichoco",
        "w": 1.05
      },
      {
        "tag": "atdan",
        "w": 1.05
      },
      {
        "tag": "sushispin",
        "w": 0.85
      },
      {
        "tag": "zer0.zer0",
        "w": 0.85
      },
      {
        "tag": "kcccc",
        "w": 0.75
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::,3.65::realistic, photorealistic ::,2::official art, year2024, year2025 ::,2.25::Artist:toriyama akira ::,1.65::Artist:youngjoo kjy ::,1.55::Artist:liduke ::,1.45::Artist:rella ::,1.35::Artist:yoneyama mai ::,1.25::Artist:ogipote ::,1.05::Artist:fuzichoco ::,1.05::Artist:atdan ::,0.85::Artist:sushispin ::,0.85::Artist:zer0.zer0 ::,0.75::Artist:kcccc ::,0.75::Artist:wo_jiushi_kanbudong ::,-3::3D ::,1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::, no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,3.65:realistic, photorealistic,2:official art, year2024, year2025,2.25:Artist:toriyama akira,1.65:Artist:youngjoo kjy,1.55:Artist:liduke,1.45:Artist:rella,1.35:Artist:yoneyama mai,1.25:Artist:ogipote,1.05:Artist:fuzichoco,1.05:Artist:atdan,0.85:Artist:sushispin,0.85:Artist:zer0.zer0,0.75:Artist:kcccc,0.75:Artist:wo_jiushi_kanbudong,-3:3D,1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting, no text,",
  },
  {
    "id": "gorgeous-rella",
    "model": "nai-diffusion-4-5-full",
    "name": "华丽日系 · rella 主",
    "category": "华丽日系",
    "note": "rella 2.25 定调，装饰与光效最重",
    "source": "画师集合.xlsx 第 17 行",
    "artists": [
      {
        "tag": "rella",
        "w": 2.25
      },
      {
        "tag": "yoneyama mai",
        "w": 1.75
      },
      {
        "tag": "fuzichoco",
        "w": 1.75
      },
      {
        "tag": "ogipote",
        "w": 1.55
      },
      {
        "tag": "sushispin",
        "w": 0.85
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.25
      },
      {
        "tag": "kcccc",
        "w": 1.05
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::,3.65::realistic, photorealistic ::,2::official art, year2024, year2025 ::,2.25::Artist:rella ::,1.75::Artist:yoneyama mai ::,1.75::Artist:fuzichoco ::,1.55::Artist:ogipote ::,0.85::Artist:sushispin ::,1.25::Artist:qiandaiyiyu ::,1.05::Artist:kcccc ::,0.75::Artist:wo_jiushi_kanbudong ::,-3::3D ::,1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::, no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,3.65:realistic, photorealistic,2:official art, year2024, year2025,2.25:Artist:rella,1.75:Artist:yoneyama mai,1.75:Artist:fuzichoco,1.55:Artist:ogipote,0.85:Artist:sushispin,1.25:Artist:qiandaiyiyu,1.05:Artist:kcccc,0.75:Artist:wo_jiushi_kanbudong,-3:3D,1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting, no text,",
  },
  {
    "id": "gorgeous-mix",
    "model": "nai-diffusion-4-5-full",
    "name": "华丽混色 · 13 人",
    "category": "华丽日系",
    "note": "fuzichoco 偏重，和风花纹密集",
    "source": "画师集合.xlsx 第 18 行",
    "artists": [
      {
        "tag": "nardack",
        "w": 1.75
      },
      {
        "tag": "rokita",
        "w": 1.25
      },
      {
        "tag": "rella",
        "w": 1.45
      },
      {
        "tag": "fuzichoco",
        "w": 1.85
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 1.15
      },
      {
        "tag": "atdan",
        "w": 1.15
      },
      {
        "tag": "yoneyama mai",
        "w": 1.15
      },
      {
        "tag": "ogipote",
        "w": 1.15
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "kcccc",
        "w": 0.85
      },
      {
        "tag": "zer0.zer0",
        "w": 0.85
      },
      {
        "tag": "houkisei",
        "w": 0.85
      },
      {
        "tag": "sushispin",
        "w": 0.85
      }
    ],
    "prompt": "5::masterpiece, best quality ::,3.65::realistic, photorealistic ::,2::official art, year2024, year2025 ::,1.75::artist:nardack ::,1.25::artist:rokita::,1.45::Artist:rella ::,1.85::Artist:fuzichoco ::,1.15::Artist:hiten_(hitenkei),Artist:atdan,Artist:yoneyama mai,Artist:ogipote ::,1.35::Artist:wo_jiushi_kanbudong ::,0.85::Artist:kcccc,Artist:zer0.zer0,Artist:houkisei,Artist:sushispin ::,-3::3D ::,1.35::high contrast, cinematic lighting ::, no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,3.65:realistic, photorealistic,2:official art, year2024, year2025,1.75:artist:nardack,1.25:artist:rokita,1.45:Artist:rella,1.85:Artist:fuzichoco,1.15:Artist:hiten_(hitenkei),Artist:atdan,Artist:yoneyama mai,Artist:ogipote,1.35:Artist:wo_jiushi_kanbudong,0.85:Artist:kcccc,Artist:zer0.zer0,Artist:houkisei,Artist:sushispin,-3:3D,1.35:high contrast, cinematic lighting, no text,",
  },
  {
    "id": "gorgeous-all",
    "model": "nai-diffusion-4-5-full",
    "name": "全明星混色 · 15 人",
    "category": "华丽日系",
    "note": "十五人平均分配，画风最\"平均\"，适合试水",
    "source": "画师集合.xlsx 第 19 行",
    "artists": [
      {
        "tag": "toriyama akira",
        "w": 1.75
      },
      {
        "tag": "jessica_wijaya",
        "w": 1.55
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 1.55
      },
      {
        "tag": "torino_aqua",
        "w": 1.55
      },
      {
        "tag": "hanozuku",
        "w": 1.25
      },
      {
        "tag": "fuzichoco",
        "w": 1.25
      },
      {
        "tag": "rella",
        "w": 1.05
      },
      {
        "tag": "atdan",
        "w": 1.05
      },
      {
        "tag": "kcccc",
        "w": 0.75
      },
      {
        "tag": "zer0.zer0",
        "w": 0.75
      },
      {
        "tag": "sushispin",
        "w": 0.75
      },
      {
        "tag": "yoneyama mai",
        "w": 0.55
      },
      {
        "tag": "ogipote",
        "w": 0.55
      },
      {
        "tag": "onono_imoko",
        "w": 0.55
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.35
      }
    ],
    "prompt": "5::masterpiece, best quality ::,3.65::realistic, photorealistic ::,2::official art, year2024, year2025 ::,1.75::Artist:toriyama akira ::,1.55::artist:jessica_wijaya,Artist:hiten_(hitenkei),artist:torino_aqua ::,1.25::artist:hanozuku,Artist:fuzichoco ::,1.05::Artist:rella, Artist:atdan ::,0.75::Artist:kcccc,Artist:zer0.zer0,Artist:sushispin ::,0.55::Artist:yoneyama mai,Artist:ogipote,Artist:onono_imoko ::,0.35::Artist:wo_jiushi_kanbudong ::,-3::3D ::,1.35::high contrast, cinematic lighting ::, no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,3.65:realistic, photorealistic,2:official art, year2024, year2025,1.75:Artist:toriyama akira,1.55:artist:jessica_wijaya,Artist:hiten_(hitenkei),artist:torino_aqua,1.25:artist:hanozuku,Artist:fuzichoco,1.05:Artist:rella, Artist:atdan,0.75:Artist:kcccc,Artist:zer0.zer0,Artist:sushispin,0.55:Artist:yoneyama mai,Artist:ogipote,Artist:onono_imoko,0.35:Artist:wo_jiushi_kanbudong,-3:3D,1.35:high contrast, cinematic lighting, no text,",
  },
  {
    "id": "oily-skin",
    "model": "nai-diffusion-4-5-full",
    "name": "油腻肤质",
    "category": "赛璐璐",
    "note": "oily shiny skin 2.0，湿润反光皮肤",
    "source": "画师集合.xlsx 第 20 行",
    "artists": [
      {
        "tag": "houkisei",
        "w": 1.35
      },
      {
        "tag": "ohkurrva",
        "w": 1.25
      },
      {
        "tag": "machi_(machi0910)",
        "w": 1.25
      },
      {
        "tag": "kcccc",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.05
      },
      {
        "tag": "ndgd",
        "w": 0.75
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n\n1.35::Artist:houkisei ::,\n\n1.25::Artist:ohkurrva ::,\n\n1.25::Artist:machi_(machi0910) ::,\n\n1.25::Artist:kcccc ::,\n\n1.05::Artist:qiandaiyiyu ::,\n\n0.75::Artist:ndgd ::,\n\n2::oily shiny skin ::,\n\n-2::3D,2koma ::,no text,",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n\n1.35:Artist:houkisei,\n\n1.25:Artist:ohkurrva,\n\n1.25:Artist:machi_(machi0910),\n\n1.25:Artist:kcccc,\n\n1.05:Artist:qiandaiyiyu,\n\n0.75:Artist:ndgd,\n\n2:oily shiny skin,\n\n-2:3D,2koma,no text,",
  },
  {
    "id": "cel-basic",
    "model": "nai-diffusion-4-5-full",
    "name": "赛璐璐 · 基础",
    "category": "赛璐璐",
    "note": "hiten + cogecha + aorkgk，平涂硬边",
    "source": "画师集合.xlsx 第 21 行",
    "artists": [
      {
        "tag": "hiten_(hitenkei)",
        "w": 1.75
      },
      {
        "tag": "cogecha",
        "w": 1.55
      },
      {
        "tag": "aorkgk",
        "w": 1.55
      },
      {
        "tag": "ogipote",
        "w": 1.35
      },
      {
        "tag": "rokita",
        "w": 1.25
      },
      {
        "tag": "toriyama akira",
        "w": 1.25
      },
      {
        "tag": "onono_imoko",
        "w": 0.85
      }
    ],
    "prompt": "5::masterpiece, best quality ::,2::official art ::,1.75::Artist:hiten_(hitenkei) ::,1.55::artist:cogecha,artist:aorkgk ::,1.35::Artist:ogipote ::,1.25::artist:rokita,Artist:toriyama akira ::,0.85::Artist:onono_imoko ::,2.25::high contrast,cel shading,vibrant colors ::, cinematic lighting,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,2:official art,1.75:Artist:hiten_(hitenkei),1.55:artist:cogecha,artist:aorkgk,1.35:Artist:ogipote,1.25:artist:rokita,Artist:toriyama akira,0.85:Artist:onono_imoko,2.25:high contrast,cel shading,vibrant colors, cinematic lighting,no text,",
  },
  {
    "id": "cel-full",
    "model": "nai-diffusion-4-5-full",
    "name": "赛璐璐 · 完整",
    "category": "赛璐璐",
    "note": "十二人赛璐璐，色块更饱和",
    "source": "画师集合.xlsx 第 22 行",
    "artists": [
      {
        "tag": "toriyama akira",
        "w": 1.85
      },
      {
        "tag": "acyantree",
        "w": 1.65
      },
      {
        "tag": "cogecha",
        "w": 1.65
      },
      {
        "tag": "aorkgk",
        "w": 1.65
      },
      {
        "tag": "yoneyama mai",
        "w": 1.35
      },
      {
        "tag": "ogipote",
        "w": 1.35
      },
      {
        "tag": "hanozuku",
        "w": 1.35
      },
      {
        "tag": "jessica_wijaya",
        "w": 1.05
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 1.05
      },
      {
        "tag": "zer0.zer0",
        "w": 0.75
      },
      {
        "tag": "sushispin",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::,2::official art ::,1.85::Artist:toriyama akira ::,1.65::Artist:acyantree,artist:cogecha,artist:aorkgk ::,1.35::Artist:yoneyama mai,Artist:ogipote,artist:hanozuku ::,1.05::artist:jessica_wijaya,Artist:hiten_(hitenkei),Artist:rella ::,0.75::Artist:zer0.zer0,Artist:sushispin ::,2.25::high contrast,cel shading,vibrant colors ::, cinematic lighting,no text,",
    "negative": "",
    "promptV5": "5:best quality, amazing quality, very aesthetic,2:official art,1.85:Artist:toriyama akira,1.65:Artist:acyantree,artist:cogecha,artist:aorkgk,1.35:Artist:yoneyama mai,Artist:ogipote,artist:hanozuku,1.05:artist:jessica_wijaya,Artist:hiten_(hitenkei),Artist:rella,0.75:Artist:zer0.zer0,Artist:sushispin,2.25:high contrast,cel shading,vibrant colors, cinematic lighting,no text,",
  },
  {
    "id": "ink-wuxia",
    "model": "nai-diffusion-4-5-full",
    "name": "水墨武侠",
    "category": "水墨",
    "note": "ink_wash_painting 打底，留白 + 墨晕，shan shui 构图",
    "source": "画师集合.xlsx 第 23 行",
    "artists": [
      {
        "tag": "xuedaixun(ink_wash_painting)",
        "w": 1.75
      },
      {
        "tag": "haban_(haban35)(ink_wash_painting)",
        "w": 1.22
      }
    ],
    "prompt": "masterpiece, ultra-detailed,\n\n2.0::ink_wash_painting ::,\n\n1.5::greyscale ::,\n\n1.5::spot color ::,\n\n1.75::Artist:xuedaixun(ink_wash_painting) ::,\n\n1.22::Artist:haban_(haban35)(ink_wash_painting) ::,\n\ninkblot,ink,ink (medium),\n\ndynamic brushstroke texture, intentional blank space,\n\nsoft ink bleeding effect, wuxia atmosphere, traditional shan shui composition,no text,",
    "negative": "low quality,artist collaboration, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text",
    "promptV5": "masterpiece, ultra-detailed,\n\n2.0:ink_wash_painting,\n\n1.5:greyscale,\n\n1.5:spot color,\n\n1.75:Artist:xuedaixun(ink_wash_painting),\n\n1.22:Artist:haban_(haban35)(ink_wash_painting),\n\ninkblot,ink,ink (medium),\n\ndynamic brushstroke texture, intentional blank space,\n\nsoft ink bleeding effect, wuxia atmosphere, traditional shan shui composition,no text,",
  },
  {
    "id": "chibi",
    "model": "nai-diffusion-4-5-full",
    "name": "Q 版",
    "category": "Q版",
    "note": "xinzoruo 单画师带 chibi 权重",
    "source": "画师集合.xlsx 第 24 行",
    "artists": [
      {
        "tag": "xinzoruo(chibi)",
        "w": 1.78
      }
    ],
    "prompt": "2.12::chibi ::,\n1.78::Artist:xinzoruo(chibi) ::,\nkawaii,  small body proportions, round face, soft lighting, pastel colors,no text",
    "negative": "artist collaboration,big head, realistic, photorealistic, deformed, asymmetric eyes, long limbs, mature features, sharp edges, dark shadows, complex background, horror elements, monochrome, blood,  low quality, extra limbs, bad anatomy, muscular, adult proportions, gloomy atmosphere",
    "promptV5": "2.12:chibi,\n1.78:Artist:xinzoruo(chibi),\nkawaii,  small body proportions, round face, soft lighting, pastel colors,no text",
  },
  {
    "id": "ukiyoe",
    "model": "nai-diffusion-4-5-full",
    "name": "浮世绘",
    "category": "浮世绘",
    "note": "喜多川歌麿 + 木版画质感，江户美人画",
    "source": "画师集合.xlsx 第 25 行",
    "artists": [
      {
        "tag": "Kitagawa Utamaro",
        "w": 1.5
      },
      {
        "tag": "tedain",
        "w": 0.7
      }
    ],
    "prompt": "2.0::Ukiyo-e ::,\n1.5::Japanese woodblock print ::,\n1.5::woodblock texture ::,\n1.5::bijin-ga (beauty painting) ::,\n1.5::Artist:Kitagawa Utamaro ::,\n0.7::Artist:tedain ::,\nTraditional Japanese art, flat colors, bold colors, strong outline, minimal shading, textured background,  intricate patterns, gold leaf accents, Edo period, muted colors, asymmetrical composition",
    "negative": "low quality,artist collaboration, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text",
    "promptV5": "2.0:Ukiyo-e,\n1.5:Japanese woodblock print,\n1.5:woodblock texture,\n1.5:bijin-ga (beauty painting),\n1.5:Artist:Kitagawa Utamaro,\n0.7:Artist:tedain,\nTraditional Japanese art, flat colors, bold colors, strong outline, minimal shading, textured background,  intricate patterns, gold leaf accents, Edo period, muted colors, asymmetrical composition",
  },
  {
    "id": "vangogh",
    "model": "nai-diffusion-4-5-full",
    "name": "梵高油画",
    "category": "油画",
    "note": "Van Gogh 1.25 混 yoneyama mai，笔触流动",
    "source": "画师集合.xlsx 第 26 行",
    "artists": [
      {
        "tag": "yoneyama_mai",
        "w": 1.75
      },
      {
        "tag": "rella",
        "w": 0.85
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 0.75
      },
      {
        "tag": "Vincent van Gogh",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.25
      },
      {
        "tag": "ruanjia",
        "w": 0.75
      },
      {
        "tag": "void_0",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n1.75::Artist:yoneyama_mai ::,\n0.85::Artist:rella ::,\n0.75::Artist:hiten_(hitenkei) ::,\n1.25::Artist:Vincent van Gogh ::,\n1.25::Artist:qiandaiyiyu ::,\n0.75::Artist:ruanjia ::,\n0.65::Artist:void_0 ::,\n-2::3D,2koma::,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n1.75:Artist:yoneyama_mai,\n0.85:Artist:rella,\n0.75:Artist:hiten_(hitenkei),\n1.25:Artist:Vincent van Gogh,\n1.25:Artist:qiandaiyiyu,\n0.75:Artist:ruanjia,\n0.65:Artist:void_0,\n-2:3D,2koma,no text,",
  },
  {
    "id": "pixel",
    "model": "nai-diffusion-4-5-full",
    "name": "像素",
    "category": "像素",
    "note": "pixel art + dithering，chibi 画师做底",
    "source": "画师集合.xlsx 第 27 行",
    "artists": [
      {
        "tag": "tedain(chibi)",
        "w": 1.95
      },
      {
        "tag": "nanami_yuki_(yuki77mi) ​",
        "w": 1.55
      },
      {
        "tag": "nobusawa_osamu(chibi)",
        "w": 1.55
      },
      {
        "tag": "houkisei(chibi)",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 4::pixel art,dithering ::, 1.95::artist:tedain(chibi) ::,  1.55::Artist:nanami_yuki_(yuki77mi) ​::, 1.55::artist:nobusawa_osamu(chibi) ::,  0.65::artist:houkisei(chibi) ::, no text",
    "negative": "",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 4:pixel art,dithering, 1.95:artist:tedain(chibi),  1.55:Artist:nanami_yuki_(yuki77mi) ​, 1.55:artist:nobusawa_osamu(chibi),  0.65:artist:houkisei(chibi), no text",
  },
  {
    "id": "zs-beauty-fresh",
    "model": "nai-diffusion-4-5-full",
    "name": "唯美清爽画风",
    "category": "高对比",
    "note": "zhangsan：youngjoo kjy 领衔，唯美清爽高对比光",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "youngjoo kjy",
        "w": 2.25
      },
      {
        "tag": "nardack",
        "w": 1.45
      },
      {
        "tag": "rella",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.05
      },
      {
        "tag": "atdan",
        "w": 1.05
      },
      {
        "tag": "void_0",
        "w": 0.85
      },
      {
        "tag": "stu_dts",
        "w": 0.65
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024, year2025 ::,2.25::Artist:youngjoo kjy ::,1.45::artist:nardack ::,1.25::Artist:rella ::,1.05::Artist:qiandaiyiyu ::,1.05::Artist:atdan ::,0.85::Artist:void_0 ::,0.65::Artist:stu_dts ::,0.75::Artist:wo_jiushi_kanbudong ::,0.75::Artist:nixeu ::,-3::3D ::,1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024, year2025,2.25:Artist:youngjoo kjy,1.45:artist:nardack,1.25:Artist:rella,1.05:Artist:qiandaiyiyu,1.05:Artist:atdan,0.85:Artist:void_0,0.65:Artist:stu_dts,0.75:Artist:wo_jiushi_kanbudong,0.75:Artist:nixeu,-3:3D,1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting,no text,",
  },
  {
    "id": "zs-3d-texture",
    "model": "nai-diffusion-4-5-full",
    "name": "质感3d",
    "category": "3D写实",
    "note": "zhangsan：bm94199 2.25 压阵，质感 3D 棚拍",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "yueko (jiayue wu)",
        "w": 1.85
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      },
      {
        "tag": "billyhhyb",
        "w": 0.55
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,2.25::Artist:bm94199 ::,1.85::Artist:yueko (jiayue wu) ::,1.35::Artist:ruanjia ::,1.35::Artist:wo_jiushi_kanbudong ::,1.05::artist:seven_(sixplusone) ::,1.05::Artist:slash (slash-soft) ::,0.85::Artist:shal.e ::,0.75::Artist:nixeu ::,0.55::Artist:billyhhyb ::,-5::2D ::,-1::vivid::, year2025, cinematic , 0.9::lighting, volumetric lighting, no text, realistic, photo, real, artbook ::, 0.2::monochrome ::, 1.2::small eyes ::, 0.8::clean, normal ::,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,2.25:Artist:bm94199,1.85:Artist:yueko (jiayue wu),1.35:Artist:ruanjia,1.35:Artist:wo_jiushi_kanbudong,1.05:artist:seven_(sixplusone),1.05:Artist:slash (slash-soft),0.85:Artist:shal.e,0.75:Artist:nixeu,0.55:Artist:billyhhyb,-5:2D,-1:vivid, year2025, cinematic , 0.9:lighting, volumetric lighting, no text, realistic, photo, real, artbook, 0.2:monochrome, 1.2:small eyes, 0.8:clean, normal,",
  },
  {
    "id": "zs-3d-light",
    "model": "nai-diffusion-4-5-full",
    "name": "光影3d",
    "category": "3D写实",
    "note": "zhangsan：3D 光影版，cinematic + volumetric",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "yueko (jiayue wu)",
        "w": 1.85
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,\n2.25::Artist:bm94199 ::,\n1.85::Artist:yueko (jiayue wu) ::,\n1.35::Artist:ruanjia ::,\n1.35::Artist:wo_jiushi_kanbudong ::,\n1.05::artist:seven_(sixplusone) ::,\n1.05::Artist:slash (slash-soft) ::,\n0.85::Artist:shal.e ::,\n0.75::Artist:nixeu ::,\n-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,\n2.25:Artist:bm94199,\n1.85:Artist:yueko (jiayue wu),\n1.35:Artist:ruanjia,\n1.35:Artist:wo_jiushi_kanbudong,\n1.05:artist:seven_(sixplusone),\n1.05:Artist:slash (slash-soft),\n0.85:Artist:shal.e,\n0.75:Artist:nixeu,\n-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "zs-anime-fresh",
    "model": "nai-diffusion-4-5-full",
    "name": "清爽二次元",
    "category": "二次元立绘",
    "note": "zhangsan：takase_akiko 清爽立绘，-3 压 3D",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "takase_akiko",
        "w": 1.45
      },
      {
        "tag": "houkisei",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 0.85
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 0.75
      },
      {
        "tag": "qiandaiyiyu",
        "w": 0.75
      },
      {
        "tag": "vardan",
        "w": 0.75
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 0.75
      },
      {
        "tag": "john_hathway",
        "w": 0.55
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n1.45::Artist:takase_akiko ::,\n1.05::Artist:houkisei ::,\n0.85::Artist:rella ::,\n0.75::Artist:hiten_(hitenkei) ::,\n0.75::Artist:qiandaiyiyu ::,\n0.75::Artist:vardan ::,\n0.75::Artist:wo_jiushi_kanbudong ::,\n0.55::Artist:john_hathway ::,\n-3::3D ::,\nno text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n1.45:Artist:takase_akiko,\n1.05:Artist:houkisei,\n0.85:Artist:rella,\n0.75:Artist:hiten_(hitenkei),\n0.75:Artist:qiandaiyiyu,\n0.75:Artist:vardan,\n0.75:Artist:wo_jiushi_kanbudong,\n0.55:Artist:john_hathway,\n-3:3D,\nno text,",
  },
  {
    "id": "zs-anime-oily",
    "model": "nai-diffusion-4-5-full",
    "name": "油腻二次元",
    "category": "赛璐璐",
    "note": "zhangsan：oily shiny skin 2.0 湿润反光",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "houkisei",
        "w": 1.35
      },
      {
        "tag": "ohkurrva",
        "w": 1.25
      },
      {
        "tag": "machi_(machi0910)",
        "w": 1.25
      },
      {
        "tag": "kcccc",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.05
      },
      {
        "tag": "ndgd",
        "w": 0.75
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n1.35::Artist:houkisei ::,\n1.25::Artist:ohkurrva ::,\n1.25::Artist:machi_(machi0910) ::,\n1.25::Artist:kcccc ::,\n1.05::Artist:qiandaiyiyu ::,\n0.75::Artist:ndgd ::,\n2::oily shiny skin ::,\n-2::3D,2koma ::,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n1.35:Artist:houkisei,\n1.25:Artist:ohkurrva,\n1.25:Artist:machi_(machi0910),\n1.25:Artist:kcccc,\n1.05:Artist:qiandaiyiyu,\n0.75:Artist:ndgd,\n2:oily shiny skin,\n-2:3D,2koma,no text,",
  },
  {
    "id": "zs-3d-cloth",
    "model": "nai-diffusion-4-5-full",
    "name": "布料质感3d",
    "category": "3D写实",
    "note": "zhangsan：精简 3D，布料质感",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "bm94199",
        "w": 1.75
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.05
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,1.75::Artist:bm94199 ::,1.35::Artist:ruanjia ::,1.05::Artist:wo_jiushi_kanbudong ::,1.05::artist:seven_(sixplusone) ::,0.85::Artist:shal.e ::,0.75::Artist:nixeu ::,-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,1.75:Artist:bm94199,1.35:Artist:ruanjia,1.05:Artist:wo_jiushi_kanbudong,1.05:artist:seven_(sixplusone),0.85:Artist:shal.e,0.75:Artist:nixeu,-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "zs-3d-comic",
    "model": "nai-diffusion-4-5-full",
    "name": "3d漫画感",
    "category": "3D写实",
    "note": "zhangsan：ruanjia + Michelangelo 漫画感",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "ruanjia",
        "w": 1.75
      },
      {
        "tag": "tangerine_(dudu)",
        "w": 1.15
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "Michelangelo",
        "w": 0.85
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 1.05
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::,\n1.75::Artist:ruanjia ::,\n1.15::Artist:tangerine_(dudu) ::,\n1.05::artist:seven_(sixplusone) ::, \n0.85::Artist:Michelangelo ::,\n0.85::Artist:shal.e ::,\n1.05::Artist:nixeu ::,\n-5::2D ::, \nyear2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic,\n1.75:Artist:ruanjia,\n1.15:Artist:tangerine_(dudu),\n1.05:artist:seven_(sixplusone), \n0.85:Artist:Michelangelo,\n0.85:Artist:shal.e,\n1.05:Artist:nixeu,\n-5:2D, \nyear2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "zs-3d-bright",
    "model": "nai-diffusion-4-5-full",
    "name": "光亮版3d",
    "category": "3D写实",
    "note": "zhangsan：yoneyama mai + 梵高，明亮通透",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "yoneyama_mai",
        "w": 1.75
      },
      {
        "tag": "rella",
        "w": 0.85
      },
      {
        "tag": "hiten_(hitenkei)",
        "w": 0.75
      },
      {
        "tag": "Vincent van Gogh",
        "w": 1.25
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.25
      },
      {
        "tag": "ruanjia",
        "w": 0.75
      },
      {
        "tag": "void_0",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n1.75::Artist:yoneyama_mai ::,\n0.85::Artist:rella ::,\n0.75::Artist:hiten_(hitenkei) ::,\n1.25::Artist:Vincent van Gogh ::,\n1.25::Artist:qiandaiyiyu ::,\n0.75::Artist:ruanjia ::,\n0.65::Artist:void_0 ::,\n-2::3D,2koma::,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n1.75:Artist:yoneyama_mai,\n0.85:Artist:rella,\n0.75:Artist:hiten_(hitenkei),\n1.25:Artist:Vincent van Gogh,\n1.25:Artist:qiandaiyiyu,\n0.75:Artist:ruanjia,\n0.65:Artist:void_0,\n-2:3D,2koma,no text,",
  },
  {
    "id": "zs-god-vangogh",
    "model": "nai-diffusion-4-5-full",
    "name": "无敌神串-梵高？",
    "category": "油画",
    "note": "zhangsan：梵高 1.35，无敌神串",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "hiten_(hitenkei)",
        "w": 1.55
      },
      {
        "tag": "rella",
        "w": 1.35
      },
      {
        "tag": "Vincent van Gogh",
        "w": 1.35
      },
      {
        "tag": "qiandaiyiyu",
        "w": 1.25
      },
      {
        "tag": "void_0",
        "w": 1.25
      },
      {
        "tag": "jonpei",
        "w": 0.85
      },
      {
        "tag": "as109",
        "w": 0.75
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2024 ::,\n1.55::Artist:hiten_(hitenkei) ::,\n1.35::Artist:rella ::,\n1.35::Artist:Vincent van Gogh ::,\n1.25::Artist:qiandaiyiyu ::,\n1.25::Artist:void_0 ::,\n0.85::Artist:jonpei ::,\n0.75::Artist:as109 ::,\nno text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2024,\n1.55:Artist:hiten_(hitenkei),\n1.35:Artist:rella,\n1.35:Artist:Vincent van Gogh,\n1.25:Artist:qiandaiyiyu,\n1.25:Artist:void_0,\n0.85:Artist:jonpei,\n0.75:Artist:as109,\nno text,",
  },
  {
    "id": "zs-pixel-chibi",
    "model": "nai-diffusion-4-5-full",
    "name": "q版像素",
    "category": "像素",
    "note": "zhangsan：pixel art + dithering + chibi",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "tedain",
        "w": 1.95
      },
      {
        "tag": "nanami_yuki_(yuki77mi)",
        "w": 1.55
      },
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "houkisei",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 4::pixel art,dithering,chibi ::, 1.95::artist:tedain ::,  1.55::Artist:nanami_yuki_(yuki77mi) ::, 1.55::artist:nobusawa_osamu ::,  0.65::artist:houkisei ::, -2::3D, realistic ::,  no text",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 4:pixel art,dithering,chibi, 1.95:artist:tedain,  1.55:Artist:nanami_yuki_(yuki77mi), 1.55:artist:nobusawa_osamu,  0.65:artist:houkisei, -2:3D, realistic,  no text",
  },
  {
    "id": "zs-pixel-ero",
    "model": "nai-diffusion-4-5-full",
    "name": "像素瑟瑟",
    "category": "像素",
    "note": "zhangsan：像素 + blue_gk/kcccc",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "tedain",
        "w": 1.95
      },
      {
        "tag": "nanami_yuki_(yuki77mi)",
        "w": 1.55
      },
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "houkisei",
        "w": 0.65
      },
      {
        "tag": "blue_gk",
        "w": 0.45
      },
      {
        "tag": "kcccc",
        "w": 0.45
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 4::pixel art,dithering ::, 1.95::artist:tedain ::,  1.55::Artist:nanami_yuki_(yuki77mi) ::, 1.55::artist:nobusawa_osamu ::,  0.65::artist:houkisei ::,0.45::artist:blue_gk ::,0.45::artist:kcccc ::, -2::3D, realistic ::,  no text",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 4:pixel art,dithering, 1.95:artist:tedain,  1.55:Artist:nanami_yuki_(yuki77mi), 1.55:artist:nobusawa_osamu,  0.65:artist:houkisei,0.45:artist:blue_gk,0.45:artist:kcccc, -2:3D, realistic,  no text",
  },
  {
    "id": "zs-3d-blush",
    "model": "nai-diffusion-4-5-full",
    "name": "脸红3d？",
    "category": "3D写实",
    "note": "zhangsan：jagercoke 脸红 3D",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "jagercoke",
        "w": 1.75
      },
      {
        "tag": "tangerine_(dudu)",
        "w": 1.55
      },
      {
        "tag": "nixeu",
        "w": 1.15
      },
      {
        "tag": "naohiro_ito",
        "w": 0.65
      },
      {
        "tag": "bm94199",
        "w": 1.25
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::3D, realistic, photorealistic ::, 1.75::Artist:jagercoke ::,1.55::Artist:tangerine_(dudu) ::, 1.15::Artist:nixeu ::, 0.65::Artist:naohiro_ito ::,1.25::Artist:bm94199 ::,1.05::artist:seven_(sixplusone) ::,-5::2D ::, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:3D, realistic, photorealistic, 1.75:Artist:jagercoke,1.55:Artist:tangerine_(dudu), 1.15:Artist:nixeu, 0.65:Artist:naohiro_ito,1.25:Artist:bm94199,1.05:artist:seven_(sixplusone),-5:2D, year2025,cinematic lighting,volumetric lighting, soft shadows,no text,",
  },
  {
    "id": "zs-anime-warm",
    "model": "nai-diffusion-4-5-full",
    "name": "二次元温暖画风",
    "category": "二次元立绘",
    "note": "zhangsan：nobusawa + tedain 温暖画风",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "nobusawa_osamu",
        "w": 1.55
      },
      {
        "tag": "tedain",
        "w": 1.55
      },
      {
        "tag": "houkisei",
        "w": 0.65
      }
    ],
    "prompt": "4::masterpiece, best quality ::, 2::official art, year2025 ::, 1.55::artist:nobusawa_osamu ::, 1.55::artist:tedain ::, 0.65::artist:houkisei ::, -2::3D, chibi,realistic ::, no text",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "4:best quality, amazing quality, very aesthetic, 2:official art, year2025, 1.55:artist:nobusawa_osamu, 1.55:artist:tedain, 0.65:artist:houkisei, -2:3D, chibi,realistic, no text",
  },
  {
    "id": "zs-ukiyoe",
    "model": "nai-diffusion-4-5-full",
    "name": "浮世绘画风",
    "category": "浮世绘",
    "note": "zhangsan：喜多川歌麿浮世绘",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "Kitagawa Utamaro",
        "w": 1.5
      },
      {
        "tag": "tedain",
        "w": 0.7
      }
    ],
    "prompt": "2.0::Ukiyo-e ::,\n1.5::Japanese woodblock print ::,\n1.5::woodblock texture ::,\n1.5::bijin-ga (beauty painting) ::,\n1.5::Artist:Kitagawa Utamaro ::,\n0.7::Artist:tedain ::,\nTraditional Japanese art, flat colors, bold colors, strong outline, minimal shading, textured background,  intricate patterns, gold leaf accents, Edo period, muted colors, asymmetrical composition",
    "negative": "low quality, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated",
    "promptV5": "2.0:Ukiyo-e,\n1.5:Japanese woodblock print,\n1.5:woodblock texture,\n1.5:bijin-ga (beauty painting),\n1.5:Artist:Kitagawa Utamaro,\n0.7:Artist:tedain,\nTraditional Japanese art, flat colors, bold colors, strong outline, minimal shading, textured background,  intricate patterns, gold leaf accents, Edo period, muted colors, asymmetrical composition",
  },
  {
    "id": "zs-ink-wuxia",
    "model": "nai-diffusion-4-5-full",
    "name": "武侠水墨画风",
    "category": "水墨",
    "note": "zhangsan：xuedaixun + haban 水墨武侠",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "xuedaixun(ink_wash_painting)",
        "w": 1.75
      },
      {
        "tag": "haban_(haban35)(ink_wash_painting)",
        "w": 1.22
      },
      {
        "tag": "jagercoke",
        "w": 0.7
      },
      {
        "tag": "kcccc",
        "w": 0.7
      }
    ],
    "prompt": "masterpiece, ultra-detailed, \n2.0::ink_wash_painting ::,\n1.5::greyscale ::,\n1.5::spot color ::,\n1.75::Artist:xuedaixun(ink_wash_painting) ::,\n1.22::Artist:haban_(haban35)(ink_wash_painting) ::,\n0.7::Artist:jagercoke ::,\n0.7::Artist:kcccc ::,\ninkblot,ink,ink (medium),\ndynamic brushstroke texture, intentional blank space,\nsoft ink bleeding effect, wuxia atmosphere, traditional shan shui composition,no text",
    "negative": "low quality, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text",
    "promptV5": "masterpiece, ultra-detailed, \n2.0:ink_wash_painting,\n1.5:greyscale,\n1.5:spot color,\n1.75:Artist:xuedaixun(ink_wash_painting),\n1.22:Artist:haban_(haban35)(ink_wash_painting),\n0.7:Artist:jagercoke,\n0.7:Artist:kcccc,\ninkblot,ink,ink (medium),\ndynamic brushstroke texture, intentional blank space,\nsoft ink bleeding effect, wuxia atmosphere, traditional shan shui composition,no text",
  },
  {
    "id": "zs-chibi",
    "model": "nai-diffusion-4-5-full",
    "name": "心臓弱眞君",
    "category": "Q版",
    "note": "zhangsan：xinzoruo chibi 单画师",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "xinzoruo(chibi)",
        "w": 1.78
      }
    ],
    "prompt": "2.12::chibi ::,\n1.78::Artist:xinzoruo(chibi) ::,\nkawaii,  small body proportions, round face, soft lighting, pastel colors,no text",
    "negative": "big head, realistic, photorealistic, deformed, asymmetric eyes, long limbs, mature features, sharp edges, dark shadows, complex background, horror elements, monochrome, blood,  low quality, extra limbs, bad anatomy, muscular, adult proportions, gloomy atmosphere",
    "promptV5": "2.12:chibi,\n1.78:Artist:xinzoruo(chibi),\nkawaii,  small body proportions, round face, soft lighting, pastel colors,no text",
  },
  {
    "id": "zs-3d-portrait",
    "model": "nai-diffusion-4-5-full",
    "name": "3d人物画风",
    "category": "3D写实",
    "note": "zhangsan：jagercoke + yinse_qi_ji 人物",
    "source": "zhangsan nai4 预设",
    "artists": [
      {
        "tag": "jagercoke",
        "w": 1.2
      },
      {
        "tag": "yinse_qi_ji",
        "w": 1.4
      },
      {
        "tag": "nixeu",
        "w": 1.5
      },
      {
        "tag": "ria_(baka-neearts)",
        "w": 0.5
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.4
      }
    ],
    "prompt": "best quality, masterpiece, realistic,\n2.00::3D ::,\n1.20::Artist:jagercoke ::,\n1.40::Artist:yinse_qi_ji ::,\n1.50::Artist:nixeu ::,\n0.50::Artist:ria_(baka-neearts) ::,\n1.40::artist：seven_(sixplusone) ::,\nvery aesthetic, masterpiece, no text,photorealistic, hyperrealistic, realistic skin texture, skin pores,\nvolumetric lighting, soft shadows,\ndetailed eyes with reflections, eyelash details,\n8k,sharp focus, depth of field",
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution",
    "promptV5": "best quality, masterpiece, realistic,\n2.00:3D,\n1.20:Artist:jagercoke,\n1.40:Artist:yinse_qi_ji,\n1.50:Artist:nixeu,\n0.50:Artist:ria_(baka-neearts),\n1.40:artist：seven_(sixplusone),\nvery aesthetic, masterpiece, no text,photorealistic, hyperrealistic, realistic skin texture, skin pores,\nvolumetric lighting, soft shadows,\ndetailed eyes with reflections, eyelash details,\n8k,sharp focus, depth of field",
  },
  {
    "id": "zs2-dslr-3d",
    "model": "nai-diffusion-4-5-full",
    "name": "摄影级3D·DSLR",
    "category": "3D写实",
    "note": "画师串2025.11.17：DSLR 摄影级 3D，bm94199 2.25，附超长负面",
    "source": "画师串2025.11.17",
    "artists": [
      {
        "tag": "bm94199",
        "w": 2.25
      },
      {
        "tag": "wo_jiushi_kanbudong",
        "w": 1.75
      },
      {
        "tag": "ruanjia",
        "w": 1.35
      },
      {
        "tag": "seven_(sixplusone)",
        "w": 1.05
      },
      {
        "tag": "slash (slash-soft)",
        "w": 1.05
      },
      {
        "tag": "shal.e",
        "w": 0.85
      },
      {
        "tag": "nixeu",
        "w": 0.75
      },
      {
        "tag": "billyhhyb",
        "w": 0.55
      }
    ],
    "prompt": "5::masterpiece, best quality ::, 3.65::realistic, photorealistic ::, 1.15::love and deepspace ::, 2.25::Artist:bm94199 ::, 1.75::Artist:wo_jiushi_kanbudong ::, 1.35::Artist:ruanjia ::, 1.05::artist:seven_(sixplusone),Artist:slash (slash-soft) ::, 0.85::Artist:shal.e ::, 0.75::Artist:nixeu,qinshi_mingyue,douluo_dalu ::, 0.55::Artist:billyhhyb ::, -5::2D ::, 1.5::3D ::, cinematic, artistic, DSLR photo, 8k, sharp focus, extremely detailed,{{{cinematic lighting}}}, beautiful color grading, golden hour lighting, lens flare, depth of field,{muted color palette},no text,",
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n",
    "promptV5": "5:best quality, amazing quality, very aesthetic, 3.65:realistic, photorealistic, 1.15:love and deepspace, 2.25:Artist:bm94199, 1.75:Artist:wo_jiushi_kanbudong, 1.35:Artist:ruanjia, 1.05:artist:seven_(sixplusone),Artist:slash (slash-soft), 0.85:Artist:shal.e, 0.75:Artist:nixeu,qinshi_mingyue,douluo_dalu, 0.55:Artist:billyhhyb, -5:2D, 1.5:3D, cinematic, artistic, DSLR photo, 8k, sharp focus, extremely detailed,{{{cinematic lighting}}}, beautiful color grading, golden hour lighting, lens flare, depth of field,{muted color palette},no text,",
  },
  {
    "id": "zs2-cel",
    "model": "nai-diffusion-4-5-full",
    "name": "赛璐璐·平涂串",
    "category": "赛璐璐",
    "note": "画师串2025.11.17：赛璐璐平涂，drawdream1025 1.75",
    "source": "画师串2025.11.17",
    "artists": [
      {
        "tag": "drawdream1025",
        "w": 1.75
      },
      {
        "tag": "haneru",
        "w": 1.55
      },
      {
        "tag": "huwari_(dnwls3010)",
        "w": 1.55
      },
      {
        "tag": "cogecha",
        "w": 1.35
      },
      {
        "tag": "mocha_(cotton)",
        "w": 1.35
      },
      {
        "tag": "sushispin",
        "w": 1.35
      },
      {
        "tag": "neko_(yanshoujie)",
        "w": 1.25
      },
      {
        "tag": "hjl",
        "w": 1.25
      },
      {
        "tag": "arsenixc",
        "w": 1.25
      },
      {
        "tag": "tedain",
        "w": 1.25
      }
    ],
    "prompt": "5::masterpiece, best quality ::,2::official art ::,\n1.75::artist:drawdream1025 ::,\n1.55::artist:haneru,artist:huwari_(dnwls3010) ::,\n1.35::Artist:cogecha,artist:mocha_(cotton),artist:sushispin ::,\n1.25::artist:neko_(yanshoujie),artist:hjl,artist:arsenixc,artist:tedain ::,\n2.25::high contrast,cel shading,vibrant colors ::, cinematic lighting,no text,",
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n",
    "promptV5": "5:best quality, amazing quality, very aesthetic,2:official art,\n1.75:artist:drawdream1025,\n1.55:artist:haneru,artist:huwari_(dnwls3010),\n1.35:Artist:cogecha,artist:mocha_(cotton),artist:sushispin,\n1.25:artist:neko_(yanshoujie),artist:hjl,artist:arsenixc,artist:tedain,\n2.25:high contrast,cel shading,vibrant colors, cinematic lighting,no text,",
  },
  {
    "id": "zs2-official",
    "model": "nai-diffusion-4-5-full",
    "name": "官方立绘·高对比",
    "category": "二次元立绘",
    "note": "画师串2025.11.17：官方立绘高对比，vardan/torino_aqua",
    "source": "画师串2025.11.17",
    "artists": [
      {
        "tag": "vardan",
        "w": 1.55
      },
      {
        "tag": "torino_aqua",
        "w": 1.55
      },
      {
        "tag": "haneru",
        "w": 1.25
      },
      {
        "tag": "mocha_(cotton)",
        "w": 1.25
      },
      {
        "tag": "neko_(yanshoujie)",
        "w": 1.25
      },
      {
        "tag": "fuzichoco",
        "w": 1.25
      },
      {
        "tag": "toriyama akira",
        "w": 1.05
      },
      {
        "tag": "tedain",
        "w": 1.05
      },
      {
        "tag": "arsenixc",
        "w": 1.05
      },
      {
        "tag": "jessica_wijaya",
        "w": 1.05
      },
      {
        "tag": "rella",
        "w": 0.85
      },
      {
        "tag": "qiandaiyiyu",
        "w": 0.85
      },
      {
        "tag": "murata_yuusuke",
        "w": 0.85
      },
      {
        "tag": "sushispin",
        "w": 0.65
      },
      {
        "tag": "ogipote",
        "w": 0.65
      },
      {
        "tag": "yoneyama mai",
        "w": 0.65
      }
    ],
    "prompt": "5::masterpiece, best quality ::,2::official art, year2024, year2025 ::,\n1.55::Artist:vardan,artist:torino_aqua ::,\n1.25::artist:haneru,artist:mocha_(cotton),artist:neko_(yanshoujie),artist:fuzichoco ::,\n1.05::artist:toriyama akira,artist:tedain,artist:arsenixc,artist:jessica_wijaya ::,\n0.85::Artist:rella,Artist:qiandaiyiyu,Artist:murata_yuusuke ::,\n0.65::artist:sushispin,artist:ogipote,artist:yoneyama mai ::,\n1.35::rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting ::, no text,",
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n",
    "promptV5": "5:best quality, amazing quality, very aesthetic,2:official art, year2024, year2025,\n1.55:Artist:vardan,artist:torino_aqua,\n1.25:artist:haneru,artist:mocha_(cotton),artist:neko_(yanshoujie),artist:fuzichoco,\n1.05:artist:toriyama akira,artist:tedain,artist:arsenixc,artist:jessica_wijaya,\n0.85:Artist:rella,Artist:qiandaiyiyu,Artist:murata_yuusuke,\n0.65:artist:sushispin,artist:ogipote,artist:yoneyama mai,\n1.35:rim lighting, deep shadows,volumetric lighting,high contrast, cinematic lighting, no text,",
  }
]

const RECIPE_CATEGORIES = ["3D写实","二次元立绘","高对比","华丽日系","赛璐璐","水墨","Q版","浮世绘","油画","像素"];

module.exports = { RECIPES, RECIPE_CATEGORIES };

window.__libs["recipes"]=module.exports; })();
;(function(){ const module={exports:{}};
'use strict';

/**
 * 编排层
 *
 * 设计前提：调用方可能是 8B~9B 的小模型，写不好自由文本，也记不住 50 个画师。
 * 所以主路径是「候选收敛」：
 *   服务端先用确定性规则从画师库筛出 8 个候选（保证风格分散）
 *   → 模型只从这 8 个里挑 2-3 个
 *   → 拼装交给 methodology.buildPrompt
 * 模型失败就以候选里的前两名兜底，永远有结果。
 */

const M = __lib('methodology');

/* ------------------------------------------------------------------ */
/* 画师库检索                                                          */
/* ------------------------------------------------------------------ */

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function findArtist(name, catalog) {
  const n = norm(name);
  if (!n) return null;
  let hit = catalog.find((a) => norm(a.tag) === n);
  if (hit) return hit;
  hit = catalog.find(
    (a) =>
      a.tag.toLowerCase().replace(/\s+/g, '') ===
      String(name).toLowerCase().replace(/\s+/g, '')
  );
  if (hit) return hit;
  hit = catalog.find((a) => a.cn && a.cn.toLowerCase() === String(name).toLowerCase());
  if (hit) return hit;
  hit = catalog.find((a) => n.length >= 3 && (norm(a.tag).startsWith(n) || n.startsWith(norm(a.tag))));
  return hit || null;
}

function scoreArtist(a, q) {
  const s = q.toLowerCase().trim();
  if (!s) return 0;
  let score = 0;
  if (a.tag.toLowerCase() === s) score += 100;
  if (a.tag.toLowerCase().includes(s)) score += 40;
  if (a.cn && a.cn.toLowerCase().includes(s)) score += 40;
  if (a.style.includes(s)) score += 20;
  // kw 里有 3D / chibi / pixel 这类英文，必须统一小写比较
  for (const k of a.kw) {
    const kl = String(k).toLowerCase();
    if (kl.includes(s) || s.includes(kl)) score += 15;
  }
  if (a.desc.toLowerCase().includes(s)) score += 8;
  return score;
}

function searchArtists(catalog, { q = '', style = '', limit = 60, offset = 0 } = {}) {
  let list = catalog;
  if (style) list = list.filter((a) => a.style === style);

  if (q && q.trim()) {
    list = list
      .map((a) => ({ a, s: scoreArtist(a, q) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s || y.a.hot - x.a.hot)
      .map((x) => x.a);
  } else {
    list = [...list].sort((x, y) => y.hot - x.hot);
  }
  return { total: list.length, items: list.slice(offset, offset + limit) };
}

/* ------------------------------------------------------------------ */
/* 候选收敛：把 50 个画师压成 8 个候选                                  */
/* ------------------------------------------------------------------ */

/**
 * 给每个画师算「和这句创意的相关度」
 * scene 是原始中文描述，mood/styleHint 是已推断出的枚举
 */
function rankArtists(catalog, { scene = '', mood = '', styleHint = '' } = {}) {
  const text = String(scene || '');
  const lower = text.toLowerCase();
  return catalog
    .map((a) => {
      let score = a.hot / 100;
      const reasons = [];

      for (const k of a.kw) {
        const kl = String(k).toLowerCase();
        if (kl && lower.includes(kl)) {
          score += 30;
          reasons.push(k);
        }
      }
      if (styleHint && a.style === styleHint) {
        score += 45;
        reasons.push(`风格=${styleHint}`);
      }
      // 氛围词和风格分组有天然对应关系
      if (mood) {
        if (mood === '古风' && /暗调|华丽|厚涂/.test(a.style)) score += 8;
        if (mood === '科幻' && /暗调/.test(a.style)) score += 8;
        if (mood === '情绪' && /暗调|质质感|特化/.test(a.style)) score += 6;
        if (mood === '日常' && /清透|赛璐璐/.test(a.style)) score += 6;
      }
      return { artist: a, score, reasons };
    })
    .sort((x, y) => y.score - x.score);
}

/**
 * 收敛候选：按分数取，但强制风格分散
 * 保证模型看到的 8 个里有 3 个以上不同风格分组，否则它只会挑一堆同挂
 */
function pickCandidates(ranked, want = 8) {
  const picked = [];
  const perStyle = new Map();
  const styleOrder = [];

  // 第一轮：每个风格分组最多先取 2 个，保证分散
  for (const r of ranked) {
    if (picked.length >= want) break;
    const used = perStyle.get(r.artist.style) || 0;
    if (used >= 2) continue;
    perStyle.set(r.artist.style, used + 1);
    if (!styleOrder.includes(r.artist.style)) styleOrder.push(r.artist.style);
    picked.push(r);
  }
  // 第二轮：不够就按分数补满
  for (const r of ranked) {
    if (picked.length >= want) break;
    if (!picked.includes(r)) picked.push(r);
  }
  return picked.map((r) => ({
    tag: r.artist.tag,
    cn: r.artist.cn,
    style: r.artist.style,
    desc: r.artist.desc,
    weight: r.artist.weight,
    reason: r.reasons.length ? r.reasons.join('、') : '综合匹配'
  }));
}

/**
 * 从候选里做确定性选择：分数最高的 + 一个不同风格的
 * 这是 LLM 失败时的兜底，也是「不用 LLM」时的主路径
 */
function pickFromCandidates(candidates) {
  if (!candidates.length) return [];
  const first = candidates[0];
  const second = candidates.find((c) => c.style !== first.style) || candidates[1];
  return [first, second].filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* 中文 → tag（确定性翻译，不依赖模型）                                 */
/* ------------------------------------------------------------------ */

const CN_DICT = [
  [/少女|女孩|妹子|女主|女子/, '1girl'],
  [/少年|男孩|男主/, '1boy'],
  [/两个|双人|两人/, '2girls'],
  [/精灵/, 'elf'],
  [/猫耳/, 'cat ears'],
  [/狐耳/, 'fox ears'],
  [/长发/, 'long hair'],
  [/短发/, 'short hair'],
  [/白发|银发/, 'white hair'],
  [/黑发/, 'black hair'],
  [/金发/, 'blonde hair'],
  [/红发/, 'red hair'],
  [/汉服/, 'hanfu'],
  [/和服/, 'kimono'],
  [/旗袍/, 'china dress'],
  [/校服/, 'school uniform'],
  [/盔甲|铠甲/, 'armor'],
  [/西装/, 'suit'],
  [/长裙/, 'long dress'],
  [/白裙|连衣裙/, 'white dress'],
  [/斗篷/, 'cloak'],
  [/面纱/, 'veil'],
  [/机械臂|义肢/, 'mechanical arm'],
  [/赛博/, 'cyberpunk'],
  [/都市/, 'city'],
  [/剑|佩剑/, 'holding sword'],
  [/刀/, 'katana'],
  [/弓/, 'bow (weapon)'],
  [/伞/, 'holding umbrella'],
  [/书/, 'holding book'],
  [/雨/, 'rain'],
  [/雪/, 'snow'],
  [/雾/, 'mist'],
  [/夜/, 'night'],
  [/黄昏|夕阳/, 'sunset'],
  [/清晨|黎明/, 'sunrise'],
  [/月光/, 'moonlight'],
  [/竹林/, 'bamboo forest'],
  [/森林/, 'forest'],
  [/古寺|寺庙|寺院/, 'temple'],
  [/客栈|酒馆/, 'inn'],
  [/宫殿|皇宫/, 'palace'],
  [/庭院/, 'courtyard'],
  [/街道|街/, 'street'],
  [/屋顶/, 'rooftop'],
  [/海边|海滩/, 'beach'],
  [/海/, 'ocean'],
  [/山/, 'mountain'],
  [/湖/, 'lake'],
  [/花田/, 'flower field'],
  [/樱花/, 'cherry blossoms'],
  [/灯笼/, 'lanterns'],
  [/室内/, 'indoors'],
  [/室外|户外/, 'outdoors'],
  [/特写/, 'close-up'],
  [/回头/, 'looking back'],
  [/站立|站着/, 'standing'],
  [/坐|坐着/, 'sitting'],
  [/奔跑|跑/, 'running'],
  [/战斗|打斗/, 'fighting stance'],
  [/背影/, 'from behind'],
  [/侧脸/, 'profile'],
  [/微笑/, 'smile'],
  [/流泪|哭/, 'tears'],
  [/血/, 'blood'],
  [/废墟/, 'ruins'],
  [/星空/, 'starry sky']
];

function ideaToSubject(idea) {
  const text = String(idea || '');
  const tags = [];
  let rest = text;

  for (const [re, tag] of CN_DICT) {
    if (re.test(rest)) {
      tags.push(tag);
      rest = rest.replace(new RegExp(re.source, 'g'), ' ');
    }
  }
  if (!tags.some((t) => /^(1girl|1boy|2girls|2boys|no humans)/.test(t))) {
    tags.unshift('1girl');
  }
  // 没被词典吃掉的英文片段保留
  const ascii = rest.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...tags, ascii].filter(Boolean).join(', ');
}

/* ------------------------------------------------------------------ */
/* LLM 调用                                                            */
/* ------------------------------------------------------------------ */

/** 把用户填的地址规范成 OpenAI 兼容 baseUrl：去尾斜杠、裸域名补 /v1 */
function normalizeBaseUrl(raw) {
  let base = String(raw || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('未配置 LLM 接口地址');
  if (!/^https?:\/\//i.test(base)) throw new Error('接口地址要以 http:// 或 https:// 开头');
  // 只给裸域名/端口补 /v1；用户自定义的 /api/... 路径保持原样
  if (!/\/v\d+$/i.test(base) && !/\/api\//i.test(base)) base += '/v1';
  return base;
}

/** fetch failed 对用户毫无信息量，翻成人话 */
function friendlyFetchError(e, url) {
  const msg = String((e && e.message) || e || '未知错误');
  if (!/fetch failed/i.test(msg)) return msg;
  const cause = e && e.cause;
  const code = String((cause && cause.code) || (cause && cause.message) || '');
  if (/ECONNREFUSED/i.test(code)) return `连接被拒绝：${url} 没有服务监听，检查服务是否启动、端口是否正确`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(code)) return `域名解析失败：检查地址拼写或 DNS`;
  if (/CERT|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) return `证书校验失败：检查 https 地址或系统证书`;
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/i.test(code)) return `连接超时：服务不可达或被防火墙拦截`;
  return `网络请求失败（${code || '原因未知'}）：检查地址、代理与本机服务`;
}

/** 模型名留空时，直接从接口自己的模型列表取第一个 */
async function resolveModel(base, llm) {
  if (llm.model && String(llm.model).trim()) return String(llm.model).trim();
  const headers = llm.apiKey ? { Authorization: `Bearer ${llm.apiKey}` } : {};
  const r = await fetch(`${base}/models`, {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error(`没填模型名，且接口模型列表返回 ${r.status}；请到设置里点「拉取模型」`);
  const d = await r.json();
  const model = ((d && d.data) || []).map((x) => x && (x.id || x.name)).find(Boolean);
  if (!model) throw new Error('接口没返回任何模型，请在设置里点「拉取模型」并选一个');
  return String(model);
}

async function chat(llm, messages, opts = {}) {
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
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeout || 90000)
    });
  } catch (e) {
    throw new Error(friendlyFetchError(e, base));
  }

  if (!res.ok) {
    const t = await res.text().catch(() => '');
    const hint = res.status === 401 ? '（Key 缺失/无权限，BiOS 需要 bios- 开头的 serverless Key）'
      : res.status === 404 ? '（模型 slug 不存在，点「拉取模型」重选）'
      : res.status === 402 ? '（账户余额不足）' : '';
    throw new Error(`接口返回 ${res.status}${hint}：${t.slice(0, 240)}`);
  }

  const data = await res.json();
  const msg = data.choices && data.choices[0] && data.choices[0].message;
  let content = (msg && msg.content) || '';
  if (!content && msg && msg.reasoning_content) content = msg.reasoning_content;
  return content;
}

/** 容忍小模型的脏 JSON：代码块、尾逗号、单引号 */
function parsePlan(text) {
  if (!text) throw new Error('LLM 返回为空');
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/g, '').trim();

  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('LLM 返回里没有 JSON 对象');
  s = s.slice(start, end + 1);

  try {
    return JSON.parse(s);
  } catch {
    /* 继续尝试修复 */
  }

  const repaired = s
    .replace(/,\s*([}\]])/g, '$1') // 尾逗号
    .replace(/'/g, '"') // 单引号
    .replace(/([{,]\s*)([A-Za-z_][\w]*)\s*:/g, '$1"$2":'); // 裸键名
  try {
    return JSON.parse(repaired);
  } catch {
    // 最后兜底：只要抓到 artists 数组就够了
    const m = s.match(/"artists"\s*:\s*\[([^\]]*)\]/);
    if (m) {
      const artists = m[1]
        .split(',')
        .map((x) => x.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
      return { artists };
    }
    throw new Error('LLM 返回无法解析为 JSON');
  }
}

/**
 * 给 9B 级别模型用的 system prompt：
 * 短、有枚举、只有一个示例、明确说"只输出 JSON"。
 */
function buildCandidatePrompt(candidates, mood, styleHint) {
  const lines = candidates
    .map((c, i) => `${i + 1}. ${c.tag}｜${c.style}｜${c.desc}`)
    .join('\n');

  const styleList = Object.keys(M.TECHNIQUE).join(' / ');

  return `你是 NovelAI 出图助手。任务：从候选画师里挑 2 到 3 个，组成一组互补的画风。

## 候选画师（只能从这里挑，名字必须一字不差）
${lines}

## 输出格式
只输出 JSON，不要解释，不要代码块：
{"artists":["名字1","名字2"],"style":"风格分组","mood":"氛围","subject":"英文tag","note":"一句话理由"}

## 规则
1. artists 选 2-3 个，必须来自上面候选。
2. 不要全选同一类风格，选互补的（一个定画风，一个补质感或光影）。
3. style 从这些里选一个：${styleList}
4. mood 从这些里选一个：${M.MOODS.join(' / ')}
5. subject 写英文 danbooru tag，先写人数（1girl / 1boy / 2girls），再写外观服装动作场景。
6. 用户已经给了氛围倾向：${mood}${styleHint ? `，风格倾向：${styleHint}` : ''}

## 示例
候选：atdan｜清透日系｜干净通透；wlop｜厚涂写实｜影视级打光
用户：夏天海边的少女
输出：{"artists":["atdan","wlop"],"style":"清透日系","mood":"日常","subject":"1girl, solo, white dress, beach, smile, sunlight","note":"atdan 出清透海边的通透感，wlop 补光"}`;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

function finalizePlan({ artists, style, mood, subject, note }, ctx) {
  const warnings = M.auditCombo(artists);

  // 风格分组：优先用主画师的，其次用推断的
  let finalStyle = style && M.TECHNIQUE[style] ? style : '';
  if (!finalStyle) {
    finalStyle = ctx.styleHint && M.TECHNIQUE[ctx.styleHint] ? ctx.styleHint : '';
  }
  if (!finalStyle && artists[0]) finalStyle = artists[0].style;

  const finalMood = M.LIGHTING[mood] ? mood : ctx.mood;

  let finalSubject = String(subject || '').trim();
  if (!finalSubject) finalSubject = ideaToSubject(ctx.idea);
  if (!/\b(1girl|1boy|2girls|2boys|no humans|solo)\b/i.test(finalSubject)) {
    finalSubject = `1girl, ${finalSubject}`;
  }

  const built = M.buildPrompt({
    artists: artists.map((a) => a.tag),
    style: finalStyle,
    mood: finalMood,
    subject: finalSubject,
    composition: ctx.composition,
    model: ctx.model,
    weights: false
  });

  return {
    plan: {
      artists: artists.map((a) => a.tag),
      artistsDetail: artists.map((a) => ({ tag: a.tag, cn: a.cn, style: a.style })),
      style: finalStyle,
      mood: finalMood,
      composition: ctx.composition,
      // 实际拼进去的原文，前端「填入编辑器」时用它还原
      technique: M.TECHNIQUE[finalStyle] || '',
      lighting: M.LIGHTING[finalMood] || '',
      subject: finalSubject,
      negative: built.negative,
      note: String(note || '').trim()
    },
    prompt: built.prompt,
    negative: built.negative,
    warnings
  };
}

/**
 * 主入口
 * @returns {{plan, prompt, negative, source, dropped, warnings, candidates, error?}}
 */
async function compose({ llm, idea, catalog, styleHint = '', useLLM = true, model = '' }) {
  const mood = M.inferMood(idea);
  const composition = M.inferComposition(idea);

  const ranked = rankArtists(catalog, { scene: idea, mood, styleHint });
  const candidates = pickCandidates(ranked, 8);
  const ctx = { idea, mood, composition, styleHint, model };

  const fallback = () => {
    const picked = pickFromCandidates(candidates);
    const out = finalizePlan(
      {
        artists: picked,
        style: picked[0] ? picked[0].style : '',
        mood,
        subject: ideaToSubject(idea),
        note: '规则编排（未使用模型）'
      },
      ctx
    );
    return { ...out, source: 'fallback', dropped: [], candidates };
  };

  if (!useLLM || !llm || !llm.enabled || !llm.baseUrl) return fallback();

  try {
    const content = await chat(
      llm,
      [
        { role: 'system', content: buildCandidatePrompt(candidates, mood, styleHint) },
        { role: 'user', content: `创意：${idea}` }
      ],
      { json: true, maxTokens: 600 }
    );
    const raw = parsePlan(content);

    // 严格对齐候选：模型编的名字一律映射到候选里最像的
    const dropped = [];
    const chosen = [];
    for (const name of Array.isArray(raw.artists) ? raw.artists : []) {
      const clean = String(name).trim();
      if (!clean) continue;
      const exact = candidates.find((c) => norm(c.tag) === norm(clean));
      const loose = exact || candidates.find((c) => norm(c.tag).includes(norm(clean)) || norm(clean).includes(norm(c.tag)));
      if (loose) {
        if (!chosen.find((c) => c.tag === loose.tag)) chosen.push(loose);
      } else {
        dropped.push(clean);
      }
    }

    if (!chosen.length) {
      const out = fallback();
      return { ...out, dropped, error: '模型没选出有效画师，已用规则兜底' };
    }

    const out = finalizePlan(
      {
        artists: chosen.slice(0, 4),
        style: raw.style,
        mood: raw.mood,
        subject: raw.subject,
        note: raw.note
      },
      ctx
    );
    return { ...out, source: 'llm', dropped, candidates };
  } catch (e) {
    const out = fallback();
    return { ...out, error: e.message };
  }
}

module.exports = {
  norm,
  findArtist,
  scoreArtist,
  searchArtists,
  rankArtists,
  pickCandidates,
  pickFromCandidates,
  ideaToSubject,
  chat,
  parsePlan,
  buildCandidatePrompt,
  compose,
  normalizeBaseUrl,
  friendlyFetchError,
  resolveModel,
  CN_DICT,
  DEFAULT_NEGATIVE: M.NEGATIVE.base
};

window.__libs["compose"]=module.exports; })();
