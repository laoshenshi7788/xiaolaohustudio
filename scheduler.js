/**
 * 定时任务：到点自动跑一遍工作流并出图。
 *
 * 任务存在 data/schedules.json，进程重启后自动恢复。
 * 支持两种节奏：
 *   interval  每隔 N 分钟
 *   daily     每天固定 HH:MM
 */

const fs = require('fs');
const path = require('path');

module.exports = function registerScheduler(app, ctx) {
  const { cfg = {}, undiciFetch, DATA_DIR, RECIPES = [] } = ctx;
  const ok = typeof ctx.ok === 'function' ? ctx.ok : (res, data) => res.json({ ok: true, ...data });
  const bad =
    typeof ctx.bad === 'function'
      ? ctx.bad
      : (res, code, msg) => res.status(code || 400).json({ ok: false, message: msg || '请求失败' });

  const fetchIt = undiciFetch || globalThis.fetch;
  const STORE = path.join(DATA_DIR, 'schedules.json');
  const PORT = Number(process.env.PORT) || 7788;
  const LOCAL = `http://127.0.0.1:${PORT}`;

  let TASKS = [];
  let running = null; // 当前正在执行的任务 id，避免并发堆叠

  function load() {
    try {
      TASKS = JSON.parse(fs.readFileSync(STORE, 'utf8'));
      if (!Array.isArray(TASKS)) TASKS = [];
    } catch (e) {
      TASKS = [];
    }
  }
  function save() {
    try {
      fs.writeFileSync(STORE, JSON.stringify(TASKS, null, 1), 'utf8');
    } catch (e) {
      /* 存不下就算了 */
    }
  }
  load();

  const now = () => Date.now();
  const pad = (n) => String(n).padStart(2, '0');

  function nextRunOf(t, from = now()) {
    if (!t.enabled) return null;
    if (t.type === 'daily') {
      const [hh, mm] = String(t.time || '08:00').split(':').map((x) => Number(x) || 0);
      const d = new Date(from);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= from) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    const gap = Math.max(1, Number(t.intervalMinutes) || 60) * 60000;
    const base = t.lastRun || t.createdAt || from;
    return base + gap;
  }

  function decorate(t) {
    return {
      id: t.id,
      idea: t.idea,
      mode: t.mode || 'strict',
      type: t.type || 'interval',
      intervalMinutes: t.intervalMinutes || 60,
      time: t.time || '08:00',
      enabled: !!t.enabled,
      createdAt: t.createdAt,
      lastRun: t.lastRun || null,
      lastResult: t.lastResult || null,
      nextRun: nextRunOf(t)
    };
  }

  /* ---------------- 执行一个任务 ---------------- */

  async function step(payload) {
    const r = await fetchIt(`${LOCAL}/api/workflow/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120000)
    });
    const d = await r.json();
    if (!r.ok || d.ok === false) throw new Error(d.message || '步骤失败');
    return d;
  }

  async function runTask(t) {
    if (running) return { skipped: true, reason: '已有任务在执行' };
    running = t.id;
    const startedAt = now();
    try {
      const idea = t.idea;
      const mode = t.mode || 'strict';

      const r1 = await step({ step: 'pick_recipe', idea });
      const r2 = await step({ step: 'extract_subject', idea, mode });
      const tags = r2.tags || [];
      const r3 = await step({ step: 'fill_details', idea, tags, mode });
      const r4 = await step({ step: 'negatives', idea, tags, mode });
      const r5 = await step({
        step: 'assemble',
        recipeId: r1.recipe_id,
        tags,
        camera: r3.camera,
        lighting: r3.lighting,
        composition: r3.composition,
        negative: r4.negative
      });

      const body = {
        prompt: r5.prompt,
        negative: r5.negative,
        model: 'nai-diffusion-4-5-full',
        size: t.size || '832x1216',
        count: Math.min(4, Math.max(1, Number(t.count) || 1)),
        steps: 28,
        guidance: 5.5,
        sampler: 'k_euler',
        noiseSchedule: 'karras',
        ucPreset: 1,
        qualityToggle: true,
        seed: -1
      };
      const jr = await fetchIt(`${LOCAL}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000)
      });
      const jd = await jr.json();
      if (!jr.ok || jd.ok === false) throw new Error(jd.message || '提交出图失败');

      t.lastRun = startedAt;
      t.lastResult = {
        ok: true,
        prompt: r5.prompt.slice(0, 300),
        recipe: r1.name || '',
        jobId: jd.jobId || (jd.job && jd.job.id) || null,
        at: new Date().toISOString()
      };
      save();
      return { ok: true, jobId: t.lastResult.jobId };
    } catch (e) {
      t.lastRun = startedAt;
      t.lastResult = { ok: false, error: e.message, at: new Date().toISOString() };
      save();
      return { ok: false, error: e.message };
    } finally {
      running = null;
    }
  }

  /* ---------------- 每分钟检查 ---------------- */

  let lastTickMinute = '';
  setInterval(() => {
    const d = new Date();
    const minuteKey = `${d.getHours()}:${d.getMinutes()}`;
    if (minuteKey === lastTickMinute) return;
    lastTickMinute = minuteKey;

    if (running) return;
    const t = TASKS.find((x) => x.enabled && nextRunOf(x) <= now());
    if (t) {
      runTask(t).catch(() => {});
    }
  }, 20000);

  /* ---------------- 接口 ---------------- */

  app.get('/api/schedules', (req, res) => {
    ok(res, { items: TASKS.map(decorate), runningId: running });
  });

  app.post('/api/schedules', (req, res) => {
    const b = req.body || {};
    const idea = String(b.idea || '').trim().slice(0, 500);
    if (!idea) return bad(res, 400, '需要一句画面描述');

    const t = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      idea,
      mode: ['strict', 'expand', 'simple'].includes(b.mode) ? b.mode : 'strict',
      type: b.type === 'daily' ? 'daily' : 'interval',
      intervalMinutes: Math.max(5, Math.min(1440, Number(b.intervalMinutes) || 60)),
      time: /^\d{1,2}:\d{2}$/.test(String(b.time || '')) ? String(b.time) : '08:00',
      count: Math.min(4, Math.max(1, Number(b.count) || 1)),
      size: String(b.size || '832x1216'),
      enabled: true,
      createdAt: now(),
      lastRun: null,
      lastResult: null
    };
    TASKS.push(t);
    save();
    ok(res, { task: decorate(t) });
  });

  app.patch('/api/schedules/:id', (req, res) => {
    const t = TASKS.find((x) => x.id === req.params.id);
    if (!t) return bad(res, 404, '任务不存在');
    const b = req.body || {};
    if (typeof b.enabled === 'boolean') t.enabled = b.enabled;
    if (b.idea) t.idea = String(b.idea).slice(0, 500);
    if (['strict', 'expand', 'simple'].includes(b.mode)) t.mode = b.mode;
    if (b.type === 'daily' || b.type === 'interval') t.type = b.type;
    if (b.intervalMinutes) t.intervalMinutes = Math.max(5, Math.min(1440, Number(b.intervalMinutes)));
    if (/^\d{1,2}:\d{2}$/.test(String(b.time || ''))) t.time = String(b.time);
    save();
    ok(res, { task: decorate(t) });
  });

  app.delete('/api/schedules/:id', (req, res) => {
    const i = TASKS.findIndex((x) => x.id === req.params.id);
    if (i === -1) return bad(res, 404, '任务不存在');
    TASKS.splice(i, 1);
    save();
    ok(res, { deleted: true });
  });

  app.post('/api/schedules/:id/run', async (req, res) => {
    const t = TASKS.find((x) => x.id === req.params.id);
    if (!t) return bad(res, 404, '任务不存在');
    const r = await runTask(t);
    ok(res, r);
  });
};
