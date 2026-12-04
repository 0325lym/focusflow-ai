'use strict';
/**
 * 文字向量（queryEmbedding / embeddingContract）。
 * - gemini：Gemini Embedding，片段以 RETRIEVAL_DOCUMENT、問題以 RETRIEVAL_QUERY 產生（不同前置說明）。
 * - local：本機特徵雜湊向量（中文單字/雙字/三字 + 英數詞），不需外部金鑰。
 * 兩者皆正規化為單位向量；向量契約（model + dims）不一致的片段不得互相比對。
 */
const config = require('../config');
const { textFeatures } = require('../utils/text');
const { normalize } = require('../utils/vectorSimilarity');
const gemini = require('./gemini.client');

const WEIGHTS = { u: 0.35, b: 1.0, t: 0.6, w: 1.0, g: 0.35 };

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function localEmbed(text) {
  const dims = config.ai.localEmbeddingDims;
  const tf = new Map();
  for (const [kind, f] of textFeatures(text)) {
    const key = `${kind}:${f}`;
    tf.set(key, (tf.get(key) || 0) + 1);
  }
  const v = new Array(dims).fill(0);
  for (const [key, count] of tf) {
    const h = fnv1a(key);
    const idx = h % dims;
    const sign = (h >>> 31) & 1 ? -1 : 1;
    const w = WEIGHTS[key[0]] * (1 + Math.log(count));
    v[idx] += sign * w;
  }
  return normalize(v).map((x) => Math.round(x * 1e6) / 1e6);
}

function contract() {
  return config.ai.useGeminiEmbedding
    ? { provider: 'gemini', model: config.ai.geminiEmbeddingModel, dims: config.ai.geminiEmbeddingDims }
    : { provider: 'local', model: 'focusflow-local-hash-v1', dims: config.ai.localEmbeddingDims };
}

async function embedDocuments(texts) {
  if (config.ai.useGeminiEmbedding) {
    const vecs = await gemini.embed(texts, 'RETRIEVAL_DOCUMENT');
    return vecs.map(normalize);
  }
  return texts.map(localEmbed);
}

async function embedQuery(text) {
  if (config.ai.useGeminiEmbedding) {
    const [v] = await gemini.embed([text], 'RETRIEVAL_QUERY');
    return normalize(v);
  }
  return localEmbed(text);
}

function matchesContract(doc) {
  const c = contract();
  return doc && doc.embeddingModel === c.model && doc.embeddingDims === c.dims;
}

module.exports = { embedDocuments, embedQuery, contract, matchesContract, localEmbed };
