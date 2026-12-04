'use strict';
/**
 * 餘弦相似度（手冊式 7-2-1）。向量皆正規化為單位長度時等同內積（式 7-2-2）。
 */
function dot(a, b) {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i += 1) s += a[i] * b[i];
  return s;
}

function norm(a) {
  return Math.sqrt(dot(a, a));
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  const na = norm(a); const nb = norm(b);
  if (!na || !nb) return 0;
  return dot(a, b) / (na * nb);
}

function normalize(v) {
  const n = norm(v);
  if (!n) return v.map(() => 0);
  return v.map((x) => x / n);
}

/** Atlas 分數換算（式 7-2-3）：s = (1 + cos) / 2 */
const toAtlasScore = (cos) => (1 + cos) / 2;

module.exports = { dot, norm, cosineSimilarity, normalize, toAtlasScore };
