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
