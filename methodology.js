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
