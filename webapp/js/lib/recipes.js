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
    "negative": "low quality, worst quality,artist collaboration ,bad anatomy,extra fingers,extra legs, missing legs, missing fingers, unnatural body, bad proportions, deformed hands, unrealistic eyes, plastic skin, doll-like, blurry background, poorly drawn face, text, watermark, abstract background, low resolution"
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": ""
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
    "negative": "low quality,artist collaboration, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text"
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
    "negative": "artist collaboration,big head, realistic, photorealistic, deformed, asymmetric eyes, long limbs, mature features, sharp edges, dark shadows, complex background, horror elements, monochrome, blood,  low quality, extra limbs, bad anatomy, muscular, adult proportions, gloomy atmosphere"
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
    "negative": "low quality,artist collaboration, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": ""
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "low quality, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated"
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
    "negative": "low quality, cartoonish, modern clothing,\nphotorealistic details, vibrant colors,\ncrowded elements, English text, anime eyes,\nmechanical parts, perfect symmetry, oversaturated,text"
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
    "negative": "big head, realistic, photorealistic, deformed, asymmetric eyes, long limbs, mature features, sharp edges, dark shadows, complex background, horror elements, monochrome, blood,  low quality, extra limbs, bad anatomy, muscular, adult proportions, gloomy atmosphere"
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
    "negative": "worst quality,low quality,artist collaboration, bad anatomy,extra fingers,extra legs, missing legs, missing fingers, mutation, text, watermark, low resolution"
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
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n"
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
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n"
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
    "negative": "2::artist collaboration::,low quality, worst quality, bad quality, lowres, blurry, {{floating particles}},noise, noisy, jpeg artifacts, compression artifacts, scan artifacts, error, glitch, damaged, chromatic aberration, artifacts, censored, 2::text ::, letters, title, language text, watermark, signature, username, artist name, bad anatomy, anatomical error, broken anatomy, bad proportions, deformed, disfigured, malformed, poorly drawn face, ugly face, bad face drawing, poorly drawn hands, bad hand drawing, ugly hands, poor hand details, extra fingers, missing fingers, fused fingers, incorrect number of fingers, extra limbs, missing limbs, disconnected limbs, fused body parts, extra toes, missing toes, incorrect number of toes, sketch, line art, unfinished, messy, ugly, bad art, artistic error, abstract,\n"
  }
]

const RECIPE_CATEGORIES = ["3D写实","二次元立绘","高对比","华丽日系","赛璐璐","水墨","Q版","浮世绘","油画","像素"];

module.exports = { RECIPES, RECIPE_CATEGORIES };
