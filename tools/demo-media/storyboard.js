'use strict';
/**
 * 動畫分鏡：每個片段一幕，選一種版型並寫出畫面文字；每個元素綁定一句旁白，講到那句時才出現。
 * 有 Gemini 時由 Gemini 撰寫；格式不符或失敗時改用簡單的條列版。
 * 畫面文字只能來自該幕的旁白內容（不另外補充教材外的知識）。
 */
const LAYOUTS = ['bullets', 'compare', 'flow', 'code', 'definition'];
const LIMIT = { title: 16, label: 10, text: 30, codeLines: 7, codeWidth: 46 };

/** 依字寬截斷：中文算 1、英數與符號算 0.55 */
const cut = (s, n) => {
  const chars = [...String(s || '').replace(/\s+/g, ' ').trim()];
  const w = (ch) => (/[\u2e80-\uffff]/.test(ch) ? 1 : 0.55);
  let total = 0;
  for (let i = 0; i < chars.length; i += 1) {
    total += w(chars[i]);
    if (total > n) return `${chars.slice(0, i).join('').replace(/\s+$/, '')}…`;
  }
  return chars.join('');
};

/** 中文取相鄰兩字、英文取整個單字，用來比對畫面文字和旁白句子 */
function grams(s) {
  const t = String(s || '').toLowerCase();
  const out = new Set(t.match(/[a-z0-9_.]+/g) || []);
  const han = t.replace(/[^\u4e00-\u9fff]/g, ' ').split(/\s+/).filter(Boolean);
  for (const run of han) for (let i = 0; i < run.length - 1; i += 1) out.add(run.slice(i, i + 2));
  return out;
}
function overlap(a, b) {
  if (!a.size) return 0;
  let n = 0;
  for (const g of a) if (b.has(g)) n += 1;
  return n / a.size;
}

/**
 * 校正每個元素的 at（出現時機）：模型給的句子編號常常對不上，
 * 改用文字重疊找出最像的那一句；模型的編號只有在差不多一樣像時才保留。
 */
function fixAt(items, range, sentences) {
  const span = range.last - range.first + 1;
  return items.map((it, i) => {
    const g = grams(`${it.label} ${it.text}`);
    let best = range.first;
    let bestScore = -1;
    const score = {};
    for (let s = range.first; s <= range.last; s += 1) {
      score[s] = sentences ? overlap(g, grams(sentences[s])) : 0;
      if (score[s] > bestScore) { bestScore = score[s]; best = s; }
    }
    const at = Number(it.at);
    const given = Number.isInteger(at) && at >= range.first && at <= range.last ? at : null;
    let chosen;
    if (bestScore > 0.15) chosen = given !== null && score[given] >= bestScore * 0.75 ? given : best;
    else chosen = given !== null ? given : range.first + Math.min(span - 1, Math.floor((i * span) / Math.max(1, items.length)));
    return { ...it, at: chosen };
  }).sort((a, b) => a.at - b.at);
}

function cleanScene(raw, range, fallbackTitle, sentences) {
  const layout = LAYOUTS.includes(raw?.layout) ? raw.layout : 'bullets';
  let items = (Array.isArray(raw?.items) ? raw.items : [])
    .map((it) => ({ at: it?.at, label: cut(it?.label, LIMIT.label), text: cut(it?.text, LIMIT.text) }))
    .filter((it) => it.label || it.text);
  const max = { bullets: 5, compare: 3, flow: 4, code: 3, definition: 3 }[layout];
  items = fixAt(items.slice(0, max), range, sentences);
  let code = '';
  if (layout === 'code') {
    code = String(raw?.code || '').replace(/```\w*/g, '').split('\n')
      .map((l) => l.replace(/\s+$/, '')).filter((l, i, a) => l || (i > 0 && i < a.length - 1))
      .slice(0, LIMIT.codeLines).map((l) => (l.length > LIMIT.codeWidth ? l.slice(0, LIMIT.codeWidth) : l)).join('\n');
  }
  const minItems = { bullets: 2, compare: 2, flow: 3, code: 0, definition: 1 }[layout];
  if (items.length < minItems || (layout === 'code' && !code)) return null;
  return { layout, title: cut(raw?.title, LIMIT.title) || fallbackTitle, items, code, first: range.first, last: range.last };
}

function fallbackScene(sentences, range, title) {
  const picks = [];
  for (let i = range.first; i <= range.last && picks.length < 3; i += 1) {
    if (/^(各位同學|今天|這一講|最後一講|歡迎|上一講|下一講|今天要)/.test(sentences[i]) && range.last > range.first) continue;
    picks.push({ at: i, label: '', text: cut(sentences[i], LIMIT.text) });
  }
  if (!picks.length) picks.push({ at: range.first, label: '', text: cut(sentences[range.first], LIMIT.text) });
  return { layout: 'bullets', title, items: picks, code: '', first: range.first, last: range.last };
}

function prompt({ courseTitle, videoTitle, sentences, ranges }) {
  const system = [
    '你是教學動畫的分鏡設計師，替一支課程講解影片設計每一幕的畫面文字，使用台灣繁體中文。',
    '影片旁白已固定，每句前面的 [數字] 是句子編號。每一幕對應一段旁白。',
    '規則：',
    `1. 依序為每一幕輸出一個物件，共 ${ranges.length} 幕，不可多也不可少。`,
    '2. layout 只能是：bullets（2～5 個重點卡片）、compare（2～3 欄並列比較）、flow（3～4 個有先後順序的步驟，中間會畫箭頭）、code（一段 Python 程式碼加 0～3 個註解）、definition（第一個元素是名詞與定義，可再加 1～2 個補充）。',
    '   選版型：在比較兩三種東西的差異用 compare；只有「真的有先後順序」的步驟或流程才用 flow（並列的種類不是流程）；講到程式函式用 code；在解釋一個名詞用 definition；其他用 bullets。整支影片不要全部用同一種版型。',
    '   每一句有實質內容的旁白都要有對應的元素（開場白、轉場句可以略過），元素依講到的順序排列，畫面才不會在講解時空白。',
    `3. title 不超過 ${LIMIT.title} 字；每個 item 有 label（不超過 ${LIMIT.label} 字，可空白）與 text（不超過 ${LIMIT.text} 字），以及 at（這個元素對應的句子編號，必須在該幕的句子範圍內，講到那句時元素才會出現，請對準內容真正被講到的那一句）。`,
    `4. code 版型的 code 欄位放 ${LIMIT.codeLines} 行以內、每行 ${LIMIT.codeWidth} 字元以內的 Python，只能使用旁白提到的函式與參數。其他版型 code 留空字串。`,
    '5. 畫面文字只能來自該幕的旁白內容，不可加入旁白沒有說的知識。',
    '6. 只輸出 JSON：{"scenes":[{"layout","title","items":[{"at","label","text"}],"code"}]}，不要 Markdown。',
  ].join('\n');
  const body = ranges.map((r, i) => {
    const lines = [];
    for (let s = r.first; s <= r.last; s += 1) lines.push(`[${s}] ${sentences[s]}`);
    return `第 ${i + 1} 幕（句子 ${r.first}～${r.last}）：\n${lines.join('\n')}`;
  }).join('\n\n');
  return { system, prompt: `課程：${courseTitle}\n影片：${videoTitle}\n\n${body}` };
}

/**
 * @param {{courseTitle:string, videoTitle:string, sentences:string[], ranges:{first:number,last:number}[], generate?:Function, model?:string}} p
 * generate 為 Gemini 呼叫（gemini.client 的 generate）；未提供時直接用條列版
 */
async function buildStoryboard({ courseTitle, videoTitle, sentences, ranges, generate, model }) {
  const shortTitle = videoTitle.split('：').pop();
  for (let attempt = 1; generate && attempt <= 3; attempt += 1) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 4000 * attempt));
    try {
      const { system, prompt: p } = prompt({ courseTitle, videoTitle, sentences, ranges });
      const { text } = await generate({ system, prompt: p, json: true, temperature: 0.4 });
      const body = String(text || '').replace(/```(?:json)?/gi, '');
      const parsed = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1));
      const scenes = (parsed.scenes || []).map((s, i) => (ranges[i] ? cleanScene(s, ranges[i], shortTitle, sentences) : null));
      if (scenes.length === ranges.length && scenes.every(Boolean)) return { source: `gemini:${model || 'unknown'}`, scenes };
      const bad = scenes.length !== ranges.length ? `幕數 ${scenes.length}≠${ranges.length}` : `第 ${scenes.findIndex((s) => !s) + 1} 幕格式不符`;
      console.warn(`[storyboard] ${videoTitle}：第 ${attempt} 次 ${bad}`);
      if (attempt === 3 && scenes.length === ranges.length) {
        return { source: `gemini:${model || 'unknown'}+fallback`, scenes: scenes.map((s, i) => s || fallbackScene(sentences, ranges[i], shortTitle)) };
      }
    } catch (err) {
      console.warn(`[storyboard] ${videoTitle}：Gemini 失敗（第 ${attempt} 次：${err.message}）`);
    }
  }
  return { source: 'fallback', scenes: ranges.map((r, i) => fallbackScene(sentences, r, i === 0 ? shortTitle : `${shortTitle}（${i + 1}）`)) };
}

module.exports = { buildStoryboard, cleanScene, LAYOUTS, LIMIT };
