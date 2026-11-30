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
