'use strict';
/**
 * LINE Bot（UC-05、FR-17、圖 7-4-5）：
 * 一次性綁定碼（10 分鐘）、課程 QR（詢問助教）、「切換課程」選單（最多 4 門）、
 * 選課檢查（有效修課 + 已發布 + 有影片）、提問沿用網頁問答規則並帶入最近 8 則對話脈絡。
 * 有 LINE_CHANNEL_ACCESS_TOKEN 時以 Messaging API 回覆；否則寫入開發用 outbox（LINE 模擬器讀取）。
 */
const crypto = require('node:crypto');
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E, AppError } = require('../utils/errors');
const { formatSec } = require('../utils/time');
const { charLength } = require('../utils/text');
const access = require('./courseAccess.service');
const qa = require('./qa.service');
const { logEvent } = require('./usageLog.service');
const lineApi = require('./lineApi.service');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SWITCH_WORDS = ['切換課程', '選擇課程', '換課程', '課程列表'];
const HELP_WORDS = ['說明', '幫助', 'help', '使用說明', '?', '？'];

function genCode() {
  let s = '';
  for (let i = 0; i < 6; i += 1) s += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  return s;
}

function addFriendUrl() {
  return `https://line.me/R/ti/p/${encodeURIComponent(config.line.basicId)}`;
}

function bindMessageText(code) {
  return `綁定 ${code}`;
}

function deepLink(text) {
  return `https://line.me/R/oaMessage/${encodeURIComponent(config.line.basicId)}/?${encodeURIComponent(text)}`;
}

/** 產生一次性綁定碼（可帶課程：課程頁「詢問助教」QR） */
function issueBindToken(user, courseId = null) {
  if (user.role !== 'student') throw E.forbidden('LINE_STUDENT_ONLY', 'LINE 提問僅開放學生使用');
  if (courseId) access.assertCanReadCourse(user, courseId);
  const db = getDb();
  const now = Date.now();
  db.lineBindTokens.deleteMany((t) => t.userId === user._id && ((t.courseId || null) === (courseId || null) || new Date(t.expiresAt).getTime() < now));
  let code;
  do { code = genCode(); } while (db.lineBindTokens.findOne({ token: code }));
  const doc = db.lineBindTokens.insert({ token: code, userId: user._id, courseId: courseId || null, expiresAt: new Date(now + config.line.bindTokenTtlMin * 60000).toISOString() });
  const text = bindMessageText(code);
  return {
    token: code, expiresAt: doc.expiresAt, messageText: text, deepLink: deepLink(text), addFriendUrl: addFriendUrl(),
    basicId: config.line.basicId, courseId: courseId || null,
  };
}

function status(user) {
  const db = getDb();
  const u = db.users.findById(user._id);
  const active = u.activeCourseId ? db.courses.findById(u.activeCourseId) : null;
  return {
    bound: !!u.lineUserId,
    boundAt: u.lineBoundAt || null,
    activeCourse: active ? { _id: active._id, title: active.title } : null,
    state: u.lineConversationState || 'idle',
    basicId: config.line.basicId,
    addFriendUrl: addFriendUrl(),
    mode: config.line.accessToken ? 'live' : 'simulator',
  };
}

function unbind(user) {
  const db = getDb();
  const u = db.users.findById(user._id);
  if (!u.lineUserId) throw E.conflict('LINE_NOT_BOUND', '目前沒有綁定 LINE');
  db.users.update(u._id, { lineUserId: null, lineBoundAt: null, activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
  logEvent('line_unbind', { userId: u._id });
  return { unbound: true };
}

// ---------------- 回覆通道 ----------------
async function reply(replyToken, lineUserId, messages) {
  const msgs = messages.slice(0, 5);
  if (config.line.accessToken) {
    try {
      const res = await fetch(`${config.line.apiBase}/v2/bot/message/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.line.accessToken}` },
        body: JSON.stringify({ replyToken, messages: msgs }),
      });
      if (!res.ok) console.warn('[line] reply 失敗', res.status, await res.text().catch(() => ''));
    } catch (err) { console.warn('[line] reply 例外', err.message); }
    return;
  }
  getDb().lineOutbox.insert({ lineUserId, replyToken, messages: msgs });
}

const text = (t) => ({ type: 'text', text: String(t).slice(0, 4900) });

function courseMenu(courses) {
  return {
    type: 'template',
    altText: '請選擇要提問的課程',
    template: {
      type: 'buttons',
      title: '切換課程',
      text: '請選擇要詢問的課程（只列出有效修課且已發布的課程）',
      actions: courses.slice(0, config.line.maxCourseButtons).map((c) => ({
        type: 'postback',
        label: c.title.slice(0, 20),
        data: `action=select_course&courseId=${c._id}`,
        displayText: `選擇課程：${c.title}`,
      })),
    },
  };
}

const HELP = [
  'FocusFlow 課程助教使用方式：',
  '1. 先在網頁「LINE 提問」頁取得綁定碼並傳送「綁定 綁定碼」完成綁定',
  '2. 輸入「切換課程」選擇要詢問的課程',
  '3. 直接輸入問題（每題最多 50 字，每日提問次數與網頁合併計算）',
].join('\n');

// ---------------- 選課 ----------------
function trySelectCourse(user, courseId) {
  const db = getDb();
  const course = isValidId(courseId) ? db.courses.findById(courseId) : null;
  if (!course || !access.studentCanRead(user._id, course)) {
    db.users.update(user._id, { lineConversationState: 'idle' });
    return { ok: false, message: '你沒有此課程的存取權限（需有效修課且課程已發布）。' };
  }
  const hasVideos = access.courseVideos(course, { onlyCompleted: true }).length > 0;
  if (!hasVideos) {
    db.users.update(user._id, { lineConversationState: 'idle' });
    return { ok: false, message: `「${course.title}」目前還沒有可提問的影片，暫時無法提問。` };
  }
  db.users.update(user._id, { activeCourseId: course._id, lineConversationState: 'idle', lineHistory: [] });
  return { ok: true, course, message: `已切換至「${course.title}」，現在可以直接輸入問題。` };
}

function listSelectable(user) {
  return access.listReadableCoursesForStudent(user._id).map((x) => x.course);
}

// ---------------- 綁定 ----------------
function handleBind(lineUserId, code) {
  const db = getDb();
  const tok = db.lineBindTokens.findOne({ token: code.toUpperCase() });
  if (!tok || new Date(tok.expiresAt) < new Date()) {
    if (tok) db.lineBindTokens.delete(tok._id);
    return { messages: [text('綁定碼無效或已過期，請重新從網頁「LINE 提問」頁取得新的綁定碼。')] };
  }
  const user = db.users.findById(tok.userId);
  if (!user || !user.isActive || user.role !== 'student') {
    db.lineBindTokens.delete(tok._id);
    return { messages: [text('此綁定碼對應的帳號無法使用，請重新登入網頁取得綁定碼。')] };
  }
  // 同一 LINE 帳號原本綁定其他使用者 → 改綁至此帳號
  const previous = db.users.findOne((u) => u.lineUserId === lineUserId && u._id !== user._id);
  if (previous) db.users.update(previous._id, { lineUserId: null, lineBoundAt: null, activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
  const sameAlready = user.lineUserId === lineUserId;
  db.users.update(user._id, {
    lineUserId, lineBoundAt: sameAlready ? user.lineBoundAt : new Date().toISOString(),
    ...(sameAlready ? {} : { activeCourseId: null, lineConversationState: 'idle', lineHistory: [] }),
  });
  db.lineBindTokens.delete(tok._id);
  if (!sameAlready) logEvent('line_bind', { userId: user._id, meta: { rebound: !!previous } });
  const fresh = db.users.findById(user._id);
  const msgs = [text(sameAlready ? `你的 LINE 已綁定 FocusFlow 帳號（${fresh.name}）。` : `帳號綁定成功！歡迎 ${fresh.name} 使用 FocusFlow 課程助教。`)];
  if (tok.courseId) {
    const r = trySelectCourse(fresh, tok.courseId);
    msgs.push(text(r.message));
    if (r.ok) return { messages: msgs };
  }
  const courses = listSelectable(fresh);
  if (!courses.length) msgs.push(text('目前沒有可切換的課程，請等待授課教師將你加入修課名單。'));
  else {
    msgs.push(text('請先選擇要詢問的課程：'));
    msgs.push(courseMenu(courses));
    db.users.update(fresh._id, { lineConversationState: 'awaiting_course_selection' });
  }
  return { messages: msgs };
}

// ---------------- 回答格式 ----------------
function formatAnswer(r, courseId) {
  const parts = [r.answer];
  if (r.status === 'answered' && r.sources?.length) {
    parts.push('', '📚 參考片段：');
    r.sources.slice(0, 5).forEach((s, i) => {
      parts.push(`${i + 1}.《${s.videoTitle}》${formatSec(s.startSec)}–${formatSec(s.endSec)}`);
      if (s.youtubeLink) parts.push(`▶ ${s.youtubeLink}`);
      else parts.push(`▶ 網站觀看：${config.appBaseUrl}/student/courses/${courseId}?video=${s.videoId}&t=${Math.floor(s.startSec)}`);
    });
  }
  if (r.quota && r.quota.remaining !== null) parts.push('', `（今日剩餘提問次數：${r.quota.remaining}）`);
  return parts.join('\n');
}

async function handleQuestion(user, question) {
  const db = getDb();
  if (user.lineConversationState === 'awaiting_course_selection') {
    return [text('請先點選上方的課程按鈕完成選擇，或再次輸入「切換課程」。')];
  }
  if (!user.activeCourseId) return [text('請先輸入「切換課程」選擇要詢問的課程。')];
  const course = db.courses.findById(user.activeCourseId);
  if (!course || !access.studentCanRead(user._id, course)) {
    db.users.update(user._id, { activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
    return [text('目前選擇的課程已不在你的有效修課範圍，或課程已不是發布狀態。已清除課程選擇，請確認修課資格後輸入「切換課程」。')];
  }
  if (charLength(question) > config.qa.maxQuestionLength) return [text(`問題最多 ${config.qa.maxQuestionLength} 個字，請精簡後再問一次。`)];
  try {
    const history = (user.lineHistory || []).slice(-8);
    const r = await qa.ask(user, { courseId: course._id, question, history, channel: 'line' });
    if (r.status === 'answered') {
      const hist = [...(user.lineHistory || []), { role: 'user', content: question }, { role: 'assistant', content: r.answer }].slice(-8);
      db.users.update(user._id, { lineHistory: hist });
    }
    return [text(formatAnswer(r, course._id))];
  } catch (err) {
    if (err instanceof AppError) {
      if (err.code === 'COURSE_ACCESS_DENIED') {
        db.users.update(user._id, { activeCourseId: null, lineConversationState: 'idle', lineHistory: [] });
        return [text('目前選擇的課程已不在你的有效修課範圍，請確認修課資格後輸入「切換課程」。')];
      }
      if (err.status < 500) return [text(err.message)];
    }
    return [text('暫時無法回答，請稍後再試。若需查看影片時間點，請回網站課程頁。')];
  }
}

// ---------------- Webhook 事件處理 ----------------
function parsePostback(data) {
  return Object.fromEntries(new URLSearchParams(String(data || '')));
}

async function handleEvent(ev) {
  const lineUserId = ev.source?.userId;
  if (!lineUserId || !ev.replyToken) return;
  const db = getDb();
  const user = db.users.findOne({ lineUserId });

  if (ev.type === 'follow') {
    await reply(ev.replyToken, lineUserId, [text(`歡迎加入 FocusFlow 課程助教！\n\n${HELP}`)]);
    return;
  }
  if (ev.type === 'postback') {
    const p = parsePostback(ev.postback?.data);
    if (!user) { await reply(ev.replyToken, lineUserId, [text('請先完成帳號綁定。')]); return; }
    if (p.action === 'select_course') {
      const r = trySelectCourse(user, p.courseId);
      await reply(ev.replyToken, lineUserId, [text(r.message)]);
    }
    return;
  }
  if (ev.type !== 'message' || ev.message?.type !== 'text') {
    if (ev.type === 'message') await reply(ev.replyToken, lineUserId, [text('目前只支援文字提問喔！')]);
    return;
  }
  const msg = String(ev.message.text || '').trim();
  const bind = msg.match(/^(?:綁定|bind)?\s*[:：]?\s*([A-Za-z0-9]{6})$/i);
  if (bind && (/^(綁定|bind)/i.test(msg) || /^[A-Z0-9]{6}$/.test(msg))) {
    const r = handleBind(lineUserId, bind[1]);
    await reply(ev.replyToken, lineUserId, r.messages);
    return;
  }
  if (HELP_WORDS.includes(msg.toLowerCase())) { await reply(ev.replyToken, lineUserId, [text(HELP)]); return; }
  if (!user || !user.isActive) {
    await reply(ev.replyToken, lineUserId, [text('你的 LINE 尚未綁定 FocusFlow 帳號。請到網頁「LINE 提問」頁取得綁定碼，並傳送「綁定 綁定碼」。')]);
    return;
  }
  if (SWITCH_WORDS.includes(msg)) {
    const courses = listSelectable(user);
    if (!courses.length) {
      db.users.update(user._id, { lineConversationState: 'idle' });
      await reply(ev.replyToken, lineUserId, [text('目前沒有可切換的課程。')]);
      return;
    }
    db.users.update(user._id, { lineConversationState: 'awaiting_course_selection' });
    await reply(ev.replyToken, lineUserId, [courseMenu(courses)]);
    return;
  }
  // 產生回答需要幾秒：先讓使用者看到「輸入中」動畫（只有真的 LINE Bot 會送）
  if (user.activeCourseId && user.lineConversationState !== 'awaiting_course_selection') await lineApi.startLoading(lineUserId);
  const answer = await handleQuestion(db.users.findById(user._id), msg);
  await reply(ev.replyToken, lineUserId, answer);
}

async function handleWebhook(body) {
  const events = Array.isArray(body?.events) ? body.events : [];
  for (const ev of events) {
    try { await handleEvent(ev); } catch (err) { console.warn('[line] 事件處理失敗', err.message); }
  }
  return events.length;
}

module.exports = { issueBindToken, status, unbind, handleWebhook, handleEvent, addFriendUrl, deepLink };
