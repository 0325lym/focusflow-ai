'use strict';
/** 文字處理：問題正規化、編碼損毀偵測、關鍵詞擷取（本機 embedding 與模板回答共用） */

const CJK = /[㐀-鿿豈-﫿]/;
const CJK_RUN = /[㐀-鿿豈-﫿]+/g;
const LATIN_WORD = /[a-z0-9][a-z0-9+#.\-]*/g;

function normalizeQuestion(q) {
  return String(q || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

/** 疑似非 UTF-8 / 亂碼輸入（手冊 E2：疑似非 UTF-8 編碼） */
function looksMojibake(s) {
  const str = String(s || '');
  if (str.includes('�')) return true;
  if (/[\u0080-\u009f]/.test(str)) return true;
  // 常見 UTF-8 被當成 Latin-1/CP1252 解讀的樣式
  if (/(Ã.|â€|Â.|ï»¿)/.test(str)) return true;
  // Big5/UTF-8 混用時常出現的私用區字元
  if (/[-]/.test(str)) return true;
  return false;
}

// 中文常見虛詞與提問用語：不作為關鍵詞
const STOP_BIGRAMS = new Set([
  '什麼', '怎麼', '如何', '為何', '為什', '是什', '麼是', '請問', '可以', '一個', '這個', '那個', '我們', '你們', '他們',
  '它們', '老師', '課程', '影片', '有沒', '沒有', '是不', '不是', '哪裡', '哪些', '甚麼', '一下', '一些', '時候', '的時',
  '麼意', '意思', '是否', '還是', '以及', '因為', '所以', '如果', '就是', '然後', '這樣', '那麼', '什麽', '吗', '說明',
  '介紹', '差別', '差異', '關係', '和的', '與的', '中的', '的是', '是在', '在哪', '提到', '講到', '有什', '麼關', '麼差',
  '這些', '那些', '要注', '注意', '一樣', '不同', '之間', '以上', '以下', '進行', '可能', '需要', '應該', '怎樣', '如何',
  '講的', '說的', '的話', '一點', '有關', '關於', '相關', '問題', '請教', '解釋', '舉例', '例子',
]);
const STOP_CHARS = new Set('的了是在和與及或嗎呢吧啊呀喔哦嘛也都很就還又再而且但並把被讓給對從向於以之其這那哪誰何為麼什怎樣些個種位中上下裡內外我你他她它您們有沒不無要會能可得到說講問請一用做'.split(''));
// 句中的功能字：切開詞組再取雙字詞，避免產生「覺是」「是過」這類跨詞雜訊
const SPLIT_CHARS = /[的了是嗎呢吧啊呀喔哦嘛和與及或跟]/;
// 提問用語整段視為分隔（先移除再取雙字詞），避免產生「用什」「麼方」「糊有」這類跨詞雜訊
const STOP_PHRASES = /(在做什麼|有什麼用|是做什麼|用什麼|有什麼|做什麼|是什麼|為什麼|什麼|甚麼|什麽|怎麼樣|怎麼|怎樣|如何|差在哪裡?|哪裡|哪些|哪個|請問|是否|能不能|可不可以|可以|有沒有|是不是)/g;
const LATIN_STOP = new Set(['the', 'a', 'an', 'is', 'are', 'of', 'to', 'in', 'and', 'or', 'what', 'how', 'why', 'does', 'do', 'it', 'this', 'that', 'with', 'for', 'on', 'be']);

/** 取出文字特徵：中文單字、雙字、英數單字（含 3-gram） */
function textFeatures(text) {
  const t = String(text || '').normalize('NFKC').toLowerCase();
  const feats = [];
  for (const run of t.match(CJK_RUN) || []) {
    const chars = [...run];
    for (let i = 0; i < chars.length; i += 1) {
      feats.push(['u', chars[i]]);
      if (i + 1 < chars.length) feats.push(['b', chars[i] + chars[i + 1]]);
      if (i + 2 < chars.length) feats.push(['t', chars[i] + chars[i + 1] + chars[i + 2]]);
    }
  }
  for (const w of t.match(LATIN_WORD) || []) {
    if (LATIN_STOP.has(w)) continue;
    feats.push(['w', w]);
    if (w.length > 4) for (let i = 0; i + 3 <= w.length; i += 1) feats.push(['g', w.slice(i, i + 3)]);
  }
  return feats;
}

/** 問題的關鍵詞（雙字詞與英數詞），用於判斷片段是否真的談到問題主題 */
function keyTerms(question) {
  const t = String(question || '').normalize('NFKC').toLowerCase();
  const terms = new Set();
  const singles = [];
  const runs = (t.match(CJK_RUN) || []).flatMap((r) => r.replace(STOP_PHRASES, ' ').split(/\s+/)).flatMap((r) => r.split(SPLIT_CHARS)).filter(Boolean);
  for (const run of runs) {
    const chars = [...run];
    if (chars.length === 1) { if (!STOP_CHARS.has(chars[0])) singles.push(chars[0]); continue; }
    for (let i = 0; i + 1 < chars.length; i += 1) {
      const bg = chars[i] + chars[i + 1];
      if (STOP_BIGRAMS.has(bg)) continue;
      if (STOP_CHARS.has(chars[i]) && STOP_CHARS.has(chars[i + 1])) continue;
      terms.add(bg);
    }
  }
  for (const w of t.match(LATIN_WORD) || []) if (!LATIN_STOP.has(w) && w.length > 1) terms.add(w);
  // 落單的單字（如「怎麼設」剩下的「設」）太常見，只有在問題沒有其他關鍵詞時才使用（如「什麼是熵」）
  if (!terms.size) for (const ch of singles) terms.add(ch);
  return [...terms];
}

function termOverlap(terms, text) {
  const t = String(text || '').normalize('NFKC').toLowerCase();
  let hit = 0;
  for (const term of terms) if (t.includes(term)) hit += 1;
  return hit;
}

function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[。！？!?；;])\s*|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const hasCjk = (s) => CJK.test(String(s || ''));

// 常見簡體字（繁體檢查用；出現即視為非繁體）
const SIMPLIFIED_CHARS = '这们说时会为对发后问题过还没现实际经来进开关点样种动应该学习视频与从让给们个吗么习处见认识观讲话钟头间边张图书';
function containsSimplified(s) {
  const str = String(s || '');
  for (const ch of SIMPLIFIED_CHARS) if (str.includes(ch)) return true;
  return false;
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim()) && email.length <= 254;
}

const normEmail = (e) => String(e || '').trim().toLowerCase();

const truncate = (s, n) => {
  const chars = [...String(s || '')];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : chars.join('');
};

const charLength = (s) => [...String(s || '')].length;

module.exports = {
  normalizeQuestion, looksMojibake, textFeatures, keyTerms, termOverlap, splitSentences, hasCjk,
  containsSimplified, isValidEmail, normEmail, truncate, charLength,
};
