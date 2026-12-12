'use strict';
/** Gemini 額度上限（429）：解析等待時間、給使用者看得懂的訊息、評測自動等待後續跑 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

let s;
test.before(async () => { s = await startServer({ seed: false }); });
test.after(async () => { await s?.close(); });

const quotaBody = (quotaId, retryDelay) => ({
  error: {
    code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details.',
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
      ...(retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : []),
    ],
  },
});

async function withFetch(replies, fn) {
  const original = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => { const [status, body] = replies[Math.min(n, replies.length - 1)]; n += 1; return new Response(JSON.stringify(body), { status }); };
  try { return await fn(() => n); } finally { globalThis.fetch = original; }
}

test('Gemini 429：帶出等待秒數與中文訊息，要等很久時不做無謂的重試', async () => {
  const gemini = require('../src/services/gemini.client');
  await withFetch([[429, quotaBody('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '23.4s')]], async (count) => {
    const err = await gemini.generate({ prompt: 'x' }).then(() => null, (e) => e);
    assert.equal(err.httpStatus, 429);
    assert.equal(err.retryAfterMs, 23400);
    assert.equal(err.dailyQuota, false);
    assert.match(err.message, /每分鐘.*24 秒/);
    assert.doesNotMatch(err.message, /exceeded/);
    assert.equal(count(), 1);
  });
  await withFetch([[429, quotaBody('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '40s')]], async () => {
    const err = await gemini.generate({ prompt: 'x' }).then(() => null, (e) => e);
    assert.equal(err.dailyQuota, true);
    assert.match(err.message, /今日/);
  });
});

test('評測遇到每分鐘上限：照指定時間等待後重試；每日額度用完或一直等不到就停止評測', async () => {
  const { withQuotaWait } = require('../src/services/eval.service');
  const quota = (extra) => Object.assign(new Error('額度'), { httpStatus: 429, ...extra });
  const waits = [];
  const opts = { sleep: async (ms) => { waits.push(ms); } };

  let n = 0;
  const value = await withQuotaWait(async () => { n += 1; if (n < 3) throw quota({ retryAfterMs: 20000 }); return 'ok'; }, opts);
  assert.equal(value, 'ok');
  assert.deepEqual(waits, [21000, 21000]);

  await assert.rejects(withQuotaWait(async () => { throw quota({ dailyQuota: true }); }, opts), (e) => e.stopRun === true);
  waits.length = 0;
  await assert.rejects(withQuotaWait(async () => { throw quota({}); }, opts), (e) => e.stopRun === true);
  assert.ok(waits.length >= 3 && waits.length <= 6, `等了 ${waits.length} 次`);

  await assert.rejects(withQuotaWait(async () => { throw new Error('其他錯誤'); }, opts), (e) => !e.stopRun);
});
