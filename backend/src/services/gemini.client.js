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
      // 額度要等更久才恢復時，短時間重試只會再失敗並多耗次數
      if (err.dailyQuota || err.retryAfterMs > RETRY_DELAYS_MS[attempt]) throw err;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/** 429 的細節：要等多久、是不是每日額度；並換成使用者看得懂的訊息 */
function quotaError(json) {
  const details = json?.error?.details || [];
  const retryDelay = details.map((d) => d.retryDelay).find(Boolean) || String(json?.error?.message || '').match(/retry in ([\d.]+s)/i)?.[1];
  const retryAfterMs = retryDelay ? Math.round(parseFloat(retryDelay) * 1000) || null : null;
  const dailyQuota = details.some((d) => (d.violations || []).some((v) => /PerDay/i.test(v.quotaId || '')));
  let message = 'AI 服務的每分鐘次數已達上限，請稍後再試';
  if (dailyQuota) message = 'AI 服務今日的免費額度已用完，請明天再試或改用付費額度';
  else if (retryAfterMs) message = `AI 服務的每分鐘次數已達上限，請約 ${Math.ceil(retryAfterMs / 1000)} 秒後再試`;
  return Object.assign(new AppError(502, 'AI_QUOTA_EXCEEDED', message), { httpStatus: 429, retryAfterMs, dailyQuota });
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
    if (res.status === 429) throw quotaError(json);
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
