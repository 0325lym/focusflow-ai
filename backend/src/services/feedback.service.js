'use strict';
/**
 * 問題回報（FR-23）：學生與教師提交（類別、影響程度、描述，最多 3 張截圖，每張 10 MiB）；
 * 管理員查看、篩選並更新處理狀態（待處理、處理中、已解決、已結案）與備註。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { sniffImage } = require('../utils/media');
const { charLength } = require('../utils/text');
const { dirs } = require('../middleware/upload.middleware');

const CATEGORIES = {
  account: '登入／帳號', course_video: '課程或影片', qa: 'AI 問答', line: 'LINE Bot', shorts: '教學短片', ui: '畫面操作', other: '其他',
};
const SEVERITIES = { low: '輕微', medium: '中等', high: '嚴重', critical: '無法使用' };
const STATUSES = { open: '待處理', in_progress: '處理中', resolved: '已解決', closed: '已結案' };

function create(user, { category, severity, description, page }, files = []) {
  if (!['student', 'teacher'].includes(user.role)) throw E.forbidden('FEEDBACK_ROLE_FORBIDDEN', '管理員不提交問題回報');
  if (!CATEGORIES[category]) throw E.badRequest('FEEDBACK_CATEGORY_INVALID', '請選擇回報類型');
  if (!SEVERITIES[severity]) throw E.badRequest('FEEDBACK_SEVERITY_INVALID', '請選擇影響程度');
  const desc = String(description || '').trim();
  if (!desc) throw E.badRequest('FEEDBACK_DESCRIPTION_REQUIRED', '請描述遇到的狀況');
  if (charLength(desc) > 2000) throw E.badRequest('FEEDBACK_DESCRIPTION_TOO_LONG', '描述最多 2000 字');
  if (files.length > config.upload.feedbackMaxFiles) throw E.badRequest('FEEDBACK_TOO_MANY_FILES', '截圖最多 3 張');
  const checked = files.map((f) => {
    if (f.size > config.upload.feedbackMaxBytes) throw E.badRequest('FEEDBACK_FILE_TOO_LARGE', '單張截圖不可超過 10 MiB');
    const mime = sniffImage(f.buffer);
    if (!mime) throw E.badRequest('FEEDBACK_FILE_FORMAT_INVALID', '截圖只接受 JPEG、PNG 或 WebP');
    return { f, mime };
  });
  const db = getDb();
  const fb = db.feedbacks.insert({
    userId: user._id, role: user.role, category, severity, description: desc, page: String(page || '').slice(0, 200),
    attachments: [], status: 'open', adminNote: '', handledBy: null, handledAt: null,
  });
  const attachments = checked.map(({ f, mime }) => {
    const name = `${fb._id}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(path.join(dirs.feedback, name), f.buffer);
    const att = db.feedbackAttachments.insert({ feedbackId: fb._id, userId: user._id, mime, size: f.size, storedName: name, originalName: f.originalname });
    return { _id: att._id, mime, size: f.size, originalName: f.originalname };
  });
  return db.feedbacks.update(fb._id, { attachments });
}

function list(user, { category, severity, status } = {}) {
  const db = getDb();
  return db.feedbacks.find((f) => (!category || f.category === category) && (!severity || f.severity === severity) && (!status || f.status === status), { sort: { createdAt: -1 } })
    .map((f) => {
      const u = db.users.findById(f.userId);
      return { ...f, userName: u?.name || '（已刪除）', userEmail: u?.email || '', handledByName: f.handledBy ? db.users.findById(f.handledBy)?.name || null : null };
    });
}

function mine(user) {
  return getDb().feedbacks.find({ userId: user._id }, { sort: { createdAt: -1 }, limit: 20 });
}

function update(admin, id, { status, adminNote }) {
  if (!isValidId(id)) throw E.badRequest('INVALID_ID', '回報識別碼格式錯誤');
  const db = getDb();
  const fb = db.feedbacks.findById(id);
  if (!fb) throw E.notFound('FEEDBACK_NOT_FOUND', '找不到問題回報');
  const patch = { handledBy: admin._id, handledAt: new Date().toISOString() };
  if (status !== undefined) {
    if (!STATUSES[status]) throw E.badRequest('FEEDBACK_STATUS_INVALID', '處理狀態不在允許範圍');
    patch.status = status;
  }
  if (adminNote !== undefined) patch.adminNote = String(adminNote).slice(0, 1000);
  return db.feedbacks.update(id, patch);
}

function readAttachment(user, attachmentId) {
  if (!isValidId(attachmentId)) throw E.badRequest('INVALID_ID', '附件識別碼格式錯誤');
  const att = getDb().feedbackAttachments.findById(attachmentId);
  if (!att) throw E.notFound('ATTACHMENT_NOT_FOUND', '找不到附件');
  if (user.role !== 'admin' && att.userId !== user._id) throw E.forbidden('ATTACHMENT_FORBIDDEN', '沒有此附件的讀取權');
  const p = path.join(dirs.feedback, att.storedName);
  if (!fs.existsSync(p)) throw E.notFound('ATTACHMENT_NOT_FOUND', '附件檔案已不存在');
  return { mime: att.mime, buffer: fs.readFileSync(p) };
}

module.exports = { CATEGORIES, SEVERITIES, STATUSES, create, list, mine, update, readAttachment };
