'use strict';
/**
 * 網頁多輪對話（FR-13）：建立或續用對話、送出問題、查看歷史訊息、失敗訊息重試。
 * 4xx 前置拒絕（字數、額度、權限）不寫入訊息；provider/系統錯誤時保存失敗的使用者訊息供重試。
 */
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E, AppError } = require('../utils/errors');
const { truncate } = require('../utils/text');
const access = require('./courseAccess.service');
const qa = require('./qa.service');

function getOwnConversation(user, conversationId) {
  if (!isValidId(conversationId)) throw E.badRequest('INVALID_ID', '對話識別碼格式錯誤');
  const conv = getDb().conversations.findById(conversationId);
  if (!conv || conv.userId !== user._id) throw E.notFound('CONVERSATION_NOT_FOUND', '找不到對話');
  access.assertCanReadCourse(user, conv.courseId);
  return conv;
}

function create(user, courseId) {
  access.assertCanReadCourse(user, courseId);
  return getDb().conversations.insert({ courseId, userId: user._id, title: '新對話', messageCount: 0 });
}

function list(user, courseId) {
  access.assertCanReadCourse(user, courseId);
  return getDb().conversations.find((c) => c.userId === user._id && c.courseId === courseId && c.messageCount > 0, { sort: { updatedAt: -1 }, limit: 20 });
}

function presentMessage(m) {
  return { ...m, sources: m.role === 'assistant' ? qa.presentSources(m.sources) : undefined };
}

function messages(user, conversationId) {
  const conv = getOwnConversation(user, conversationId);
  const msgs = getDb().messages.find({ conversationId }, { sort: { createdAt: 1, seq: 1 } }).map(presentMessage);
  return { conversation: conv, messages: msgs, quota: qa.quotaInfo(user) };
}

function historyFor(conversationId, beforeSeq = Infinity) {
  const msgs = getDb().messages.find((m) => m.conversationId === conversationId && m.status === 'done' && m.seq < beforeSeq, { sort: { seq: 1 } });
  return msgs.slice(-config.qa.maxConversationTurns * 2).map((m) => ({ role: m.role, content: m.content }));
}

function nextSeq(conversationId) {
  const last = getDb().messages.findOne({ conversationId }, { sort: { seq: -1 } });
  return last ? last.seq + 1 : 1;
}

async function runAsk(user, conv, userMsg) {
  const db = getDb();
  try {
    const r = await qa.ask(user, { courseId: conv.courseId, question: userMsg.content, history: historyFor(conv._id, userMsg.seq), channel: 'web', conversationId: conv._id });
    const done = db.messages.update(userMsg._id, { status: 'done', error: null, questionId: r.questionId });
    const reply = db.messages.insert({
      conversationId: conv._id, role: 'assistant', content: r.answer, status: 'done', seq: nextSeq(conv._id),
      questionStatus: r.status, faqHit: r.faqHit, sources: r.sources, trace: r.trace, replyTo: userMsg._id, questionId: r.questionId,
    });
    db.conversations.update(conv._id, (d) => { d.messageCount = db.messages.count({ conversationId: conv._id }); });
    return { userMessage: presentMessage(done), assistantMessage: presentMessage(reply), quota: r.quota };
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      // 前置拒絕：若是新訊息則撤回，保持「4xx 不寫入」
      if (userMsg.status === 'pending') db.messages.delete(userMsg._id);
      else db.messages.update(userMsg._id, { status: 'failed', error: err.message });
      throw err;
    }
    const failed = db.messages.update(userMsg._id, { status: 'failed', error: err.message || '暫時無法回答' });
    db.conversations.update(conv._id, (d) => { d.messageCount = db.messages.count({ conversationId: conv._id }); });
    return { userMessage: presentMessage(failed), assistantMessage: null, error: { code: err.code || 'QA_FAILED', message: err.message } };
  }
}

async function send(user, conversationId, content) {
  const conv = getOwnConversation(user, conversationId);
  qa.precheck(user, conv.courseId, content); // 4xx 先擋下，不寫入訊息
  const db = getDb();
  const q = String(content).trim();
  const userMsg = db.messages.insert({ conversationId, role: 'user', content: q, status: 'pending', seq: nextSeq(conversationId) });
  if (conv.title === '新對話') db.conversations.update(conv._id, { title: truncate(q, 24) });
  return runAsk(user, db.conversations.findById(conv._id), userMsg);
}

async function retry(user, conversationId, messageId) {
  const conv = getOwnConversation(user, conversationId);
  if (!isValidId(messageId)) throw E.badRequest('INVALID_ID', '訊息識別碼格式錯誤');
  const msg = getDb().messages.findById(messageId);
  if (!msg || msg.conversationId !== conversationId || msg.role !== 'user') throw E.notFound('MESSAGE_NOT_FOUND', '找不到訊息');
  if (msg.status !== 'failed') throw E.conflict('MESSAGE_NOT_FAILED', '只有失敗的訊息可以重試');
  qa.precheck(user, conv.courseId, msg.content);
  const pending = getDb().messages.update(messageId, { status: 'retrying', error: null });
  return runAsk(user, conv, pending);
}

module.exports = { create, list, messages, send, retry };
