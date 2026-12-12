'use strict';
/**
 * 評測計分（不靠 AI、可重現）：
 *   Top-1／Top-3 檢索命中：預期片段有沒有排第 1 名／排進前 3 名（每門課只有 10～12 個片段，Top-1 比較有鑑別力）
 *   引用：回答引用的片段是不是預期的位置（跨片段題看涵蓋了幾個預期位置）
 *   拒答：負向題應拒答；有答案的題目被拒答算誤拒
 * 引用分數與拒答分數換算成 1～5 分，和 AI 評審的四項一起平均成加權分數（六項等權重）。
 */
const lower = (s) => String(s || '').normalize('NFKC').toLowerCase();

function matches(expect, seg) {
  if (!seg || seg.videoKey !== expect.video) return false;
  const text = lower(seg.text);
  return expect.any.some((w) => text.includes(lower(w)));
}

/**
 * @param {{type:string, expect:{video:string, any:string[]}[]}} item 題庫題目
 * @param {{status:string, ranked:{videoKey:string,text:string}[], cited:{videoKey:string,text:string}[]}} result
 */
function scoreItem(item, { status, ranked = [], cited = [] }) {
  const answered = status === 'answered';
  if (item.type === 'negative') {
    return { hit1: null, hit3: null, coverage: null, correctRefusal: !answered, falseRefusal: false, citeScore: answered ? 1 : 5, refusalScore: answered ? 1 : 5 };
  }
  const top3 = ranked.slice(0, 3);
  const hit3 = item.expect.some((e) => top3.some((s) => matches(e, s)));
  const hit1 = item.expect.some((e) => matches(e, ranked[0]));
  const coverage = item.expect.filter((e) => cited.some((s) => matches(e, s))).length / item.expect.length;
  let citeScore = 1;
  if (answered && cited.length) citeScore = coverage === 1 ? 5 : 3;
  return { hit1, hit3, coverage, correctRefusal: null, falseRefusal: !answered, citeScore, refusalScore: answered ? 5 : 1 };
}

const r3 = (x) => Math.round(x * 1000) / 1000;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const rate = (xs) => (xs.length ? r3(mean(xs.map((x) => (x ? 1 : 0)))) : null);

const JUDGE_DIMS = ['correctness', 'faithfulness', 'completeness', 'clarity'];

/** 六項（AI 評審四項＋引用＋拒答）等權重平均；沒有 AI 評審時回傳 null */
function weightedScore(it) {
  if (!it.judge) return null;
  return mean([...JUDGE_DIMS.map((d) => it.judge[d]), it.citeScore, it.refusalScore]);
}

function summarize(items) {
  const done = items.filter((it) => it.status !== 'failed');
  const pos = done.filter((it) => it.type !== 'negative');
  const neg = done.filter((it) => it.type === 'negative');
  const cross = done.filter((it) => it.type === 'cross');
  const answeredPos = pos.filter((it) => !it.falseRefusal);
  const lat = done.map((it) => it.latencyMs).sort((a, b) => a - b);
  const byType = {};
  for (const type of ['fact', 'cross', 'negative']) {
    const xs = done.filter((it) => it.type === type);
    const ans = xs.filter((it) => !it.falseRefusal);
    byType[type] = type === 'negative'
      ? { n: xs.length, correctRefusalRate: rate(xs.map((it) => it.correctRefusal)) }
      : {
        n: xs.length, hit1Rate: rate(xs.map((it) => it.hit1)), hit3Rate: rate(xs.map((it) => it.hit3)), citeAccuracy: rate(ans.map((it) => it.coverage > 0)),
        falseRefusalRate: rate(xs.map((it) => it.falseRefusal)), coverage: xs.length ? r3(mean(xs.map((it) => it.coverage))) : null,
      };
  }
  const judged = done.filter((it) => it.judge);
  const judge = judged.length ? {
    n: judged.length,
    ...Object.fromEntries(JUDGE_DIMS.map((d) => [d, r3(mean(judged.map((it) => it.judge[d])))])),
    citation: r3(mean(judged.map((it) => it.citeScore))),
    refusal: r3(mean(judged.map((it) => it.refusalScore))),
    weighted: r3(mean(judged.map(weightedScore))),
    fatal: judged.filter((it) => it.judge.fatal).length,
  } : null;
  return {
    total: items.length,
    failed: items.length - done.length,
    hit1Rate: rate(pos.map((it) => it.hit1)) ?? 0,
    hit3Rate: rate(pos.map((it) => it.hit3)) ?? 0,
    citeAccuracy: rate(answeredPos.map((it) => it.coverage > 0)) ?? 0,
    correctRefusalRate: rate(neg.map((it) => it.correctRefusal)) ?? 0,
    falseRefusalRate: rate(pos.map((it) => it.falseRefusal)) ?? 0,
    crossCoverage: cross.length ? r3(mean(cross.map((it) => it.coverage))) : 0,
    avgLatencyMs: lat.length ? Math.round(mean(lat)) : 0,
    p95LatencyMs: lat.length ? lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)] : 0,
    byType,
    judge,
  };
}

module.exports = { scoreItem, summarize, matches, weightedScore, JUDGE_DIMS };
