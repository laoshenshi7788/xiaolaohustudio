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

const M = require('./methodology');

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
