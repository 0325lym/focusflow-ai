'use strict';
/**
 * Google Gemini REST adapter（外部整合 adapter）。
 * 只在設定 GEMINI_API_KEY 時使用；錯誤一律轉為 AI_PROVIDER_ERROR，不外洩金鑰。
 */
const config = require('../config');
const { AppError } = require('../utils/errors');

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

// 429（每分鐘額度）與 5xx（服務忙碌）通常是暫時的，稍候重試；其他錯誤直接回報
const RETRY_STATUS = new Set([429, 500, 503]);
const RETRY_DELAYS_MS = [1500, 4000];

async function call(path, body) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await callOnce(path, body);
    } catch (err) {
      if (!RETRY_STATUS.has(err.httpStatus) || attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

async function callOnce(path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.ai.requestTimeoutMs);
  try {
    const res = await fetch(`${BASE}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.ai.geminiApiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.error?.message || `HTTP ${res.status}`;
      const e = new AppError(502, 'AI_PROVIDER_ERROR', `AI 服務呼叫失敗：${msg.slice(0, 200)}`);
      e.httpStatus = res.status;
      throw e;
    }
    return json;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(502, 'AI_PROVIDER_ERROR', err.name === 'AbortError' ? 'AI 服務逾時' : `AI 服務連線失敗：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function embed(texts, taskType) {
  const model = config.ai.geminiEmbeddingModel;
  const requests = texts.map((t) => ({
    model: `models/${model}`,
    content: { parts: [{ text: t }] },
    taskType,
    outputDimensionality: config.ai.geminiEmbeddingDims,
  }));
  const out = [];
  for (let i = 0; i < requests.length; i += 100) {
    const json = await call(`models/${model}:batchEmbedContents`, { requests: requests.slice(i, i + 100) });
    for (const e of json.embeddings || []) out.push(e.values);
  }
  if (out.length !== texts.length) throw new AppError(502, 'AI_PROVIDER_ERROR', 'Embedding 回傳筆數不符');
  return out;
}

async function generate({ system, prompt, json = false, temperature = 0.3, parts }) {
  const model = config.ai.geminiAnswerModel;
  const body = {
    contents: [{ role: 'user', parts: parts || [{ text: prompt }] }],
    generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const res = await call(`models/${model}:generateContent`, body);
  const text = (res.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  const usage = res.usageMetadata || {};
  return { text, tokens: (usage.promptTokenCount || 0) + (usage.candidatesTokenCount || 0) };
}

module.exports = { embed, generate };
