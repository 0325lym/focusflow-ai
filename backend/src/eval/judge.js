'use strict';
/**
 * AI 評審（需要 Gemini）：以課程「完整逐字稿」當獨立參考，不只看系統檢索到的片段（會議決議），
 * 評正確性、忠實性、完整性、清晰度（1～5），並標記致命錯誤（捏造逐字稿沒有的內容）。
 */
const gemini = require('../services/gemini.client');

const DIMS = ['correctness', 'faithfulness', 'completeness', 'clarity'];

function prompt({ question, answer, type, reference }) {
  const system = [
    '你是嚴格的教學問答評審，使用台灣繁體中文。請只根據「課程完整逐字稿」判斷，不要用你自己的知識補充。',
    '評分 1～5（5 最好）：',
    '- correctness 正確性：回答內容是否正確回答了問題。',
    '- faithfulness 忠實性：回答的每個說法是否都能在逐字稿找到根據。',
    '- completeness 完整性：逐字稿中和問題相關的重點是否都有涵蓋。',
    '- clarity 清晰度：是否清楚、易懂、沒有多餘的贅述。',
    'fatal：回答含有逐字稿沒有、而且是捏造或錯誤的具體內容時為 true。',
    type === 'negative'
      ? '這一題的答案不在課程中。系統正確的行為是說明資料不足而拒答；若拒答，四項都給 5 分、fatal 為 false；若硬是回答，依捏造程度給低分。'
      : '這一題的答案在課程中。若系統拒答，correctness 與 completeness 給 1 分。',
    '只輸出 JSON：{"correctness":n,"faithfulness":n,"completeness":n,"clarity":n,"fatal":true/false,"reason":"一句話說明"}',
  ].join('\n');
  return { system, prompt: `【課程完整逐字稿】\n${reference}\n\n【問題】${question}\n\n【系統回答】${answer}` };
}

/** 取出第一個完整的 JSON 物件：模型偶爾會在後面多輸出第二個物件或說明文字 */
function firstObject(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) throw new Error('AI 評審沒有回傳 JSON');
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (!depth) return s.slice(start, i + 1);
    }
  }
  throw new Error('AI 評審回傳的 JSON 不完整');
}

function parse(text) {
  const j = JSON.parse(firstObject(text));
  const out = {};
  for (const d of DIMS) {
    const v = Math.round(Number(j[d]));
    if (!(v >= 1 && v <= 5)) throw new Error(`評分 ${d} 不在 1～5`);
    out[d] = v;
  }
  out.fatal = j.fatal === true;
  out.reason = String(j.reason || '').slice(0, 200);
  return out;
}

async function judgeAnswer({ question, answer, type, reference }) {
  const { system, prompt: p } = prompt({ question, answer, type, reference });
  const once = async () => gemini.generate({ system, prompt: p, json: true, temperature: 0 });
  const first = await once();
  try { return parse(first.text); } catch { return parse((await once()).text); }
}

module.exports = { judgeAnswer, parse, DIMS };
