/**
 * workflow-concepts.js —— 中文描述 → 画面 tag 的映射层
 *
 * 为什么要有这一层：词库检索是按热度/维度取候选的，描述里没提的词
 * （dark-skinned_male、eyepatch、tears…）也会进候选，模型从候选里挑，
 * 挑出来仍然是偏的。这里先把描述里「确实说到的东西」翻译成 tag，
 * 这些 tag 优先入选，其余维度只在描述命中时补。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XLW_CONCEPTS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // 中文关键词 → tag 列表（按「维度」归类，方便按维度补词）
  const LEXICON = {
    // 主体
    '少女': ['1girl', 'solo', 'female'], '女孩': ['1girl', 'solo'], '女子': ['1girl', 'solo'],
    '女剑客': ['1girl', 'solo', 'female'], '女教师': ['1girl', 'solo'], '女仆': ['1girl', 'maid'],
    '少年': ['1boy', 'solo', 'male'], '男孩': ['1boy', 'solo'], '男人': ['1boy', 'solo'],
    '萝莉': ['1girl', 'child'], '双子': ['2girls'], '多人': ['multiple_girls'],

    // 发型
    '长发': ['long_hair'], '短发': ['short_hair'], '中长发': ['medium_hair'],
    '双马尾': ['twintails'], '马尾': ['ponytail'], '单马尾': ['ponytail'],
    '卷发': ['wavy_hair'], '直发': ['straight_hair'], '齐刘海': ['blunt_bangs'],
    '双马尾辫': ['twin_braids'], '编发': ['braid'],

    // 发色 / 眼
    '黑发': ['black_hair'], '金发': ['blonde_hair'], '白发': ['white_hair'], '银发': ['silver_hair'],
    '棕发': ['brown_hair'], '红发': ['red_hair'], '粉发': ['pink_hair'], '蓝发': ['blue_hair'],
    '紫发': ['purple_hair'], '绿发': ['green_hair'],
    '蓝眼': ['blue_eyes'], '红眼': ['red_eyes'], '金眼': ['yellow_eyes'], '绿眼': ['green_eyes'],
    '紫眼': ['purple_eyes'], '异色瞳': ['heterochromia'], '闭眼': ['closed_eyes'], '回头看': ['looking_back'],

    // 服装
    '红衣': ['red_clothes'], '红裙': ['red_dress'], '白裙': ['white_dress'], '黑裙': ['black_dress'],
    '汉服': ['hanfu'], '和服': ['kimono'], '校服': ['school_uniform'], '制服': ['uniform'],
    '盔甲': ['armor'], '风衣': ['coat'], '斗篷': ['cape'], '旗袍': ['qipao'], '婚纱': ['wedding_dress'],
    '泳装': ['swimsuit'], '休闲装': ['casual'], '西装': ['suit'], '雨衣': ['raincoat'],

    // 道具 / 武器
    '剑': ['sword', 'weapon'], '长剑': ['sword', 'weapon'], '刀': ['katana', 'weapon'],
    '枪': ['gun'], '弓': ['bow_(weapon)'], '伞': ['umbrella'], '法杖': ['staff'],
    '猫耳': ['cat_ears'], '兔耳': ['rabbit_ears'], '角': ['horns'], '翅膀': ['wings'],
    '面具': ['mask'], '眼镜': ['glasses'], '书': ['book'], '花': ['flower'],

    // 场景
    '夜': ['night'], '夜晚': ['night'], '雨': ['rain'], '雨天': ['rain'], '雪': ['snow'],
    '黄昏': ['sunset'], '日出': ['sunrise'], '白天': ['day'],
    '森林': ['forest'], '竹林': ['bamboo_forest'], '城市': ['city'], '街头': ['street'],
    '教室': ['classroom'], '学校': ['school'], '海边': ['ocean'], '沙滩': ['beach'],
    '山': ['mountain'], '神社': ['shrine'], '寺': ['temple'], '古寺': ['temple'], '寺庙': ['temple'],
    '废墟': ['ruins'], '宇宙': ['space'], '室内': ['indoors'], '室外': ['outdoors'],
    '咖啡厅': ['cafe'], '图书馆': ['library'], '街道': ['street'], '樱花': ['cherry_blossoms'],

    // 动作 / 表情
    '坐': ['sitting'], '站': ['standing'], '躺': ['lying'], '跑': ['running'],
    '跳': ['jumping'], '走': ['walking'], '微笑': ['smile'], '哭': ['crying'],
    '生气': ['angry'], '惊讶': ['surprised'], '回眸': ['looking_back'],

    // 风格
    '赛博朋克': ['cyberpunk'], '水墨': ['ink_wash'], '写实': ['photorealistic'],
    '动漫': ['anime'], '复古': ['retro'], '蒸汽朋克': ['steampunk'], '奇幻': ['fantasy']
  };

  // 描述里没提到就必须剔除的噪声 tag（表情/配饰/多人/肤色等）
  const NOISE = /(crying|tears|eyepatch|wavy_mouth|mole_under|naughty_face|pink_lips|pout|blush_stickers|finger_to_mouth|dark-skinned|demon_girl|magical_girl|fox_girl|multiple_girls|multiple_boys|crowd|glasses|pantyhose|open_clothes|alternate_costume|thighhighs|hair_ornament|hair_flower|hair_ribbon|hair_bow|hairband|hairclip|sidelocks|parted_bangs|swept_bangs|blunt_bangs)/i;

  /** 从描述里抽出概念 tag（去重、保序） */
  function matchTags(idea) {
    const text = String(idea || '');
    const out = [];
    for (const key of Object.keys(LEXICON)) {
      if (text.indexOf(key) >= 0) {
        for (const t of LEXICON[key]) if (out.indexOf(t) < 0) out.push(t);
      }
    }
    return out;
  }

  /** 一条 tag 是否属于「描述里没提到就该删」的噪声类 */
  function isNoise(tag) {
    return NOISE.test(String(tag || ''));
  }

  /** 过滤：命中概念的留下；噪声类一律删；其余保留 */
  function filterTags(tags, matched) {
    const keep = new Set(matched || []);
    return (tags || []).filter((t) => {
      const tag = String(t || '');
      if (!tag) return false;
      if (keep.has(tag)) return true;
      return !isNoise(tag);
    });
  }

  return { LEXICON, matchTags, isNoise, filterTags };
});
