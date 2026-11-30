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
