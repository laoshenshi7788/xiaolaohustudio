'use strict';

/**
 * tests/test-backends.js — RunningHub / Banana 两个后端的行为测试。
 *
 * 全部用桩 fetch（不发真实请求、不需要真实 Key），覆盖：
 *   RunningHub：创建成功 → 轮询中 → SUCCESS 取图、轮询超时、HTTP 400、缺 taskId / 产物为空
 *   Banana：inline_data（下划线）、inlineData（驼峰）、fileData.fileUri 下载三种取图形状、非 2xx、只回文字
 *
 * 运行：node tests/test-backends.js   退出码 0=全通过 / 1=有失败
 */

const assert = require('assert');
const path = require('path');

const backends = require(path.join(__dirname, '..', 'backends.js'));

/* ---------------- 迷你测试框架 ---------------- */

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

async function run() {
  let pass = 0;
  let fail = 0;
  for (const c of cases) {
    try {
      await c.fn();
      pass++;
      console.log(`  ok   ${c.name}`);
    } catch (err) {
      fail++;
      console.log(`  FAIL ${c.name}`);
      console.log(`       ${(err && err.message) || err}`);
    }
  }
  console.log(`\n${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

/* ---------------- 桩工具 ---------------- */

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BUF = Buffer.from(PNG_B64, 'base64');

/** 按顺序匹配的桩 fetch：handlers 里谁先返回非 undefined 就用谁 */
function makeFetch(handlers) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url: String(url), opts: opts || {} });
    for (const h of handlers) {
      const res = h(String(url), opts || {});
      if (res !== undefined) return res;
    }
    throw new Error(`桩 fetch 没有匹配到响应：${url}`);
  };
  fetchFn.calls = calls;
  return fetchFn;
}

const jsonRes = (obj, status) =>
  new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json' }
  });

const bufRes = (buf, status) =>
  new Response(buf, { status: status || 200, headers: { 'content-type': 'image/png' } });

const textRes = (text, status) =>
  new Response(text, { status: status || 200, headers: { 'content-type': 'text/plain' } });

function errText(err) {
  return String((err && err.message) || err);
}

async function expectReject(fn, matcher) {
  let thrown = null;
  try {
    await fn();
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown, '预期抛错，但函数正常返回了');
  const msg = errText(thrown);
  assert.ok(matcher.test(msg), `错误文案不符合预期：${msg}`);
  return thrown;
}

/* ---------------- 共用配置 ---------------- */

const PROMPT = 'a tiny tiger, flat color, no text';

function rhCfg(over) {
  return {
    backend: 'runninghub',
    timeoutMs: 120000,
    backends: {
      runninghub: Object.assign(
        {
          baseUrl: 'https://rh.test',
          apiKey: 'test-key-not-real',
          workflowId: 'wf-123',
          nodeId: '6',
          nodeFieldName: 'text',
          timeoutMs: 5000,
          pollIntervalMs: 5
        },
        over || {}
      )
    }
  };
}

function bananaCfg(over) {
  return {
    backend: 'banana',
    timeoutMs: 120000,
    backends: {
      banana: Object.assign(
        { baseUrl: 'https://banana.test', apiKey: 'test-key-not-real', model: '' },
        over || {}
      )
    }
  };
}

const payload = { input: PROMPT, parameters: { width: 1024, height: 1024, negative_prompt: 'blurry' } };

/* ================================================================== */
/* RunningHub                                                          */
/* ================================================================== */

test('RunningHub：创建成功 → 轮询 RUNNING → SUCCESS → outputs → 下载成 Buffer', async () => {
  const statuses = ['RUNNING', 'RUNNING', 'SUCCESS'];
  let statusIndex = 0;
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ code: 0, msg: 'success', data: { taskId: 'task-1' } }) : undefined),
    (url) => {
      if (!url.endsWith('/task/openapi/status')) return undefined;
      const state = statuses[Math.min(statusIndex, statuses.length - 1)];
      statusIndex++;
      return jsonRes({ code: 0, msg: 'success', data: state });
    },
    (url) =>
      url.endsWith('/task/openapi/outputs')
        ? jsonRes({ code: 0, data: [{ fileUrl: 'https://cdn.rh.test/out.png', fileType: 'png' }] })
        : undefined,
    (url) => (url === 'https://cdn.rh.test/out.png' ? bufRes(PNG_BUF) : undefined)
  ]);

  const out = await backends.generate({ cfg: rhCfg(), payload, seed: 1234, fetchImpl: fetchFn });

  assert.ok(Buffer.isBuffer(out), '返回应该是 Buffer');
  assert.strictEqual(out.toString('base64'), PNG_B64, '返回的字节应与下载到的图片一致');

  const urls = fetchFn.calls.map((c) => c.url);
  assert.strictEqual(urls[0], 'https://rh.test/task/openapi/create', '第一个请求应是创建任务');
  assert.strictEqual(urls.filter((u) => u.endsWith('/task/openapi/status')).length, 3, '创建后应轮询 3 次');
  assert.ok(urls.includes('https://rh.test/task/openapi/outputs'), '成功后应请求 outputs');
  assert.strictEqual(urls[urls.length - 1], 'https://cdn.rh.test/out.png', '最后应下载产物 URL');

  const createBody = JSON.parse(fetchFn.calls[0].opts.body);
  assert.strictEqual(createBody.apiKey, 'test-key-not-real');
  assert.strictEqual(createBody.workflowId, 'wf-123');
  assert.strictEqual(createBody.nodeInfoList[0].nodeId, '6');
  assert.strictEqual(createBody.nodeInfoList[0].fieldName, 'text');
  assert.strictEqual(createBody.nodeInfoList[0].fieldValue, PROMPT);

  const statusBody = JSON.parse(fetchFn.calls[1].opts.body);
  assert.strictEqual(statusBody.taskId, 'task-1', '轮询请求应带 taskId');
});

test('RunningHub：未填 nodeId 时不注入 nodeInfoList（走工作流自带提示词）', async () => {
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ data: { taskId: 't2' } }) : undefined),
    (url) => (url.endsWith('/task/openapi/status') ? jsonRes({ data: { status: 'SUCCESS' } }) : undefined),
    (url) =>
      url.endsWith('/task/openapi/outputs') ? jsonRes({ data: [{ url: 'https://cdn.rh.test/b.png' }] }) : undefined,
    (url) => (url === 'https://cdn.rh.test/b.png' ? bufRes(PNG_BUF) : undefined)
  ]);
  const out = await backends.generate({ cfg: rhCfg({ nodeId: '' }), payload, fetchImpl: fetchFn });
  assert.ok(Buffer.isBuffer(out) && out.length > 0);
  const createBody = JSON.parse(fetchFn.calls[0].opts.body);
  assert.strictEqual(createBody.nodeInfoList, undefined, '没填 nodeId 就不该带 nodeInfoList');
});

test('RunningHub：轮询超时给出明确错误（不再无限等）', async () => {
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ data: { taskId: 'task-slow' } }) : undefined),
    (url) => (url.endsWith('/task/openapi/status') ? jsonRes({ data: 'RUNNING' }) : undefined)
  ]);
  const started = Date.now();
  const err = await expectReject(
    () => backends.generate({ cfg: rhCfg({ timeoutMs: 300, pollIntervalMs: 20 }), payload, fetchImpl: fetchFn }),
    /\[runninghub\].*超时/
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5000, `超时应在 5 秒内返回，实际 ${elapsed}ms`);
  assert.ok(errText(err).includes('pending') === false, '错误里不应出现内部字眼');
  assert.ok(errText(err).includes('timeoutMs'), '超时提示应告诉用户去调 timeoutMs');
  assert.ok(
    fetchFn.calls.filter((c) => c.url.endsWith('/task/openapi/status')).length >= 1,
    '超时前应至少轮询过一次'
  );
});

test('RunningHub：轮询拿到 FAILED 立刻报错（不等超时）', async () => {
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ data: { taskId: 'task-fail' } }) : undefined),
    (url) => (url.endsWith('/task/openapi/status') ? jsonRes({ data: 'FAILED' }) : undefined)
  ]);
  await expectReject(
    () => backends.generate({ cfg: rhCfg(), payload, fetchImpl: fetchFn }),
    /\[runninghub\].*执行失败/
  );
});

test('RunningHub：HTTP 400 给中文可操作提示', async () => {
  const fetchFn = makeFetch([
    (url) =>
      url.endsWith('/task/openapi/create')
        ? jsonRes({ code: 400, msg: 'workflowId 不存在' }, 400)
        : undefined
  ]);
  const err = await expectReject(
    () => backends.generate({ cfg: rhCfg(), payload, fetchImpl: fetchFn }),
    /\[runninghub\] 生成失败（400）：workflowId 不存在/
  );
  assert.strictEqual(err.status, 400, '错误对象应带 status');
});

test('RunningHub：创建响应缺 taskId 时报明确错误', async () => {
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ code: 0, msg: 'success', data: {} }) : undefined)
  ]);
  await expectReject(
    () => backends.generate({ cfg: rhCfg(), payload, fetchImpl: fetchFn }),
    /没有 taskId/
  );
});

test('RunningHub：任务成功但产物为空时报明确错误', async () => {
  const fetchFn = makeFetch([
    (url) => (url.endsWith('/task/openapi/create') ? jsonRes({ data: { taskId: 'task-empty' } }) : undefined),
    (url) => (url.endsWith('/task/openapi/status') ? jsonRes({ data: 'SUCCESS' }) : undefined),
    (url) => (url.endsWith('/task/openapi/outputs') ? jsonRes({ code: 0, data: [] }) : undefined)
  ]);
  await expectReject(
    () => backends.generate({ cfg: rhCfg(), payload, fetchImpl: fetchFn }),
    /产物为空/
  );
});

test('RunningHub：缺 API Key 时直接给致命错误（不发请求）', async () => {
  const fetchFn = makeFetch([]);
  const err = await expectReject(
    () => backends.generate({ cfg: rhCfg({ apiKey: '' }), payload, fetchImpl: fetchFn }),
    /未配置 RunningHub API Key/
  );
  assert.strictEqual(err.fatal, true, '缺 Key 应标记 fatal，避免无意义重试');
  assert.strictEqual(fetchFn.calls.length, 0, '缺 Key 不应发任何请求');
});

/* ================================================================== */
/* Banana / Gemini                                                     */
/* ================================================================== */

function bananaBody() {
  return {
    contents: [{ role: 'user', parts: [{ text: PROMPT }] }]
  };
}

test('Banana：inline_data（下划线）取图', async () => {
  const fetchFn = makeFetch([
    () =>
      jsonRes({
        candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/png', data: PNG_B64 } }] } }]
      })
  ]);
  const out = await backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn });
  assert.ok(Buffer.isBuffer(out));
  assert.strictEqual(out.toString('base64'), PNG_B64);

  const call = fetchFn.calls[0];
  assert.strictEqual(
    call.url,
    'https://banana.test/v1beta/models/gemini-2.5-flash-image:generateContent',
    '默认模型应是 gemini-2.5-flash-image，并拼 /v1beta/models/{model}:generateContent'
  );
  assert.strictEqual(call.opts.headers['x-goog-api-key'], 'test-key-not-real');
  assert.deepStrictEqual(JSON.parse(call.opts.body), bananaBody(), 'body 应是 contents[0].parts[0].text');
});

test('Banana：inlineData（驼峰）取图', async () => {
  const fetchFn = makeFetch([
    () =>
      jsonRes({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } }]
      })
  ]);
  const out = await backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn });
  assert.strictEqual(out.toString('base64'), PNG_B64);
});

test('Banana：fileData.fileUri 下载取图', async () => {
  const fetchFn = makeFetch([
    (url) =>
      url.endsWith(':generateContent')
        ? jsonRes({
            candidates: [
              { content: { parts: [{ fileData: { fileUri: 'https://files.banana.test/a.png', mimeType: 'image/png' } }] } }
            ]
          })
        : undefined,
    (url) => (url === 'https://files.banana.test/a.png' ? bufRes(PNG_BUF) : undefined)
  ]);
  const out = await backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn });
  assert.strictEqual(out.toString('base64'), PNG_B64);
  assert.strictEqual(fetchFn.calls[1].url, 'https://files.banana.test/a.png', '应下载 fileUri');
});

test('Banana：自定义 model 与 baseUrl（末尾 /v1beta 不重复拼接）', async () => {
  const fetchFn = makeFetch([
    () => jsonRes({ candidates: [{ content: { parts: [{ inline_data: { data: PNG_B64 } }] } }] })
  ]);
  await backends.generate({
    cfg: bananaCfg({ baseUrl: 'https://proxy.test/v1beta', model: 'gemini-2.5-flash-image-preview' }),
    payload,
    fetchImpl: fetchFn
  });
  assert.strictEqual(
    fetchFn.calls[0].url,
    'https://proxy.test/v1beta/models/gemini-2.5-flash-image-preview:generateContent'
  );
});

test('Banana：HTTP 非 2xx 给中文可操作提示', async () => {
  const fetchFn = makeFetch([
    () => jsonRes({ error: { code: 400, message: 'API key not valid' } }, 400)
  ]);
  const err = await expectReject(
    () => backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn }),
    /\[banana\] 生成失败（400）/
  );
  assert.strictEqual(err.status, 400);
});

test('Banana：只回文字没有图片时报明确错误', async () => {
  const fetchFn = makeFetch([
    () =>
      jsonRes({
        candidates: [{ content: { parts: [{ text: '我无法生成这张图片。' }] }, finishReason: 'STOP' }]
      })
  ]);
  await expectReject(
    () => backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn }),
    /没有返回图片/
  );
});

test('Banana：被安全策略拦截时报明确错误', async () => {
  const fetchFn = makeFetch([
    () =>
      jsonRes({
        candidates: [{ content: { parts: [] }, finishReason: 'IMAGE_SAFETY' }],
        promptFeedback: { blockReason: 'SAFETY' }
      })
  ]);
  await expectReject(
    () => backends.generate({ cfg: bananaCfg(), payload, fetchImpl: fetchFn }),
    /SAFETY/
  );
});

test('Banana：缺 API Key 时直接给致命错误（不发请求）', async () => {
  const fetchFn = makeFetch([]);
  const err = await expectReject(
    () => backends.generate({ cfg: bananaCfg({ apiKey: '' }), payload, fetchImpl: fetchFn }),
    /未配置 Gemini \/ Banana API Key/
  );
  assert.strictEqual(err.fatal, true);
  assert.strictEqual(fetchFn.calls.length, 0);
});

/* ================================================================== */
/* 清单：两个后端已标记为可用                                          */
/* ================================================================== */

test('清单：runninghub / banana 都是 implemented:true 且出现在 IDS 里', () => {
  for (const id of ['runninghub', 'banana']) {
    const meta = backends.CATALOG.find((b) => b.id === id);
    assert.ok(meta, `${id} 应存在于 CATALOG`);
    assert.strictEqual(meta.implemented, true, `${id} 应标记为 implemented:true`);
    assert.ok(backends.IDS.includes(id), `${id} 应出现在 IDS（设置页下拉数据源）`);
  }
  const rh = backends.CATALOG.find((b) => b.id === 'runninghub');
  assert.ok(rh.fields.includes('workflowId'), 'RunningHub 设置项应含 workflowId');
  assert.ok(rh.fields.includes('apiKey'), 'RunningHub 设置项应含 apiKey');
  const bn = backends.CATALOG.find((b) => b.id === 'banana');
  assert.ok(bn.fields.includes('model'), 'Banana 设置项应含 model');
});

test('视图：apiKey 不回显（只给掩码），新字段可被保存', () => {
  const view = backends.view(rhCfg({ nodeId: '9' }));
  const rh = view.backends.find((b) => b.id === 'runninghub');
  assert.strictEqual(rh.config.apiKey, '', 'apiKey 必须回空');
  assert.strictEqual(rh.config.hasKey, true);
  assert.ok(rh.config.keyHint.startsWith('test-'), '掩码应保留前几位（这里用测试假 Key）');
  assert.strictEqual(rh.config.nodeId, '9', 'nodeId 应出现在配置视图里');
  assert.ok(backends.FIELDS.workflowId, 'FIELDS 应声明 workflowId（保存白名单）');
  assert.ok(backends.FIELDS.timeoutMs, 'FIELDS 应声明 timeoutMs（保存白名单）');
});

run();
