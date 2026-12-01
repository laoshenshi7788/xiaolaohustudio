'use strict';

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', isErr);
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), isErr ? 4200 : 2000);
}

async function api(url, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  // 对外开放（非本机访问）时接口要令牌，这里带上以便界面照常工作
  if (S && S.config && S.config.apiToken) headers['X-API-Token'] = S.config.apiToken;

  const res = await fetch(url, { headers, ...opts });
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `请求失败（${res.status}）`);
  }
  return data;
}

const fmtDur = (sec) => {
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s ? `${m} 分 ${s} 秒` : `${m} 分`;
};

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const DRAFT_KEY = 'nai-studio-draft-v1';

const S = {
  config: { hasKey: false, intervalSeconds: 50, keyHint: '' },
  presets: { styles: [], templates: [], negatives: [], models: [], sizes: [] },
  jobs: [],
  wall: [],
  activePreset: null,
  recipes: [],
  recipeCats: [],
  recipeCat: '',
  activeRecipe: null,
  lbIndex: -1,
  rendered: new Map(),
  pollTimer: null
};

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  try {
    const data = await api('/api/bootstrap');
    S.presets = data.presets;
    S.config = data.config;
  } catch (e) {
    toast('后端未启动：' + e.message, true);
    return;
  }

  renderPresets();
  renderTemplates();
  renderNegativeChips();
  initAbout();
  renderModelOptions();
  renderSizeOptions();
  renderStyleHint();
  bindEvents();
  // 先按当前后端摆好工作台，再恢复草稿（草稿里的字段值优先）
  applyBackendUI(currentBackendId(), readDraft());
  restoreDraft();
  updateAiPill();
  syncPendingArtists();
  loadRecipes();

  loadBackends(); // 后端清单：驱动工作台参数与「当前后端」就绪判断
  if (!currentBackendReady()) {
    openSettings();
    toast('先在当前出图后端里填好地址 / Key 才能出图');
  }

  poll();
}

/* ------------------------------------------------------------------ */
/* 关于 / 更新检查                                                      */
/* ------------------------------------------------------------------ */

async function initAbout() {
  const line = $('#aboutLine');
  const repoEl = $('#aboutRepo');
  let info = null;
  try {
    info = await api('/api/app-info');
  } catch (e) {
    if (line) line.textContent = '无法读取版本信息';
    return;
  }
  if (line) {
    line.textContent = `${info.name} · v${info.version}${info.license ? ' · ' + info.license : ''}`;
  }
  if (repoEl) {
    if (info.repo) {
      repoEl.textContent = 'GitHub：' + info.repo;
      const btn = $('#btnOpenRepo');
      if (btn) {
        btn.hidden = false;
        btn.onclick = () => window.open('https://github.com/' + info.repo, '_blank', 'noopener');
      }
    } else {
      repoEl.textContent = '仓库地址未配置：上传 GitHub 后在 server.js 的 APP_INFO.repo 填 owner/repo，检查更新即可用。';
    }
  }
  const btnAbout = $('#btnAboutPage');
  if (btnAbout) {
    btnAbout.addEventListener('click', () => window.open('/about', '_blank', 'noopener'));
  }

  const btnUp = $('#btnCheckUpdate');
  if (btnUp) {
    btnUp.addEventListener('click', async () => {
      const out = $('#aboutUpdateResult');
      if (out) out.textContent = '正在检查…';
      try {
        const r = await api('/api/update-check');
        if (!out) return;
        if (!r.configured) out.textContent = '未配置 GitHub 仓库，无法检查更新';
        else if (!r.ok) out.textContent = '检查失败：' + (r.error || 'HTTP ' + r.status);
        else out.textContent = r.hasUpdate ? `发现新版本 ${r.latest}（当前 ${r.current}）` : `已是最新版本 ${r.current}`;
      } catch (e) {
        if (out) out.textContent = '检查失败：' + e.message;
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* 渲染：预设 / 模板 / 选项                                             */
/* ------------------------------------------------------------------ */

function renderPresets() {
  const wrap = $('#presetGrid');
  wrap.innerHTML = '';
  for (const p of S.presets.styles) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset';
    btn.dataset.id = p.id;
    btn.title = p.note;
    btn.innerHTML = `<span class="preset-name">${p.name}</span><span class="preset-tags">${p.tags.join(' · ')}</span>`;
    // 第一次用这个画风预设出图后，那张图会自动成为它的封面，顶掉纯色块
    const cover = `/images/cover-preset-${encodeURIComponent(p.id)}.png`;
    const probe = new Image();
    probe.onload = () => {
      btn.classList.add('has-cover');
      btn.style.setProperty('--preset-cover', `url("${cover}")`);
    };
    probe.src = cover;
    btn.addEventListener('click', () => applyPreset(p));
    wrap.appendChild(btn);
  }
}

function applyPreset(p) {
  $('#artists').value = p.artists || '';
  $('#style').value = p.style || '';
  S.activePreset = p.id;
  $$('.preset').forEach((el) => el.classList.toggle('active', el.dataset.id === p.id));
  updateComputed();
  saveDraft();
  toast(`已套用「${p.name}」`);
}

function renderTemplates() {
  const wrap = $('#templateRow');
  wrap.innerHTML = '';
  for (const t of S.presets.templates) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = t.name;
    b.title = t.prompt;
    b.addEventListener('click', () => {
      $('#prompt').value = t.prompt;
      updateComputed();
      saveDraft();
    });
    wrap.appendChild(b);
  }
}

function renderNegativeChips() {
  const wrap = $('#negChips');
  wrap.innerHTML = '';
  for (const n of S.presets.negatives) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = n.name;
    b.title = n.value;
    b.addEventListener('click', () => {
      const ta = $('#negative');
      const cur = ta.value.trim();
      const parts = cur ? cur.split(/,\s*/) : [];
      for (const tag of n.value.split(/,\s*/)) {
        if (!parts.includes(tag)) parts.push(tag);
      }
      ta.value = parts.join(', ');
      updateComputed();
      saveDraft();
    });
    wrap.appendChild(b);
  }
}

function renderModelOptions() {
  const sel = $('#model');
  sel.innerHTML = '';
  const groups = {};
  for (const m of S.presets.models) (groups[m.group] ||= []).push(m);
  for (const [g, list] of Object.entries(groups)) {
    const og = document.createElement('optgroup');
    og.label = g;
    for (const m of list) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = `${m.label} — ${m.note}`;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  sel.value = S.config.model || S.presets.models[0].id;
}

function renderSizeOptions() {
  const sel = $('#size');
  sel.innerHTML = '';
  for (const s of S.presets.sizes) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.label;
    sel.appendChild(o);
  }
  sel.value = '832x1216';
}

function renderStyleHint() {
  const sel = $('#styleHint');
  for (const g of S.presets.styleGroups || []) {
    const o = document.createElement('option');
    o.value = g;
    o.textContent = g;
    sel.appendChild(o);
  }
}

function updateAiPill() {
  const on = !!(S.config.llm && S.config.llm.enabled);
  const pill = $('#aiPill');
  pill.textContent = on ? `已接 ${S.config.llm.model || 'Qwen'}` : '未开启 · 走规则';
  pill.classList.toggle('on', on);
}

/* ------------------------------------------------------------------ */
/* 配方库                                                              */
/* ------------------------------------------------------------------ */

async function loadRecipes() {
  try {
    const d = await api('/api/recipes');
    S.recipes = d.items || [];
    S.recipeCats = d.categories || [];
    $('#recipeCount').textContent = `${d.total} 组`;
    renderRecipeCats();
    renderRecipeList();
    if (typeof renderInspire === 'function') renderInspire();
  } catch (e) {
    $('#recipeList').innerHTML = `<div class="micro">配方加载失败：${escapeHtml(e.message)}</div>`;
  }
}

function renderRecipeCats() {
  const box = $('#recipeCats');
  box.innerHTML = '';
  const mk = (label, val) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (S.recipeCat === val ? ' on' : '');
    b.textContent = label;
    b.style.cssText = S.recipeCat === val
      ? 'color:var(--gold);border-color:rgba(216,169,95,.55);background:var(--gold-soft)'
      : '';
    b.onclick = () => {
      S.recipeCat = val;
      renderRecipeCats();
      renderRecipeList();
    };
    box.appendChild(b);
  };
  mk('全部', '');
  for (const c of S.recipeCats) mk(c, c);
}

function renderRecipeList() {
  const box = $('#recipeList');
  box.innerHTML = '';
  const list = S.recipeCat ? S.recipes.filter((r) => r.category === S.recipeCat) : S.recipes;
  if (!list.length) {
    box.innerHTML = '<div class="micro">这一类暂时没有配方</div>';
    return;
  }
  for (const r of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'recipe-item' + (S.activeRecipe === r.id ? ' active' : '');
    b.innerHTML =
      `<span class="recipe-name">${escapeHtml(r.name)}</span>` +
      `<span class="recipe-note">${escapeHtml(r.note)}</span>` +
      `<span class="recipe-meta">${escapeHtml(r.category)} · ${r.artistCount} 画师</span>`;
    b.addEventListener('click', () => applyRecipe(r));
    box.appendChild(b);
  }
}

function applyRecipe(r) {
  S.activeRecipe = r.id;
  S.activePreset = null;
  $$('.preset').forEach((el) => el.classList.remove('active'));

  $('#artists').value = '';
  // 配方自带 V4.5 / V5 双版本提示词：按当前选中的模型自动用对应版本
  const modelSel = $('#model');
  const curModel = modelSel ? modelSel.value : '';
  const isV5 = /nai-diffusion-5/.test(curModel);
  const promptToUse = (isV5 && r.promptV5) ? r.promptV5 : r.prompt;
  $('#style').value = promptToUse; // 配方是成品串，整段放进风格位
  $('#negative').value = r.negative || '';
  $('#recipeSummary').textContent = r.name;

  renderRecipeList();
  updateComputed();
  saveDraft();
  toast(`已套用「${r.name}」，写主体后直接生成`);
  $('#prompt').focus();
}

/** 图片逆向：把从 PNG 读回的提示词与参数填进表单 */
function applyInspect(d) {
  if (!d) return;
  if (d.prompt) {
    const p = $('#prompt');
    if (p) {
      p.value = d.prompt;
      p.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  if (d.negative) {
    const n = $('#negative');
    if (n) {
      n.value = d.negative;
      n.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  if (d.withParams) {
    const setRange = (sel, val) => {
      const el = $(sel);
      if (!el || val == null || val === '') return;
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setRange('#steps', d.steps);
    setRange('#guidance', d.guidance);
    const seedEl = $('#seed');
    if (seedEl && d.seed != null && d.seed !== '') seedEl.value = d.seed;
  }
  updateComputed();
  saveDraft();
  toast(d.withParams ? '已逆向填入提示词与参数' : '已逆向填入提示词');
}

/** 对话助手发来的动作：直接改表单 / 提交出图 */
function runAgentAction(name, args) {
  args = args || {};
  const setVal = (sel, val) => {
    const el = $(sel);
    if (!el || val == null || val === '') return;
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  switch (name) {
    case 'set_prompt':
      setVal('#prompt', args.prompt);
      break;
    case 'set_negative':
      setVal('#negative', args.negative);
      break;
    case 'set_artists':
      setVal('#artists', args.artists);
      break;
    case 'pick_recipe': {
      const r = (S.recipes || []).find((x) => x.id === args.recipe_id || x.name === args.recipe_id);
      if (r) applyRecipe(r);
      break;
    }
    case 'set_params':
      if (args.model) setVal('#model', args.model);
      if (args.size) setVal('#size', args.size);
      if (args.steps) setVal('#steps', args.steps);
      if (args.guidance) setVal('#guidance', args.guidance);
      if (args.seed != null && args.seed !== '') setVal('#seed', args.seed);
      break;
    case 'generate':
      generate();
      break;
    default:
      break;
  }
  updateComputed();
  saveDraft();
}

/** 手动改过风格词就不再算套用中 */
function syncRecipeState() {  if (!S.activeRecipe) return;
  const r = S.recipes.find((x) => x.id === S.activeRecipe);
  if (!r) return;
  // 配方有 V4.5/V5 双版本，两个版本都算"套用中"，手动改成其它词才算脱离
  const cur = $('#style').value;
  const isV5 = /nai-diffusion-5/.test(($('#model') || {}).value || '');
  const expected = (isV5 && r.promptV5) ? r.promptV5 : r.prompt;
  if (cur !== expected && cur !== r.prompt && cur !== (r.promptV5 || '')) {
    S.activeRecipe = null;
    $('#recipeSummary').textContent = '未套用';
    renderRecipeList();
  }
}

/* ------------------------------------------------------------------ */
/* 计算：最终提示词 / 耗时预估                                          */
/* ------------------------------------------------------------------ */

function currentSize() {
  return S.presets.sizes.find((s) => s.id === $('#size').value) || S.presets.sizes[0];
}

function buildFinalPrompt() {
  return [$('#artists').value.trim(), $('#style').value.trim(), $('#prompt').value.trim()]
    .filter(Boolean)
    .join(', ');
}

/** 近似 NovelAI T5 分词：词数 + 权重语法开销（与 shim-workflow 同口径） */
function estimatePromptTokens(prompt) {
  const s = String(prompt || '').trim();
  if (!s) return 0;
  let tokens = 0;
  tokens += (s.match(/-?\d+(?:\.\d+)?(?=\s*::)/g) || []).reduce((n, w) => n + (w.includes('.') ? 2 : 1), 0);
  tokens += (s.match(/::/g) || []).length;
  const body = s.replace(/-?\d+(?:\.\d+)?\s*::/g, ' ').replace(/::/g, ' ');
  for (const raw of body.split(',')) {
    const t = raw.trim();
    if (!t) continue;
    for (const w of t.split(/[\s_]+/).filter(Boolean)) {
      if (/^[a-zA-Z][a-zA-Z0-9]*$/.test(w)) tokens += w.length > 9 ? 2 : 1;
      else tokens += 1; // 中文按字
    }
  }
  return Math.round(tokens);
}

function updateComputed() {
  const final = buildFinalPrompt();
  $('#finalPrompt').textContent = final || '（还没写提示词）';
  $('#finalLen').textContent = `${final.length} 字符`;

  const prompt = $('#prompt').value;
  // token 估算（近似 NovelAI T5）：下划线/空格分词，权重数字与 :: 各占少量 token
  // V4.5 上限约 512 token，V5 更高；超了后面的词会被截断。
  const tagList = prompt.split(',').map((s) => s.trim()).filter(Boolean);
  const estTokens = estimatePromptTokens(prompt);
  const pc = $('#promptCount');
  const LIMIT = (S.config && /v5/i.test(String($('#model') && $('#model').value || ''))) ? 700 : 512;
  pc.textContent = `${tagList.length} tag · ${prompt.length} 字符 · 约 ${estTokens}/${LIMIT} token`;
  pc.classList.toggle('warn', estTokens > LIMIT * 0.8 && estTokens <= LIMIT);
  pc.classList.toggle('over', estTokens > LIMIT);
  pc.title =
    estTokens > LIMIT
      ? `估算 ${estTokens} token，已超出上限（约 ${LIMIT}），后面的词可能被截断`
      : `按 T5 分词近似估算，实际以 NovelAI 结果为准`;

  const artists = $('#artists').value.trim();
  $('#artistSummary').textContent = artists ? `${artists.split(',').length} 个画师` : '未设置';
  $('#styleSummary').textContent = $('#style').value.trim() ? '已设置' : '未设置';
  $('#negSummary').textContent = $('#negative').value.trim() ? '已设置' : '未设置';

  $('#stepsVal').textContent = $('#steps').value;
  $('#cfgVal').textContent = Number($('#guidance').value).toFixed(1);
  $('#advSummary').textContent = `${$('#sampler').value} · 质量词${$('#qualityToggle').checked ? '开' : '关'}`;

  const size = currentSize();
  const steps = Number($('#steps').value);
  const count = Number($('#count').value);
  const interval = S.config.intervalSeconds || 50;
  const px = size.w * size.h;
  const free = px <= 1048576 && steps <= 28;

  const parts = [`约 <b>${fmtDur(count * interval)}</b> 出 ${count} 张`, `间隔 ${interval}s`];
  let text = parts.join(' · ');
  if (!free) {
    text += ` · <span class="warn">超出免费额度（>1MP 或 >28 步），会扣点数</span>`;
  }
  $('#costHint').innerHTML = text;

  // 摘要行（只在折叠时看得到）
  if (S.activePreset) {
    const p = S.presets.styles.find((x) => x.id === S.activePreset);
    if (p && $('#artists').value !== p.artists) {
      S.activePreset = null;
      $$('.preset').forEach((el) => el.classList.remove('active'));
    }
  }

  syncRecipeState();
}

/* ------------------------------------------------------------------ */
/* 出图后端 → 工作台参数联动                                            */
/* 每个后端字段不同：NovelAI 有 V4 参考图/质量词，SD 有 checkpoint/采样器， */
/* ComfyUI 多一个调度器，OpenAI 图像接口只有模型+尺寸。                  */
/* ------------------------------------------------------------------ */

const BACKEND_UI = {
  novelai: {
    label: 'NovelAI 官方',
    hint: 'NovelAI 官网同款参数：V4.5 / V5 模型、采样器、噪声调度、参考图 / 图生图 / 角色都可用。',
    modelMode: 'select',
    samplers: [
      ['k_euler_ancestral', 'Euler Ancestral'], ['k_euler', 'Euler'],
      ['k_dpmpp_2m', 'DPM++ 2M'], ['k_dpmpp_2s_ancestral', 'DPM++ 2S Ancestral'],
      ['k_dpmpp_sde', 'DPM++ SDE'], ['ddim_v3', 'DDIM v3']
    ],
    samplerDefault: 'k_euler_ancestral',
    steps: 28, stepsMax: 50, cfg: 5.5, cfgMax: 10,
    show: { model: 1, seed: 1, stepsCfg: 1, sampler: 1, noise: 1, quality: 1, uc: 1, scheduler: 0, advanced: 1 }
  },
  'sd-webui': {
    label: 'SD WebUI（A1111 / Forge）',
    hint: 'SD WebUI 参数：模型填 checkpoint 名（也可留空用后端配置），采样器用 SD 的名称；负面词走下方「负面提示词」。参考图 / 图生图 / 角色等 NovelAI 专属模块不适用，已隐藏。',
    modelMode: 'text',
    samplers: [
      ['DPM++ 2M', 'DPM++ 2M'], ['DPM++ 2M Karras', 'DPM++ 2M Karras'],
      ['DPM++ SDE', 'DPM++ SDE'], ['DPM++ SDE Karras', 'DPM++ SDE Karras'],
      ['Euler a', 'Euler a'], ['Euler', 'Euler'], ['DDIM', 'DDIM'], ['UniPC', 'UniPC']
    ],
    samplerDefault: 'DPM++ 2M',
    steps: 28, stepsMax: 50, cfg: 7, cfgMax: 30,
    show: { model: 0, seed: 1, stepsCfg: 1, sampler: 1, noise: 0, quality: 0, uc: 0, scheduler: 0, advanced: 0 }
  },
  comfyui: {
    label: 'ComfyUI',
    hint: 'ComfyUI 参数：模型填 checkpoint（留空自动取第一个），采样器 / 调度器按你本机可用项填；步数 / CFG 同 SD。NovelAI 专属模块不适用，已隐藏。',
    modelMode: 'text',
    samplers: [
      ['euler', 'euler'], ['euler_ancestral', 'euler_ancestral'],
      ['dpmpp_2m', 'dpmpp_2m'], ['dpmpp_2m_sde', 'dpmpp_2m_sde'],
      ['dpmpp_sde', 'dpmpp_sde'], ['ddim', 'ddim'], ['uni_pc', 'uni_pc']
    ],
    samplerDefault: 'euler',
    steps: 20, stepsMax: 50, cfg: 7, cfgMax: 30,
    show: { model: 0, seed: 1, stepsCfg: 1, sampler: 1, noise: 0, quality: 0, uc: 0, scheduler: 1, advanced: 0 }
  },
  'openai-image': {
    label: 'OpenAI 兼容图像接口',
    hint: 'DALL·E / Grok 图像接口只有模型、尺寸、张数；没有种子 / 步数 / CFG / 采样器，也用不了参考图。模型名按接口文档填（如 dall-e-3）。',
    modelMode: 'text',
    samplers: [],
    samplerDefault: '',
    steps: 1, stepsMax: 4, cfg: 1, cfgMax: 2,
    show: { model: 0, seed: 0, stepsCfg: 0, sampler: 0, noise: 0, quality: 0, uc: 0, scheduler: 0, advanced: 0 }
  }
};

function currentBackendId() {
  return (S.config && S.config.backend) || 'novelai';
}

/** 按当前后端切换工作台参数面板。restore=false 时保留用户已填的值。 */
function applyBackendUI(backendId, restore) {
  const id = BACKEND_UI[backendId] ? backendId : 'novelai';
  const p = BACKEND_UI[id];
  const show = (el, on) => { if (el) el.hidden = !on; };

  show($('#fModel'), !!p.show.model);
  show($('#fModelText'), p.modelMode === 'text');
  show($('#fSeed'), !!p.show.seed);
  show($('#fStepsCfg'), !!p.show.stepsCfg);
  show($('#fSampler'), !!p.show.sampler);
  show($('#fScheduler'), !!p.show.scheduler);
  show($('#fNoise'), !!p.show.noise);
  show($('#fQuality'), !!p.show.quality);
  show($('#fUc'), !!p.show.uc);
  show($('#advInputBlock'), !!p.show.advanced);
  show($('#advFold'), !!(p.show.sampler || p.show.scheduler || p.show.noise || p.show.quality || p.show.uc));

  const badge = $('#backendParamBadge');
  if (badge) badge.textContent = p.label;
  const hint = $('#backendParamHint');
  if (hint) hint.textContent = p.hint;

  const sel = $('#sampler');
  if (sel) {
    sel.innerHTML = p.samplers.map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join('');
    const want = (restore && restore.sampler) || p.samplerDefault;
    sel.value = p.samplers.some(([v]) => v === want) ? want : (p.samplers[0] || [''])[0];
  }

  const steps = $('#steps');
  if (steps) {
    steps.max = String(p.stepsMax);
    if (!restore || restore.steps == null) steps.value = String(p.steps);
  }
  const cfg = $('#guidance');
  if (cfg) {
    cfg.max = String(p.cfgMax);
    if (!restore || restore.guidance == null) cfg.value = String(p.cfg);
  }

  updateComputed();
}

/* ------------------------------------------------------------------ */
/* 草稿存取（只存表单，不存 key）                                       */
/* ------------------------------------------------------------------ */

function readDraft() {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveDraft() {
  const draft = {
    prompt: $('#prompt').value,
    artists: $('#artists').value,
    style: $('#style').value,
    negative: $('#negative').value,
    backend: currentBackendId(),
    model: $('#model').value,
    modelText: $('#modelText').value,
    size: $('#size').value,
    count: $('#count').value,
    seed: $('#seed').value,
    steps: $('#steps').value,
    guidance: $('#guidance').value,
    sampler: $('#sampler').value,
    scheduler: $('#scheduler').value,
    noiseSchedule: $('#noiseSchedule').value,
    qualityToggle: $('#qualityToggle').checked,
    ucPresetHeavy: $('#ucPresetHeavy').checked,
    activePreset: S.activePreset
  };
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    /* ignore */
  }
}

function restoreDraft() {
  const d = readDraft();
  if (!d) return;
  const set = (id, v) => {
    if (v != null && v !== '') $(id).value = v;
  };
  set('#prompt', d.prompt);
  set('#artists', d.artists);
  set('#style', d.style);
  set('#negative', d.negative);
  set('#model', d.model);
  set('#modelText', d.modelText);
  set('#size', d.size);
  set('#count', d.count);
  set('#seed', d.seed);
  set('#steps', d.steps);
  set('#guidance', d.guidance);
  set('#sampler', d.sampler);
  set('#scheduler', d.scheduler);
  set('#noiseSchedule', d.noiseSchedule);
  if (typeof d.qualityToggle === 'boolean') $('#qualityToggle').checked = d.qualityToggle;
  if (typeof d.ucPresetHeavy === 'boolean') $('#ucPresetHeavy').checked = d.ucPresetHeavy;
  if (d.activePreset) {
    S.activePreset = d.activePreset;
    $$('.preset').forEach((el) => el.classList.toggle('active', el.dataset.id === d.activePreset));
  }
}

/* ------------------------------------------------------------------ */
/* 生成                                                                */
/* ------------------------------------------------------------------ */

/** 当前后端是否已具备出图条件：NovelAI 要 Key，其它后端要 baseUrl（有默认值的除外）。 */
function currentBackendReady() {
  const id = (S.config && S.config.backend) || 'novelai';
  if (id === 'novelai') return !!S.config.hasKey;
  if (!backendsState) return true; // 后端清单还没加载，交给服务端校验
  const b = (backendsState.backends || []).find((x) => x.id === id);
  if (!b) return true;
  const cfg = b.config || {};
  if (id === 'openai-image') return !!cfg.hasKey && !!String(cfg.baseUrl || '').trim();
  return !!String(cfg.baseUrl || '').trim();
}

async function generate() {
  const prompt = $('#prompt').value.trim();
  if (!prompt) {
    toast('主体提示词还没写', true);
    $('#prompt').focus();
    return;
  }
  if (!currentBackendReady()) {
    openSettings();
    toast('当前后端的地址 / Key 还没配好', true);
    return;
  }

  const seedRaw = $('#seed').value.trim();
  const body = {
    prompt,
    artists: $('#artists').value.trim(),
    style: $('#style').value.trim(),
    negative: $('#negative').value.trim(),
    backend: currentBackendId(),
    model: $('#model').value,
    modelText: $('#modelText').value.trim(),
    size: $('#size').value,
    count: Number($('#count').value),
    steps: Number($('#steps').value),
    guidance: Number($('#guidance').value),
    sampler: $('#sampler').value,
    scheduler: $('#scheduler').value,
    noiseSchedule: $('#noiseSchedule').value,
    ucPreset: $('#ucPresetHeavy').checked ? 0 : 1,
    qualityToggle: $('#qualityToggle').checked,
    seed: seedRaw === '' ? -1 : Number(seedRaw),
    ...collectAdvanced()
  };

  const btn = $('#btnGenerate');
  btn.disabled = true;
  try {
    const r = await api('/api/jobs', { method: 'POST', body: JSON.stringify(body) });
    toast(`已入队：${body.count} 张，约 ${fmtDur(body.count * (S.config.intervalSeconds || 50))}`);
    // 记住这次用的画风预设，出图后把第一张登记成它的封面
    const jid = r.jobId || (r.job && r.job.id);
    if (S.activePreset && jid) S.pendingPresetCover = { id: S.activePreset, jobId: jid };
    saveDraft();
    if (r.prompt) console.debug('[final prompt]', r.prompt);
    pollSoon(200);
  } catch (e) {
    toast(e.message, true);
  } finally {
    setTimeout(() => (btn.disabled = false), 600);
  }
}

/* ------------------------------------------------------------------ */
/* AI 编排：一句话 → 画师串 + 关键词 → 出图                             */
/* ------------------------------------------------------------------ */

async function autoGenerate() {
  const idea = $('#idea').value.trim();
  if (!idea) {
    toast('先写一句画面描述', true);
    $('#idea').focus();
    return;
  }
  if (!currentBackendReady()) {
    openSettings();
    toast('当前后端的地址 / Key 还没配好', true);
    return;
  }

  const btn = $('#btnAuto');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '编排中…';

  try {
    const r = await api('/api/auto', {
      method: 'POST',
      body: JSON.stringify({
        idea,
        styleHint: $('#styleHint').value,
        count: Number($('#count').value),
        size: $('#size').value,
        steps: Number($('#steps').value),
        guidance: Number($('#guidance').value)
      })
    });
    showPlan(r);
    toast(r.source === 'llm' ? 'AI 已编排，任务已入队' : '已用规则编排入队（模型未启用）');
    pollSoon(200);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function showPlan(r) {
  const box = $('#aiPlan');
  box.hidden = false;
  box.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'plan-head';
  const who = document.createElement('span');
  who.textContent = r.source === 'llm' ? 'Qwen 编排' : '规则兜底';
  const tag = document.createElement('span');
  tag.className = 'plan-tag' + (r.source === 'llm' ? '' : ' fb');
  tag.textContent = r.source === 'llm' ? 'LLM' : 'fallback';
  head.append(who, tag);

  const meta = document.createElement('span');
  meta.textContent = [r.plan.style, r.plan.mood, r.plan.composition].filter(Boolean).join(' · ');
  if (meta.textContent) head.appendChild(meta);

  if (r.droppedArtists && r.droppedArtists.length) {
    const d = document.createElement('span');
    d.textContent = `· 丢弃 ${r.droppedArtists.length} 个库外画师`;
    head.appendChild(d);
  }
  box.appendChild(head);

  const artists = document.createElement('div');
  artists.className = 'plan-artists';
  for (const t of r.plan.artists) {
    const s = document.createElement('span');
    s.textContent = `artist:${t}`;
    artists.appendChild(s);
  }
  box.appendChild(artists);

  const text = document.createElement('div');
  text.className = 'plan-text';
  text.textContent = r.prompt;
  box.appendChild(text);

  if (r.plan.note) {
    const note = document.createElement('div');
    note.className = 'micro';
    note.textContent = r.plan.note;
    box.appendChild(note);
  }

  if (r.warnings && r.warnings.length) {
    const w = document.createElement('div');
    w.className = 'micro';
    w.style.color = 'var(--gold)';
    w.textContent = '⚠ ' + r.warnings.join('；');
    box.appendChild(w);
  }

  if (r.error) {
    const err = document.createElement('div');
    err.className = 'micro';
    err.style.color = 'var(--gold)';
    err.textContent = `模型不可用：${r.error}`;
    box.appendChild(err);
  }

  const foot = document.createElement('div');
  foot.className = 'plan-foot';
  const fill = document.createElement('button');
  fill.className = 'btn tiny';
  fill.type = 'button';
  fill.textContent = '填入编辑器';
  fill.onclick = () => fillFromPlan(r);
  foot.appendChild(fill);
  box.appendChild(foot);
}

function fillFromPlan(r) {
  const plan = r.plan || r;
  S.activeRecipe = null;
  $('#recipeSummary').textContent = '未套用';
  $('#artists').value = plan.artists.map((t) => `artist:${t}`).join(', ');
  // 风格词 = 技法 + 光线，跟服务端拼装顺序保持一致
  $('#style').value = [plan.technique, plan.lighting].filter(Boolean).join(', ');
  $('#prompt').value = plan.subject || '';
  $('#negative').value = r.negative || plan.negative || '';
  S.activePreset = null;
  $$('.preset').forEach((el) => el.classList.remove('active'));
  updateComputed();
  saveDraft();
  toast('已填入编辑器，可以再手动调');
}

/* ------------------------------------------------------------------ */
/* 画师库 ↔ 出图台 联动                                                */
/* ------------------------------------------------------------------ */

const PENDING_KEY = 'nai-studio-pending-artists';

function syncPendingArtists() {
  let list;
  try {
    list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list) || !list.length) return;

  const cur = $('#artists').value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let added = 0;
  for (const tag of list) {
    const t = String(tag).startsWith('artist:') ? tag : `artist:${tag}`;
    if (!cur.includes(t)) {
      cur.push(t);
      added++;
    }
  }
  localStorage.removeItem(PENDING_KEY);
  if (!added) return;

  $('#artists').value = cur.join(', ');
  updateComputed();
  saveDraft();
  toast(`从画师库带来 ${added} 个画师`);
}

/* ------------------------------------------------------------------ */
/* 轮询 + 墙渲染                                                        */
/* ------------------------------------------------------------------ */

const STEADY_POLL_MS = 1200;

async function poll() {
  clearTimeout(S.pollTimer);
  try {
    const data = await api('/api/state');
    S.jobs = data.jobs;
    renderQueue(data.queue);
    rebuildWall();
    tryPresetCover();
  } catch (e) {
    /* 后端可能刚重启，静默重试 */
  }
  S.pollTimer = setTimeout(poll, STEADY_POLL_MS);
}

/** 出图完成后，把第一张图登记为当前画风预设的封面 */
async function tryPresetCover() {
  const pending = S.pendingPresetCover;
  if (!pending) return;
  const job = (S.jobs || []).find((j) => j.id === pending.jobId);
  if (!job || !(job.items || []).length) return;
  S.pendingPresetCover = null;
  try {
    await api('/api/preset-cover', {
      method: 'POST',
      body: JSON.stringify({ presetId: pending.id, file: job.items[0].file })
    });
    const el = document.querySelector(`.preset[data-id="${pending.id}"]`);
    if (el) {
      el.classList.add('has-cover');
      el.style.setProperty('--preset-cover', `url("/images/cover-preset-${pending.id}.png")`);
    }
  } catch (e) {
    /* 失败不打扰用户，下次出图再试 */
  }
}

/** 打断当前等待，立刻刷一次，然后回到稳定轮询 */
function pollSoon(delay = 250) {  clearTimeout(S.pollTimer);
  S.pollTimer = setTimeout(poll, delay);
}

function renderQueue(q) {
  $('#statTotal').textContent = q.total;
  $('#statRate').textContent = q.avgIntervalSec ? `${q.avgIntervalSec}s` : '—';

  const pill = $('#queuePill');
  if (q.running) {
    pill.hidden = false;
    const { current, count } = q.running;
    $('#queueText').textContent = `生成中 ${current || 1}/${count}`;
    $('#queueBar').style.width = `${((current || 1) / count) * 100}%`;
    $('#statQueue').textContent = q.queued ? `跑 1 + 排 ${q.queued}` : '运行中';
    $('#statQueue').className = 'stat-value warn';
  } else if (q.queued) {
    pill.hidden = false;
    $('#queueText').textContent = `排队 ${q.queued}`;
    $('#queueBar').style.width = '4%';
    $('#statQueue').textContent = `排 ${q.queued}`;
    $('#statQueue').className = 'stat-value warn';
  } else {
    pill.hidden = true;
    $('#statQueue').textContent = '空闲';
    $('#statQueue').className = 'stat-value';
  }
}

function rebuildWall() {
  // 摊平成图片列表（新的在前）
  const list = [];
  for (const job of S.jobs) {
    for (const item of job.items || []) {
      list.push({
        file: item.file,
        name: item.name,
        seed: item.seed,
        job
      });
    }
  }
  // 作品墙按文件名去重：同一批图被重复登记时只显示一次
  var wallSeen = Object.create(null);
  list = list.filter(function (it) {
    var key = it.file || it.name;
    if (!key) return true;
    if (wallSeen[key]) return false;
    wallSeen[key] = 1;
    return true;
  });
  list.reverse();
  S.wall = list;

  $('#wallCount').textContent = `${list.length} 张`;
  $('#emptyState').hidden = list.length > 0;

  const wall = $('#wall');
  const running = S.jobs.find((j) => j.status === 'running');

  // 骨架卡
  let skel = $('#skelCard');
  if (running) {
    if (!skel) {
      skel = document.createElement('div');
      skel.id = 'skelCard';
      skel.className = 'card skeleton';
    }
    const total = running.count;
    const done = (running.items || []).length;
    skel.style.aspectRatio = `${running.params.width} / ${running.params.height}`;
    // 只在文字真的变化时才重写，否则每 1.2 秒重建会让 shimmer 动画不断从头播放
    const label = `生成中 ${done + 1}/${total}`;
    if (skel.dataset.label !== label) {
      skel.innerHTML = `<span>${label}</span>`;
      skel.dataset.label = label;
    }
  } else if (skel) {
    skel.remove();
    skel = null;
  }

  // 骨架卡固定在首位，后面所有卡片以它为起点对齐（否则每轮都会被整体重排 → 图片闪）
  if (skel && wall.firstChild !== skel) wall.insertBefore(skel, wall.firstChild);

  // 增量对齐 DOM
  let prev = skel;
  for (const it of list) {
    let el = S.rendered.get(it.file);
    if (!el) {
      el = makeCard(it);
      S.rendered.set(it.file, el);
    }
    const target = prev ? prev.nextSibling : wall.firstChild;
    if (el !== target) wall.insertBefore(el, target);
    prev = el;
  }

  // 清理已删除的
  for (const [file, el] of [...S.rendered]) {
    if (!S.jobs.some((j) => (j.items || []).some((i) => i.file === file))) {
      el.remove();
      S.rendered.delete(file);
    }
  }

  renderErrors();
}

function makeCard(it) {
  const { job } = it;
  const card = document.createElement('div');
  card.className = 'card';
  card.style.aspectRatio = `${job.params.width} / ${job.params.height}`;
  card.dataset.file = it.file;

  const img = document.createElement('img');
  img.src = it.file;
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';

  const overlay = document.createElement('div');
  overlay.className = 'card-overlay';
  overlay.innerHTML = `<span class="card-seed">#${it.seed}</span><span class="card-open">查看 ›</span>`;

  card.append(img, overlay);
  card.addEventListener('click', () => openLightbox(it.file));
  return card;
}

const CLOSED_ERR_KEY = 'nai-studio-closed-errors-v1';
let closedErrors;
try {
  closedErrors = new Set(JSON.parse(localStorage.getItem(CLOSED_ERR_KEY) || '[]'));
} catch (e) {
  closedErrors = new Set();
}
function persistClosedErrors() {
  try {
    localStorage.setItem(CLOSED_ERR_KEY, JSON.stringify([...closedErrors].slice(-200)));
  } catch (e) {
    /* 存不下就算了 */
  }
}
function renderErrors() {
  // 失败详情统一进「统计」页，作品墙只留一条入口提示，不再堆错误条
  const stack = $('#errorStack');
  if (stack) stack.remove();
  const failed = S.jobs.filter((j) => j.status === 'error' && j.source !== 'cover');
  let bar = document.getElementById('errBar');
  if (!failed.length) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'errBar';
    bar.className = 'err-bar';
    bar.onclick = () => {
      const b = document.querySelector('.dock-open[data-dock="stats"]');
      if (b) b.click();
      else window.open('/stats', '_blank', 'noopener');
    };
    $('#wall').parentNode.insertBefore(bar, $('#wall'));
  }
  const text = `最近有 ${failed.length} 条生成失败 · 点这里看详情`;
  if (bar.textContent !== text) bar.textContent = text;
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------------ */
/* 看图                                                                */
/* ------------------------------------------------------------------ */

function openLightbox(file) {
  const idx = S.wall.findIndex((x) => x.file === file);
  if (idx < 0) return;
  S.lbIndex = idx;
  paintLightbox();
  $('#lightbox').hidden = false;
}

function paintLightbox() {
  const it = S.wall[S.lbIndex];
  if (!it) return closeLightbox();
  const { job } = it;
  const p = job.params;

  $('#lbImg').src = it.file;
  $('#lbSeed').textContent = `seed ${it.seed}`;
  $('#lbParams').textContent =
    `${p.model.replace('nai-diffusion-', '')} · ${p.width}×${p.height} · ${p.steps} steps · CFG ${p.guidance} · ${p.sampler}`;
  $('#lbPrompt').textContent = p.prompt || '—';
  $('#lbNeg').textContent = p.negative || '（空）';

  const artistWrap = $('#lbArtistWrap');
  if (p.artists) {
    artistWrap.hidden = false;
    $('#lbArtists').textContent = p.artists;
  } else {
    artistWrap.hidden = true;
  }
}

function stepLightbox(dir) {
  if (!S.wall.length) return;
  S.lbIndex = (S.lbIndex + dir + S.wall.length) % S.wall.length;
  paintLightbox();
}

function closeLightbox() {
  $('#lightbox').hidden = true;
  S.lbIndex = -1;
  $('#lbImg').src = '';
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

/* 出图后端设置（设置面板内的快捷配置，完整版在 /backends 页） */
let backendsState = null;

function backendCurrent() {
  if (!backendsState) return null;
  const list = backendsState.backends || [];
  const sel = $('#backendSelect');
  const id = (sel && sel.value) || backendsState.backend;
  return list.find((b) => b.id === id)
    || list.find((b) => b.id === backendsState.backend)
    || list[0]
    || null;
}

function renderBackendSelect() {
  const list = (backendsState.backends || []).filter((b) => b.implemented);
  const sel = $('#backendSelect');
  sel.innerHTML = list.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.label)}</option>`).join('');
  sel.value = backendsState.backend;
  if (!sel.value && list.length) sel.value = list[0].id;
}

function renderBackendFields() {
  const box = $('#backendFields');
  const b = backendCurrent();
  if (!b) { box.innerHTML = ''; return; }
  const defs = backendsState.fieldDefs || {};
  const cfg = b.config || {};
  box.innerHTML = (b.fields || []).map((k) => {
    const d = defs[k] || {};
    const isKey = k === 'apiKey';
    const isNum = k === 'steps' || k === 'cfgScale';
    const val = isKey ? '' : (cfg[k] == null ? '' : cfg[k]);
    const ph = isKey
      ? (cfg.hasKey ? '已保存，留空则不修改' : (cfg.keyHint || '留空表示不修改'))
      : (d.placeholder || '');
    const hint = isKey
      ? (cfg.keyHint ? `已保存：${cfg.keyHint}（留空则不修改）` : (d.hint || '留空表示不修改'))
      : (d.hint || '');
    return `<label class="field">
      <span class="field-label">${escapeHtml(d.label || k)}</span>
      <input id="bf_${escapeHtml(k)}" data-bf="${escapeHtml(k)}" type="${isKey ? 'password' : (isNum ? 'number' : 'text')}" value="${escapeHtml(val)}" placeholder="${escapeHtml(ph)}" autocomplete="off" />
      ${hint ? `<p class="micro">${escapeHtml(hint)}</p>` : ''}
    </label>`;
  }).join('');
}

function setBackendStatus(text, kind) {
  const st = $('#backendStatus');
  st.className = 'key-status' + (kind ? ' ' + kind : '');
  st.innerHTML = `<span class="dot"></span>${escapeHtml(text)}`;
}

async function loadBackends() {
  try {
    const d = await api('/api/backends');
    backendsState = d;
    renderBackendSelect();
    renderBackendFields();
    setBackendStatus('', '');
  } catch (e) {
    backendsState = null;
    setBackendStatus('后端配置加载失败', 'bad');
  }
}

function collectBackend() {
  const b = backendCurrent();
  if (!b) return null;
  const patch = {};
  (b.fields || []).forEach((k) => {
    const el = document.getElementById('bf_' + k);
    if (!el) return;
    const v = el.value.trim();
    if (k === 'apiKey' && !v) return; // 留空 = 不修改，别把已存的 Key 清空
    if (k === 'apiKey' && b.id === 'novelai' && v && !/^pst-/.test(v)) {
      throw new Error('NovelAI Key 应该以 pst- 开头（Persistent Token）');
    }
    patch[k] = v;
  });
  const body = { backend: $('#backendSelect').value, backends: {} };
  body.backends[b.id] = patch;
  return body;
}

async function saveBackends() {
  if (!backendsState) return true; // 没加载成功就不阻塞其它设置
  let body;
  try {
    body = collectBackend();
  } catch (e) {
    toast(e.message, true);
    return false;
  }
  if (!body) return true;
  try {
    const d = await api('/api/backends', { method: 'PUT', body: JSON.stringify(body) });
    if (d && Array.isArray(d.backends)) {
      backendsState = d;
      renderBackendSelect();
      renderBackendFields();
    }
    return true;
  } catch (e) {
    toast('出图后端保存失败：' + e.message, true);
    return false;
  }
}

async function testBackend() {
  setBackendStatus('保存并探测中…', '');
  if (!(await saveSettings(true))) {
    setBackendStatus('保存失败，未执行探测', 'bad');
    return;
  }
  try {
    const r = await api('/api/backends/test', {
      method: 'POST',
      body: JSON.stringify({ backend: $('#backendSelect').value })
    });
    setBackendStatus(r.message || (r.reachable ? '连接可用' : '连接不可用'), r.reachable ? 'ok' : 'bad');
  } catch (e) {
    setBackendStatus('探测失败：' + e.message, 'bad');
  }
}

function openSettings() {
  $('#intervalSeconds').value = String(S.config.intervalSeconds || 50);
  $('#proxy').value = S.config.proxy || '';
  const ps = $('#proxyStatus');
  const pst = S.config.proxyState || {};
  ps.className = 'key-status' + (pst.ok ? ' ok' : (pst.checkedAt ? ' bad' : ''));
  ps.innerHTML = `<span class="dot"></span>${pst.ok
    ? `代理可用（${escapeHtml(pst.source || '')}）· ${escapeHtml(pst.url || '')}`
    : (pst.checkedAt ? '未找到可用代理，国内直连会超时' : '')}`;

  // AI 编排：配的是接口，模型只是接口列表里的一个选项
  const llm = S.config.llm || {};
  const presets = (S.presets && S.presets.llmPresets) || [];
  const presetSel = $('#llmPreset');
  presetSel.innerHTML = presets.map((p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join('');
  // 老配置可能没有 preset，按地址反推，别让它显示成「自定义」
  const detected = presets.find((p) => p.baseUrl && p.baseUrl.replace(/\/+$/, '') === String(llm.baseUrl || '').replace(/\/+$/, ''));
  presetSel.value = detected ? detected.id : (llm.preset || 'custom');
  const preset = presets.find((p) => p.id === presetSel.value) || {};

  $('#llmEnabled').checked = !!llm.enabled;
  $('#llmBaseUrl').value = llm.baseUrl || '';
  $('#llmModel').value = llm.model || '';
  if ($('#llmTaggerModel')) $('#llmTaggerModel').value = llm.taggerModel || '';
  $('#llmModelList').innerHTML = '';
  $('#llmApiKey').value = '';
  $('#llmKeyHint').textContent = llm.keyHint || preset.keyHint || '按接口要求填';
  $('#llmApiKey').placeholder = llm.hasKey ? '已保存，留空则不修改' : (preset.keyHint || '按接口要求填');
  $('#llmExtraBody').value = llm.extraBody || '';
  $('#llmStatus').className = 'key-status';
  $('#llmStatus').textContent = '';
  $('#llmDiag').hidden = true;
  $('#llmDiag').innerHTML = '';

  // 令牌
  $('#apiToken').value = S.config.apiToken || '';

  // 出图后端：异步加载，失败只在状态区提示，不影响其它设置
  backendsState = null;
  $('#backendSelect').innerHTML = '';
  $('#backendFields').innerHTML = '';
  setBackendStatus('加载中…', '');
  loadBackends();

  $('#settingsModal').hidden = false;
}

/** 收集 AI 编排相关字段 */
function collectLlm() {
  return {
    enabled: $('#llmEnabled').checked,
    preset: $('#llmPreset').value,
    baseUrl: $('#llmBaseUrl').value.trim(),
    taggerModel: $('#llmTaggerModel') ? $('#llmTaggerModel').value.trim() : '',
    strictCandidates: $('#llmStrict') ? $('#llmStrict').checked : true,
    fastDetails: $('#llmFast') ? $('#llmFast').checked : true,
    model: $('#llmModel').value.trim(),
    apiKey: $('#llmApiKey').value.trim(),
    extraBody: $('#llmExtraBody').value.trim()
  };
}

async function saveSettings(silent) {
  const body = {
    intervalSeconds: Number($('#intervalSeconds').value),
    proxy: $('#proxy').value.trim(),
    llm: collectLlm()
  };

  // NovelAI 的 Key 现在只在「出图后端 → NovelAI 官方」里填，随后端一起保存。
  // 先记住是否新填了 Key，保存成功后用它触发一次账号校验。
  const naiKeyInput = document.getElementById('bf_apiKey');
  const selectedBackend = $('#backendSelect').value;
  const newNaiKey = selectedBackend === 'novelai' && naiKeyInput ? naiKeyInput.value.trim() : '';

  // 先保存出图后端，失败就别往下走（弹窗保持打开）
  if (!(await saveBackends())) return false;

  try {
    const r = await api('/api/config', { method: 'POST', body: JSON.stringify(body) });
    S.config = r.config;
    // 后端可能在本次保存里被切换，工作台参数面板跟着切过去
    applyBackendUI(S.config.backend);
    updateAiPill();
    if (!silent) {
      $('#settingsModal').hidden = true;
      toast('设置已保存');
    }

    if (newNaiKey) {
      try {
        const acc = await api('/api/account');
        S.config.tier = acc.tier;
        $('#statTier').hidden = false;
        $('#tierValue').textContent = `Tier ${acc.tier}`;
        toast(`Key 有效 · Tier ${acc.tier}${acc.anlas != null ? ` · 点数 ${acc.anlas}` : ''}`);
      } catch (e) {
        toast('Key 校验失败：' + e.message, true);
      }
    }
    updateComputed();
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

/** 切换接口预设：只填地址，模型名交给接口列表 */
function applyLlmPreset() {
  const presets = (S.presets && S.presets.llmPresets) || [];
  const p = presets.find((x) => x.id === $('#llmPreset').value);
  if (!p) return;
  if (p.baseUrl) $('#llmBaseUrl').value = p.baseUrl;
  $('#llmKeyHint').textContent = p.keyHint || '按接口要求填';
  $('#llmApiKey').placeholder = p.keyHint || '按接口要求填';
  // 换接口必须换模型来源，旧 slug 在新接口上通常是 404
  $('#llmModel').value = '';
  $('#llmModelList').innerHTML = '';
  $('#llmDiag').hidden = true;
  const st = $('#llmStatus');
  st.className = 'key-status';
  st.textContent = '已切换接口，点「拉取模型」查看可用模型';
}

/** 渲染分步诊断 */
function renderLlmDiag(steps) {
  const box = $('#llmDiag');
  if (!steps || !steps.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = steps.map((s) => {
    const mark = s.ok ? '✓' : (s.warn ? '!' : '×');
    const cls = s.ok ? 'ok' : (s.warn ? 'warn' : 'bad');
    return `<div class="llm-diag-row ${cls}"><b>${mark} ${escapeHtml(s.name)}</b><span>${escapeHtml(s.detail || '')}</span></div>`;
  }).join('');
}

/** 从接口自己的模型列表拉选项；留空时自动选第一个 */
async function fetchLlmModels() {
  const st = $('#llmStatus');
  st.className = 'key-status';
  st.innerHTML = '<span class="dot"></span>拉取中…';
  if (!(await saveSettings(true))) return;

  try {
    const d = await api('/api/llm/models');
    const models = d.models || [];
    $('#llmModelList').innerHTML = models.slice(0, 200)
      .map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');

    if (d.error) {
      st.className = 'key-status bad';
      st.innerHTML = `<span class="dot"></span>${escapeHtml(d.error)}`;
      renderLlmDiag([
        { name: '拉取模型', ok: false, detail: d.error },
        ...(d.attempts || []).map((a) => ({
          name: a.source === 'ollama' ? 'Ollama /api/tags' : 'OpenAI /v1/models',
          ok: false,
          detail: `${a.status ? 'HTTP ' + a.status + ' · ' : ''}${a.detail || ''}`
        }))
      ]);
      return;
    }

    if (!$('#llmModel').value.trim() && models.length) $('#llmModel').value = models[0];
    st.className = 'key-status ok';
    st.innerHTML = `<span class="dot"></span>已从接口拉到 ${models.length} 个模型` +
      ($('#llmModel').value.trim() ? ` · 当前 ${escapeHtml($('#llmModel').value.trim())}` : '');
    $('#llmDiag').hidden = true;
    if (S.config && S.config.llm) S.config.llm.model = $('#llmModel').value.trim();
  } catch (e) {
    st.className = 'key-status bad';
    st.innerHTML = `<span class="dot"></span>${escapeHtml(e.message)}`;
  }
}

/** 测试编排接口连通性，分步展示（先保存再测） */
async function testLlm() {
  const st = $('#llmStatus');
  st.className = 'key-status';
  st.innerHTML = '<span class="dot"></span>连接中…';
  $('#llmDiag').hidden = true;

  if (!(await saveSettings(true))) return;

  try {
    const r = await api('/api/llm/test');
    renderLlmDiag(r.steps);
    if (r.passed) {
      st.className = 'key-status ok';
      st.innerHTML = `<span class="dot"></span>可用 · ${escapeHtml(r.model || '')}`;
    } else {
      const failed = (r.steps || []).filter((s) => !s.ok && !s.warn);
      st.className = 'key-status bad';
      st.innerHTML = `<span class="dot"></span>${escapeHtml(failed.length ? failed[failed.length - 1].detail : '不可用')}`;
    }
  } catch (e) {
    st.className = 'key-status bad';
    st.innerHTML = `<span class="dot"></span>${escapeHtml(e.message)}`;
    renderLlmDiag([{ name: '请求', ok: false, detail: e.message }]);
  }
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bindEvents() {
  $('#btnGenerate').addEventListener('click', generate);
  $('#btnAuto').addEventListener('click', autoGenerate);

  // AI 编排框：Ctrl+Enter 直接出图
  $('#idea').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      autoGenerate();
    }
  });

  ['#prompt', '#artists', '#style', '#negative', '#seed', '#steps', '#guidance',
   '#sampler', '#noiseSchedule', '#qualityToggle', '#ucPresetHeavy', '#count', '#size', '#model']
    .forEach((sel) => {
      const el = $(sel);
      el.addEventListener('input', () => {
        updateComputed();
        saveDraft();
      });
      el.addEventListener('change', () => {
        updateComputed();
        saveDraft();
      });
    });

  $('#btnClearStyle').addEventListener('click', () => {
    $('#artists').value = '';
    $('#style').value = '';
    S.activePreset = null;
    S.activeRecipe = null;
    $('#recipeSummary').textContent = '未套用';
    $$('.preset').forEach((el) => el.classList.remove('active'));
    renderRecipeList();
    updateComputed();
    saveDraft();
    toast('画师串与配方已清空');
  });

  $('#btnCopyFinal').addEventListener('click', async () => {
    const t = buildFinalPrompt();
    if (!t) return toast('还没有内容', true);
    await navigator.clipboard.writeText(t);
    toast('已复制最终提示词');
  });

  $('#btnRefresh').addEventListener('click', () => pollSoon(0));

  // 设置
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnSaveSettings').addEventListener('click', () => saveSettings());
  $('#btnTestLlm').addEventListener('click', testLlm);
  $('#btnFetchModels').addEventListener('click', fetchLlmModels);

  // 接本地模型：不假设端口和模型名，依次探测常见入口
  const LOCAL_CANDIDATES = ['http://localhost:1234/v1', 'http://localhost:1235/v1', 'http://localhost:11434/v1', 'http://127.0.0.1:1234/v1'];

  /** 探测本地接口，返回第一个回得出模型列表的地址 */
  async function probeLocalEndpoint() {
    for (const base of LOCAL_CANDIDATES) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2500);
        const r = await fetch(base.replace(/\/+$/, '') + '/models', { signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) continue;
        const d = await r.json();
        const list = (d.data || d.models || []).map((x) => x && (x.id || x.name)).filter(Boolean);
        if (list.length) return { base, models: list };
      } catch (e) {
        /* 这个端口没有服务，试下一个 */
      }
    }
    return null;
  }

  async function autoLocalLlm() {
    const hint = $('#autoLocalHint');
    if (hint) hint.textContent = '正在探测本地接口（1234 / 1235 / 11434）…';
    const found = await probeLocalEndpoint();
    if (!found) {
      if (hint) hint.textContent = '没探测到本地模型接口。确认 LM Studio / Ollama 已启动并开了 CORS，或手动填地址（LM Studio 一般 http://localhost:1234/v1，Ollama 是 http://localhost:11434/v1）。';
      return;
    }
    $('#llmBaseUrl').value = found.base;
    $('#llmEnabled').checked = true;
    await saveSettings(true);
    await fetchLlmModels();
    const ids = [...$('#llmModelList').options].map((o) => o.value).filter(Boolean);
    const isTagger = (id) => /booru|tagger|danbooru|tag[-_ ]?model|wd14/i.test(id);
    const isEmbed = (id) => /embed|rerank|bge|gte/i.test(id);
    const isChat = (id) => /instruct|chat|gemma|qwen|llama|mistral|deepseek|phi|yi/i.test(id);
    const tagger = ids.find(isTagger) || '';
    const pool = ids.filter((id) => !isTagger(id) && !isEmbed(id));
    const chat = pool.find(isChat) || pool[0] || '';
    if (chat) $('#llmModel').value = chat;
    if ($('#llmTaggerModel')) $('#llmTaggerModel').value = tagger;
    if ($('#llmStrict')) $('#llmStrict').checked = true;
    if ($('#llmFast')) $('#llmFast').checked = true;
    await saveSettings(true);
    if (hint) hint.textContent = '已接上 ' + found.base + ' → 通用 ' + (chat || '—') + (tagger ? ' / 打标 ' + tagger : ' / 没有打标模型，抽词就用通用模型') + '（共 ' + ids.length + ' 个模型）';
    if (typeof toast === 'function') toast('已接上 ' + found.base);
  }
  if ($('#btnAutoLocal')) $('#btnAutoLocal').addEventListener('click', autoLocalLlm);
  $('#backendSelect').addEventListener('change', () => {
    renderBackendFields();
    // 切后端即时切换工作台参数面板（保存与否不影响预览，保存后才写配置）
    applyBackendUI($('#backendSelect').value);
  });
  $('#btnBackendTest').addEventListener('click', testBackend);
  $('#btnBackendsPage').addEventListener('click', () => goPage('/backends'));
  $('#llmPreset').addEventListener('change', applyLlmPreset);
  $('#btnCopyToken').addEventListener('click', async () => {
    const t = $('#apiToken').value;
    if (!t) return toast('还没有令牌', true);
    await navigator.clipboard.writeText(t);
    toast('令牌已复制');
  });

  $('#btnQuit').addEventListener('click', async () => {
    if (!confirm('确定退出吗？退出后需要重新双击 exe 才能再用。')) return;
    try {
      await api('/api/quit', { method: 'POST' });
    } catch {
      /* 服务已经断了，属于正常 */
    }
    document.body.innerHTML =
      '<div style="display:flex;height:100vh;align-items:center;justify-content:center;' +
      'flex-direction:column;gap:12px;font-family:system-ui;background:#09090c;color:#e8e6e3">' +
      '<div style="font-size:15px">服务已停止</div>' +
      '<div style="font-size:12px;color:#8a8884">现在可以关掉这个窗口了</div></div>';
  });
  // 后端字段是动态渲染的，用委托监听 Enter 保存
  $('#backendFields').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.matches('input')) saveSettings();
  });

  // 从画师库带过来的画师：切回窗口时合并一次
  window.addEventListener('focus', syncPendingArtists);
  window.addEventListener('storage', (e) => {
    if (e.key === PENDING_KEY) syncPendingArtists();
  });

  // 看图
  $('#lbPrev').addEventListener('click', () => stepLightbox(-1));
  $('#lbNext').addEventListener('click', () => stepLightbox(1));
  $('#lightbox').addEventListener('click', (e) => {
    if (e.target.id === 'lightbox') closeLightbox();
  });

  $('#lbDownload').addEventListener('click', () => {
    const it = S.wall[S.lbIndex];
    if (!it) return;
    const a = document.createElement('a');
    a.href = it.file;
    a.download = it.name || 'nai.png';
    a.click();
  });

  $('#lbCopy').addEventListener('click', async () => {
    const it = S.wall[S.lbIndex];
    if (!it) return;
    await navigator.clipboard.writeText(it.job.params.prompt || '');
    toast('已复制提示词');
  });

  $('#lbRerun').addEventListener('click', () => {
    const it = S.wall[S.lbIndex];
    if (!it) return;
    const p = it.job.params;
    $('#prompt').value = p.prompt || '';
    $('#artists').value = p.artists || '';
    $('#style').value = p.style || '';
    $('#negative').value = p.negative || '';
    $('#model').value = p.model;
    const sizeId = `${p.width}x${p.height}`;
    if ([...$('#size').options].some((o) => o.value === sizeId)) $('#size').value = sizeId;
    $('#steps').value = p.steps;
    $('#guidance').value = p.guidance;
    $('#sampler').value = p.sampler;
    $('#count').value = '1';
    $('#seed').value = '';
    closeLightbox();
    updateComputed();
    saveDraft();
    generate();
  });

  $('#lbDelete').addEventListener('click', async () => {
    const it = S.wall[S.lbIndex];
    if (!it) return;
    if (!confirm('删除这张图？文件会从本地目录移除，不可恢复。')) return;
    try {
      await api(`/api/images/${encodeURIComponent(it.name)}`, { method: 'DELETE' });
      S.rendered.get(it.file)?.remove();
      S.rendered.delete(it.file);
      stepLightbox(0);
      if (!S.wall.length) closeLightbox();
      pollSoon(0);
      toast('已删除');
    } catch (e) {
      toast(e.message, true);
    }
  });

  // 关闭按钮
  $$('[data-close]').forEach((b) =>
    b.addEventListener('click', () => {
      b.closest('.modal') && (b.closest('.modal').hidden = true);
      b.closest('.lightbox') && closeLightbox();
    })
  );

  // 快捷键
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#lightbox').hidden) return closeLightbox();
      if (!$('#settingsModal').hidden) return ($('#settingsModal').hidden = true);
    }
    if (!$('#lightbox').hidden) {
      if (e.key === 'ArrowLeft') return stepLightbox(-1);
      if (e.key === 'ArrowRight') return stepLightbox(1);
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
  });
}

/* ------------------------------------------------------------------ */
/* 高级输入：参考图 / 图生图 / 角色 / Chunks / 灵感画廊                  */
/* ------------------------------------------------------------------ */
const CHUNKS_KEY = 'nai-studio-chunks-v1';
const ADV = {
  refs: [],
  i2iImage: '',
  characters: [],
  negCharacters: [],
  refMode: 'vibe',
  inspireOffset: 0
};

function collectAdvanced() {
  const on = !!$('#img2imgOn')?.checked;
  return {
    referenceMode: ADV.refMode,
    references: ADV.refs.map((r) => ({
      image: r.data,
      strength: Number(r.strength),
      infoExtracted: Number(r.info),
      caption: r.caption || 'character&style',
      secondaryStrength: Number(r.secondary ?? 0)
    })),
    normalizeReferences: !!$('#normalizeRefs')?.checked,
    img2img: on,
    img2imgImage: on ? ADV.i2iImage : '',
    img2imgStrength: Number($('#i2iStrength').value),
    img2imgNoise: Number($('#i2iNoise').value),
    img2imgColorCorrect: !!$('#i2iColorCorrect')?.checked,
    img2imgAddOriginal: !!$('#i2iAddOriginal')?.checked,
    characters: ADV.characters,
    charactersNegative: ADV.negCharacters,
    transparent: !!$('#transparentBg')?.checked,
    skipCfgEarlySkip: !!$('#skipCfgEarlySkip')?.checked
  };
}

function readB64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('图片读取失败'));
    fr.readAsDataURL(file);
  });
}

function renderRefs() {
  const box = $('#refList');
  if (!box) return;
  box.innerHTML = '';
  ADV.refs.forEach((r, i) => {
    const el = document.createElement('div');
    el.className = 'ref-item';
    el.innerHTML = `
      <img src="${r.data}" alt="参考 ${i + 1}" />
      <div class="ref-ctl">
        <div class="ref-title">参考 ${i + 1}</div>
        <label>强度 <input type="number" step="0.05" min="-1" max="5" value="${r.strength}" data-k="strength" data-i="${i}" /></label>
        <label>信息 <input type="number" step="0.05" min="0" max="1" value="${r.info}" data-k="info" data-i="${i}" /></label>
        <label>类型 <select data-k="caption" data-i="${i}">
          <option value="character&style"${r.caption === 'character&style' ? ' selected' : ''}>角色+风格</option>
          <option value="character"${r.caption === 'character' ? ' selected' : ''}>角色</option>
          <option value="style"${r.caption === 'style' ? ' selected' : ''}>风格</option>
          <option value="outfit"${r.caption === 'outfit' ? ' selected' : ''}>服装</option>
        </select></label>
      </div>
      <button class="icon-btn" type="button" data-del="${i}" title="移除">✕</button>
    `;
    box.appendChild(el);
  });
  const hint = $('#refHint');
  if (hint) {
    hint.textContent = ADV.refMode === 'precise'
      ? '精确参考：每张图额外 5 Anlas；强度可用 0–1，关闭“自动归一化”。'
      : '氛围转移：V4/V5 会先编码，可能额外扣 2 Anlas；强度可用 0–1。';
  }
}

function charRow(c, i, neg) {
  const el = document.createElement('div');
  el.className = 'char-row';
  el.innerHTML = `
    <label class="check"><input type="checkbox" class="c-on"${c.enabled !== false ? ' checked' : ''} /></label>
    <input type="text" class="c-prompt" placeholder="${neg ? '负面角色提示词' : '角色提示词，如 1girl, red hair'}" value="${escapeHtml(c.prompt || '')}" />
    <input type="number" class="c-x" min="0" max="1" step="0.01" placeholder="x" value="${c.x ?? ''}" />
    <input type="number" class="c-y" min="0" max="1" step="0.01" placeholder="y" value="${c.y ?? ''}" />
    <button class="icon-btn" type="button" data-del="${i}" title="移除">✕</button>
  `;
  el.querySelector('.c-on').onchange = (e) => (c.enabled = e.target.checked);
  el.querySelector('.c-prompt').oninput = (e) => (c.prompt = e.target.value);
  el.querySelector('.c-x').oninput = (e) => (c.x = e.target.value);
  el.querySelector('.c-y').oninput = (e) => (c.y = e.target.value);
  el.querySelector('[data-del]').onclick = () => {
    const arr = neg ? ADV.negCharacters : ADV.characters;
    arr.splice(i, 1);
    renderChars();
  };
  return el;
}

function renderChars() {
  const pos = $('#charList');
  const neg = $('#negCharList');
  if (!pos || !neg) return;
  pos.innerHTML = '';
  neg.innerHTML = '';
  ADV.characters.forEach((c, i) => pos.appendChild(charRow(c, i, false)));
  ADV.negCharacters.forEach((c, i) => neg.appendChild(charRow(c, i, true)));
}

function loadChunks() {
  try {
    const v = JSON.parse(localStorage.getItem(CHUNKS_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function saveChunks(list) {
  localStorage.setItem(CHUNKS_KEY, JSON.stringify(list));
}

function renderChunks() {
  const box = $('#chunkList');
  if (!box) return;
  box.innerHTML = '';
  loadChunks().forEach((c, i) => {
    const wrap = document.createElement('span');
    wrap.className = 'chunk';
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'chip';
    use.textContent = c.name;
    use.title = c.text;
    use.onclick = () => {
      const p = $('#prompt');
      p.value = p.value.trim() ? `${p.value.trim()}, ${c.text}` : c.text;
      p.dispatchEvent(new Event('input', { bubbles: true }));
      toast(`已插入「${c.name}」`);
    };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chunk-del';
    del.textContent = '✕';
    del.title = '删除片段';
    del.onclick = () => {
      const list = loadChunks();
      list.splice(i, 1);
      saveChunks(list);
      renderChunks();
    };
    wrap.appendChild(use);
    wrap.appendChild(del);
    box.appendChild(wrap);
  });
}

function renderInspire() {
  const row = $('#inspireRow');
  if (!row || !S.recipes.length) return;
  row.innerHTML = '';
  // 优先挑二次元/日系/赛璐璐类配方——3D 写实那几张太写实，放首页不合适
  const ANIME_CATS = ['二次元立绘', '华丽日系', '赛璐璐', 'Q版', '浮世绘'];
  const anime = S.recipes.filter((r) => ANIME_CATS.includes(r.category || ''));
  const pool = anime.length >= 6 ? anime : S.recipes;
  const n = Math.min(6, pool.length);
  // 换一批：按偏移量在配方池里轮转，每次点都往后挪一批
  const off = ((ADV.inspireOffset || 0) % pool.length + pool.length) % pool.length;
  for (let i = 0; i < n; i++) {
    const r = pool[(off + i) % pool.length];
    let hash = 0;
    for (const ch of r.id || r.name || '') hash = (hash * 31 + ch.charCodeAt(0)) % 360;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'inspire-card';
    b.dataset.recipeId = r.id;
    b.style.setProperty('--h', String(hash));
    b.title = `${r.name} · ${r.prompt}`;
    b.innerHTML = `
      <span class="inspire-art"></span>
      <span class="inspire-name">${escapeHtml(r.name)}</span>
      <span class="inspire-cat">${escapeHtml(r.category || '')}</span>
    `;
    // 有实拍封面（webp 缩略图）就用实拍图，没有再回退到渐变块
    const cover = `./images/cover-${encodeURIComponent(r.id)}.webp`;
    const probe = new Image();
    probe.onload = () => b.style.setProperty('--cover', `url("${cover}")`);
    probe.src = cover;
    // 模型徽标：V4.5/V5 双版本都标出来（配方自带两套提示词，按出图模型自动切换）
    const label = modelLabel(r.model);
    if (label) {
      const badge = document.createElement('span');
      badge.className = 'inspire-model';
      badge.textContent = r.promptV5 ? 'V4.5 ⇄ V5' : label;
      badge.title = r.promptV5
        ? `该配方自带 V4.5 与 V5 两套提示词，套用时按当前出图模型自动切换（源自 ${label}）`
        : `该配方适用于 ${label}`;
      b.appendChild(badge);
    }
    b.onclick = () => applyRecipe(r);
    row.appendChild(b);
  }
}

function modelLabel(id) {
  const m = String(id || '').replace(/^nai-diffusion-/, '');
  if (!m) return '';
  const map = {
    '5-full': 'V5 Full',
    '5-curated': 'V5 Curated',
    '4-5-full': 'V4.5 Full',
    '4-5-curated': 'V4.5 Curated',
    '4-full': 'V4 Full',
    '3': 'V3'
  };
  return map[m] || m.toUpperCase();
}

(function initAdvanced() {
  // 标签页
  $$('#advTabs button').forEach((b) =>
    b.addEventListener('click', () => {
      const name = b.dataset.adv;
      $$('#advTabs button').forEach((x) => x.classList.toggle('on', x === b));
      $('#advRefs').hidden = name !== 'refs';
      $('#advI2i').hidden = name !== 'i2i';
      $('#advChars').hidden = name !== 'chars';
      $('#advChunks').hidden = name !== 'chunks';
    })
  );

  // 参考图模式
  $$('input[name="refMode"]').forEach((r) =>
    r.addEventListener('change', () => {
      ADV.refMode = r.value;
      renderRefs();
    })
  );

  // 参考图上传：点击 + 拖拽
  const refFile = $('#refFile');
  const refDrop = $('#refDrop');
  async function addRefs(files) {
    for (const f of Array.from(files || [])) {
      if (!f.type.startsWith('image/') || ADV.refs.length >= 16) continue;
      ADV.refs.push({
        data: await readB64(f),
        strength: ADV.refMode === 'precise' ? 1 : 0.6,
        info: ADV.refMode === 'precise' ? 1 : 0.6,
        caption: 'character&style'
      });
    }
    renderRefs();
  }
  refDrop?.addEventListener('click', () => refFile.click());
  refFile?.addEventListener('change', () => {
    addRefs(refFile.files);
    refFile.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    refDrop?.addEventListener(ev, (e) => {
      e.preventDefault();
      refDrop.classList.add('over');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    refDrop?.addEventListener(ev, (e) => {
      e.preventDefault();
      refDrop.classList.remove('over');
    })
  );
  refDrop?.addEventListener('drop', (e) => addRefs(e.dataTransfer.files));
  $('#refList')?.addEventListener('click', (e) => {
    const d = e.target.closest('[data-del]');
    if (!d) return;
    ADV.refs.splice(Number(d.dataset.del), 1);
    renderRefs();
  });
  $('#refList')?.addEventListener('change', (e) => {
    const k = e.target.dataset.k;
    const i = Number(e.target.dataset.i);
    if (!ADV.refs[i] || !k) return;
    ADV.refs[i][k] = k === 'caption' ? e.target.value : Number(e.target.value);
  });

  // 图生图
  const i2iFile = $('#i2iFile');
  const i2iDrop = $('#i2iDrop');
  async function setI2i(file) {
    if (!file || !file.type.startsWith('image/')) return;
    ADV.i2iImage = await readB64(file);
    $('#i2iThumb').src = ADV.i2iImage;
    $('#i2iPreview').hidden = false;
    $('#img2imgOn').checked = true;
  }
  i2iDrop?.addEventListener('click', () => i2iFile.click());
  i2iFile?.addEventListener('change', () => {
    setI2i(i2iFile.files[0]);
    i2iFile.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    i2iDrop?.addEventListener(ev, (e) => {
      e.preventDefault();
      i2iDrop.classList.add('over');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    i2iDrop?.addEventListener(ev, (e) => {
      e.preventDefault();
      i2iDrop.classList.remove('over');
    })
  );
  i2iDrop?.addEventListener('drop', (e) => setI2i(e.dataTransfer.files[0]));
  $('#i2iClear')?.addEventListener('click', () => {
    ADV.i2iImage = '';
    $('#i2iPreview').hidden = true;
    $('#img2imgOn').checked = false;
  });
  [['#i2iStrength', '#i2iStrengthVal'], ['#i2iNoise', '#i2iNoiseVal']].forEach(([input, label]) => {
    $(input)?.addEventListener('input', (e) => {
      $(label).textContent = Number(e.target.value).toFixed(2);
    });
  });

  // 角色
  $('#btnAddChar')?.addEventListener('click', () => {
    ADV.characters.push({ prompt: '', enabled: true });
    if (ADV.characters.length > 16) ADV.characters.pop();
    renderChars();
  });
  $('#btnAddNegChar')?.addEventListener('click', () => {
    ADV.negCharacters.push({ prompt: '', enabled: true });
    if (ADV.negCharacters.length > 16) ADV.negCharacters.pop();
    renderChars();
  });
  $('#btnToggleNegChars')?.addEventListener('click', (e) => {
    const wrap = $('#negCharWrap');
    wrap.hidden = !wrap.hidden;
    e.target.textContent = wrap.hidden ? '展开负面角色提示词' : '收起负面角色提示词';
  });

  // Chunks
  $('#btnAddChunk')?.addEventListener('click', () => {
    const name = $('#chunkName').value.trim();
    const text = $('#chunkText').value.trim();
    if (!name || !text) return toast('片段名和内容都要填', true);
    const list = loadChunks();
    list.push({ name, text });
    saveChunks(list);
    $('#chunkName').value = '';
    $('#chunkText').value = '';
    renderChunks();
    toast(`已保存片段「${name}」`);
  });

  // 灵感画廊
  $('#btnInspireMore')?.addEventListener('click', () => {
    ADV.inspireOffset += 6;
    renderInspire();
  });

  renderChars();
  renderChunks();
  renderInspire();
})();

/* ------------------------------------------------------------------ */
/* 整页导航：每个功能都是独立页面，不再用 iframe 悬浮侧栏               */
/* ------------------------------------------------------------------ */
(function initDock() {
  const dock = $('#dock');
  if (!dock) return;
  const frame = $('#dockFrame');
  const ROUTES = {
    artists: '/artists',
    inspire: '/inspire',
    recipes: '/recipes',
    method: '/method',
    docs: '/docs',
    vocab: '/vocab',
    gallery: '/gallery',
    inspect: '/inspect',
    stats: '/stats',
    agent: '/agent',
    workflow: '/workflow',
    about: '/about',
    backends: '/backends',
    // 广场是独立站点，跨域 iframe 会被浏览器拒绝，改为新标签整页打开
    plaza: 'https://xiaolaohustudio.cc.cd'
  };

  // 页面间跳转统一走这里：SPA 路由存在时不刷新文档
  function goPage(url) {
    if (window.__spa && typeof window.__spa.navigate === 'function') {
      window.__spa.navigate(url);
      return;
    }
    location.assign(url);
  }

  function open(name) {
    const url = ROUTES[name];
    if (!url) return;
    if (name === 'plaza') {
      window.open(url, '_blank', 'noopener');
      return;
    }
    goPage(url);
  }

  // 悬浮面板 DOM 保留但不再使用；close() 只做无害清理，供旧消息处理器调用
  function close() {
    if (frame) frame.src = 'about:blank';
    $$('#dockTabs button').forEach((b) => b.classList.remove('on'));
    $$('.dock-open').forEach((b) => b.classList.remove('on'));
  }

  $$('.dock-open').forEach((b) => b.addEventListener('click', () => open(b.dataset.dock)));
  $$('#dockTabs button').forEach((b) => b.addEventListener('click', () => open(b.dataset.dock)));
  $('#dockClose')?.addEventListener('click', close);
  $('#dockOpenTab')?.addEventListener('click', () => {
    // 整页导航后没有「当前悬浮页」，从标签高亮态兜底，不抛异常
    const name = $('#dockTabs button.on')?.dataset.dock;
    if (name && ROUTES[name]) window.open(ROUTES[name], '_blank', 'noopener');
  });

  // 子页 embed 模式下的即时套用
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d.type === 'nai-apply-artists' && Array.isArray(d.tags)) {
      const cur = $('#artists').value.trim();
      const merged = [
        ...new Set([
          ...cur.split(/[,，\s]+/).filter(Boolean),
          ...d.tags.filter(Boolean)
        ])
      ];
      $('#artists').value = merged.join(', ');
      $('#artists').dispatchEvent(new Event('input', { bubbles: true }));
      toast(`已并入 ${d.tags.length} 个画师`);
    } else if (d.type === 'nai-apply-recipe' && d.recipe) {
      applyRecipe(d.recipe);
    } else if (d.type === 'nai-apply-inspect') {
      applyInspect(d);
    } else if (d.type === 'nai-agent-action') {
      runAgentAction(d.name, d.args);
    } else if (d.type === 'nai-close-dock') {
      close();
    }
  });

  // 非 embed 模式下从配方页暂存过来的配方
  window.addEventListener('storage', (e) => {
    if (!e.newValue) return;
    if (e.key === 'nai-studio-pending-inspect') {
      try {
        applyInspect(JSON.parse(e.newValue));
        localStorage.removeItem('nai-studio-pending-inspect');
      } catch (err) {
        /* 坏数据丢掉 */
      }
      return;
    }
    if (e.key !== 'nai-studio-pending-recipe') return;
    try {
      applyRecipe(JSON.parse(e.newValue));
      localStorage.removeItem('nai-studio-pending-recipe');
    } catch {
      /* 坏数据直接丢掉 */
    }
  });
})();

if (location.search.indexOf('settings=1') >= 0) { setTimeout(function () { var b = document.getElementById('btnSettings'); if (b) b.click(); }, 300); }
boot();
