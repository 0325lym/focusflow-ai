'use strict';
/**
 * 認證服務（UC-01、UC-06）：學生自助註冊、角色登入與失敗鎖定、/auth/me、
 * 個人資料與密碼、忘記密碼（6 位數驗證碼，只存雜湊）、頭像。
 */
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { getDb } = require('../db');
const { E } = require('../utils/errors');
const { isValidEmail, normEmail, charLength } = require('../utils/text');
const { sniffImage } = require('../utils/media');
const { logEvent } = require('./usageLog.service');
const { sendMail } = require('./mailer.service');

const ROLES = ['student', 'teacher', 'admin'];

function publicUser(u) {
  if (!u) return null;
  return {
    _id: u._id,
    name: u.name,
    email: u.email,
    role: u.role,
    isActive: u.isActive,
    studentNo: u.studentNo || null,
    hasAvatar: !!u.hasAvatar,
    avatarVersion: u.avatarVersion || 0,
    lineBound: !!u.lineUserId,
    dailyAskLimit: u.dailyAskLimit ?? null,
    mustChangePassword: !!u.mustChangePassword,
    isGuest: !!u.isGuest,
    createdAt: u.createdAt,
  };
}

function signToken(user) {
  return jwt.sign({ sub: user._id, role: user.role, tv: user.tokenVersion || 0 }, config.jwt.secret, { expiresIn: config.jwt.expiresIn });
}

function hashPassword(pw) {
  return bcrypt.hashSync(String(pw), 10);
}

function validatePassword(pw) {
  if (typeof pw !== 'string' || charLength(pw) < config.auth.passwordMinLength) {
    throw E.badRequest('PASSWORD_TOO_SHORT', `密碼至少需 ${config.auth.passwordMinLength} 個字元`);
  }
  if (charLength(pw) > 128) throw E.badRequest('PASSWORD_TOO_LONG', '密碼最多 128 個字元');
}

/** FR-01 學生自助註冊：教師與管理員不開放 */
function register({ name, email, password, role }) {
  if (role && role !== 'student') throw E.forbidden('REGISTER_ROLE_FORBIDDEN', '僅開放學生自行註冊，教師與管理員帳號由管理員建立');
  const n = String(name || '').trim();
  if (!n) throw E.badRequest('NAME_REQUIRED', '請輸入姓名');
  if (charLength(n) > 50) throw E.badRequest('NAME_TOO_LONG', '姓名最多 50 字');
  const em = normEmail(email);
  if (!isValidEmail(em)) throw E.badRequest('EMAIL_INVALID', 'Email 格式錯誤');
  validatePassword(password);
  const db = getDb();
  if (db.users.findOne({ email: em })) throw E.conflict('EMAIL_TAKEN', '此 Email 已被註冊');
  const user = db.users.insert({
    name: n, email: em, passwordHash: hashPassword(password), role: 'student', isActive: true,
    lineUserId: null, lineConversationState: 'idle', activeCourseId: null, lineHistory: [],
    hasAvatar: false, dailyAskLimit: null, tokenVersion: 0,
  });
  logEvent('register', { userId: user._id });
  return { token: signToken(user), user: publicUser(user) };
}

// ---- 登入失敗鎖定（loginThrottle）：以 Email 計數，15 分鐘內 5 次鎖定 15 分鐘 ----
function throttleState(email) {
  const db = getDb();
  return db.loginAttempts.findOne({ email }) || null;
}

function assertNotLocked(email) {
  const st = throttleState(email);
  if (st && st.lockedUntil && new Date(st.lockedUntil) > new Date()) {
    const mins = Math.ceil((new Date(st.lockedUntil) - Date.now()) / 60000);
    throw E.tooMany('ACCOUNT_LOCKED', `登入失敗次數過多，帳號已暫時鎖定，請約 ${mins} 分鐘後再試`, { retryAfterMin: mins });
  }
}

function recordFailure(email) {
  const db = getDb();
  const now = Date.now();
  const windowMs = config.auth.loginWindowMin * 60000;
  let st = throttleState(email);
  if (!st) st = db.loginAttempts.insert({ email, failures: [], lockedUntil: null });
  const failures = (st.failures || []).filter((t) => now - new Date(t).getTime() < windowMs);
  failures.push(new Date(now).toISOString());
  let lockedUntil = null;
  if (failures.length >= config.auth.loginMaxAttempts) lockedUntil = new Date(now + config.auth.loginLockMin * 60000).toISOString();
  db.loginAttempts.update(st._id, { failures: lockedUntil ? [] : failures, lockedUntil });
  return { remaining: Math.max(0, config.auth.loginMaxAttempts - failures.length), locked: !!lockedUntil };
}

function clearFailures(email) {
  const st = throttleState(email);
  if (st) getDb().loginAttempts.update(st._id, { failures: [], lockedUntil: null });
}

/** FR-02 角色登入：鎖定 → 密碼 → 停用 → 角色相符；只有密碼錯誤累計失敗 */
function login({ email, password, role, portal }, { allowAdmin = true, allowDemo = true } = {}) {
  const em = normEmail(email);
  if (!em || !password) throw E.badRequest('CREDENTIALS_REQUIRED', '請輸入 Email 與密碼');
  const wantRole = portal === 'admin' ? 'admin' : role;
  if (!ROLES.includes(wantRole)) throw E.badRequest('ROLE_REQUIRED', '請選擇登入身分');
  if (wantRole === 'admin' && !allowAdmin) throw E.forbidden('ADMIN_LOCAL_ONLY', '管理員功能只能在展示者的電腦上使用');
  const db = getDb();
  const user = db.users.findOne({ email: em });
  // 要在計算失敗次數之前擋下，否則現場的人亂試密碼會把展示者要用的示範帳號鎖住
  if (user?.demo && !allowDemo) throw E.forbidden('DEMO_ACCOUNT_LOCAL_ONLY', '示範帳號由展示者使用，請按「直接體驗示範課程」');
  assertNotLocked(em);
  const okPw = user && user.passwordHash && bcrypt.compareSync(String(password), user.passwordHash);
  if (!okPw) {
    const r = recordFailure(em);
    if (r.locked) throw E.tooMany('ACCOUNT_LOCKED', `登入失敗次數過多，帳號已暫時鎖定 ${config.auth.loginLockMin} 分鐘`, { retryAfterMin: config.auth.loginLockMin });
    throw E.unauthorized('INVALID_CREDENTIALS', `Email 或密碼錯誤，還可再嘗試 ${r.remaining} 次`);
  }
  clearFailures(em);
  if (!user.isActive) throw E.forbidden('ACCOUNT_DISABLED', '此帳號已停用，請聯絡管理員');
  if (user.role !== wantRole) {
    if (portal === 'admin') throw E.forbidden('ADMIN_PORTAL_ONLY', '此入口僅供管理員使用');
    if (user.role === 'admin') throw E.forbidden('ROLE_MISMATCH', '管理員請由管理員入口（/admin）登入');
    throw E.forbidden('ROLE_MISMATCH', `帳號身分與所選身分不符，請改選「${user.role === 'teacher' ? '教師' : '學生'}」後再登入`);
  }
  db.users.update(user._id, { lastLoginAt: new Date().toISOString() });
  logEvent('login', { userId: user._id, meta: { role: user.role, portal: portal || 'general' } });
  return { token: signToken(user), user: publicUser(user) };
}

function me(user) {
  return publicUser(user);
}

/** FR-03 修改姓名、Email、密碼；變更 Email 或密碼須輸入目前密碼 */
function updateProfile(user, { name, email, currentPassword, newPassword }) {
  const db = getDb();
  const fresh = db.users.findById(user._id);
  const patch = {};
  if (name !== undefined) {
    const n = String(name).trim();
    if (!n) throw E.badRequest('NAME_REQUIRED', '姓名不可空白');
    if (charLength(n) > 50) throw E.badRequest('NAME_TOO_LONG', '姓名最多 50 字');
    patch.name = n;
  }
  const emailChanged = email !== undefined && normEmail(email) !== fresh.email;
  const pwChanged = newPassword !== undefined && newPassword !== '';
  if (emailChanged || pwChanged) {
    if (!currentPassword || !bcrypt.compareSync(String(currentPassword), fresh.passwordHash)) {
      throw E.badRequest('CURRENT_PASSWORD_INCORRECT', '目前密碼錯誤');
    }
  }
  if (emailChanged) {
    const em = normEmail(email);
    if (!isValidEmail(em)) throw E.badRequest('EMAIL_INVALID', 'Email 格式錯誤');
    if (db.users.findOne((u) => u.email === em && u._id !== fresh._id)) throw E.conflict('EMAIL_TAKEN', '此 Email 已被使用');
    patch.email = em;
  }
  if (pwChanged) {
    validatePassword(newPassword);
    if (bcrypt.compareSync(String(newPassword), fresh.passwordHash)) throw E.badRequest('PASSWORD_SAME', '新密碼不可與目前密碼相同');
    patch.passwordHash = hashPassword(newPassword);
    patch.mustChangePassword = false;
    patch.tokenVersion = (fresh.tokenVersion || 0) + 1; // 其他裝置的登入一併失效
  }
  const updated = db.users.update(fresh._id, patch);
  return pwChanged ? { ...publicUser(updated), token: signToken(updated) } : publicUser(updated);
}

// ---- 忘記密碼（passwordReset）----
const hashCode = (code) => crypto.createHash('sha256').update(`${config.jwt.secret}:${code}`).digest('hex');

async function requestPasswordReset(email) {
  const em = normEmail(email);
  if (!isValidEmail(em)) throw E.badRequest('EMAIL_INVALID', 'Email 格式錯誤');
  const db = getDb();
  const user = db.users.findOne({ email: em });
  const generic = { sent: true, message: '若此 Email 已註冊，系統已寄出 6 位數驗證碼（10 分鐘內有效）', resendAfterSec: config.auth.resetResendSec };
  // 寄信服務未設定時，對任何 Email 都回報不可用（不洩漏是否註冊）
  const { mode } = require('./mailer.service');
  if (mode() === 'disabled') throw E.unavailable('MAIL_NOT_CONFIGURED', '系統尚未開啟寄信功能，請聯絡授課教師協助重設密碼');
  if (!user || !user.isActive) return generic;
  const pr = user.passwordReset;
  if (pr && pr.lastSentAt && Date.now() - new Date(pr.lastSentAt).getTime() < config.auth.resetResendSec * 1000) {
    const wait = Math.ceil((config.auth.resetResendSec * 1000 - (Date.now() - new Date(pr.lastSentAt).getTime())) / 1000);
    throw E.tooMany('RESET_TOO_FREQUENT', `兩次寄送需間隔 1 分鐘，請 ${wait} 秒後再試`, { retryAfterSec: wait });
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await sendMail({
    to: user.email,
    subject: 'FocusFlow 密碼重設驗證碼',
    text: `${user.name} 您好：\n\n您的 FocusFlow 密碼重設驗證碼為：${code}\n驗證碼 ${config.auth.resetCodeTtlMin} 分鐘內有效。若非本人操作，請忽略此信。\n\nFocusFlow AI`,
    html: `<p>${user.name} 您好：</p><p>您的 FocusFlow 密碼重設驗證碼為：</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>驗證碼 ${config.auth.resetCodeTtlMin} 分鐘內有效。若非本人操作，請忽略此信。</p>`,
  });
  db.users.update(user._id, {
    passwordReset: {
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + config.auth.resetCodeTtlMin * 60000).toISOString(),
      attempts: 0,
      lastSentAt: new Date().toISOString(),
    },
  });
  return generic;
}

function confirmPasswordReset({ email, code, newPassword }) {
  const em = normEmail(email);
  const db = getDb();
  const user = db.users.findOne({ email: em });
  const invalid = () => E.badRequest('RESET_CODE_INVALID', '驗證碼錯誤或已過期，請重新確認或重新寄送');
  if (!user || !user.passwordReset) throw invalid();
  const pr = user.passwordReset;
  if (new Date(pr.expiresAt) < new Date() || pr.attempts >= config.auth.resetMaxAttempts) {
    db.users.update(user._id, { passwordReset: null });
    throw E.badRequest('RESET_CODE_EXPIRED', '驗證碼已過期或錯誤次數過多，請重新申請驗證碼');
  }
  if (!/^\d{6}$/.test(String(code || '')) || hashCode(String(code)) !== pr.codeHash) {
    const attempts = pr.attempts + 1;
    if (attempts >= config.auth.resetMaxAttempts) {
      db.users.update(user._id, { passwordReset: null });
      throw E.badRequest('RESET_CODE_EXPIRED', '驗證碼錯誤已達 5 次，請重新申請驗證碼');
    }
    db.users.update(user._id, { passwordReset: { ...pr, attempts } });
    throw E.badRequest('RESET_CODE_INVALID', `驗證碼錯誤，還可再嘗試 ${config.auth.resetMaxAttempts - attempts} 次`);
  }
  validatePassword(newPassword);
  db.users.update(user._id, (d) => { Object.assign(d, { passwordHash: hashPassword(newPassword), passwordReset: null, mustChangePassword: false, tokenVersion: (d.tokenVersion || 0) + 1 }); });
  clearFailures(em);
  logEvent('password_reset', { userId: user._id });
  return { reset: true };
}

// ---- 頭像：JPEG/PNG/WebP、1 MiB，以檔案簽章判斷實際格式，僅本人可讀 ----
function saveAvatar(user, file) {
  if (!file || !file.buffer) throw E.badRequest('AVATAR_REQUIRED', '請選擇圖片');
  if (file.size > config.upload.avatarMaxBytes) throw E.badRequest('AVATAR_TOO_LARGE', '頭像大小不可超過 1 MiB');
  const real = sniffImage(file.buffer);
  if (!real) throw E.badRequest('AVATAR_FORMAT_INVALID', '只接受 JPEG、PNG 或 WebP 圖片');
  if (file.mimetype && file.mimetype !== real && !(file.mimetype === 'image/jpg' && real === 'image/jpeg')) {
    throw E.badRequest('AVATAR_FORMAT_MISMATCH', '圖片實際格式與宣告不符');
  }
  const db = getDb();
  const existing = db.avatars.findOne({ userId: user._id });
  const doc = { userId: user._id, mime: real, size: file.size, data: file.buffer.toString('base64') };
  if (existing) db.avatars.update(existing._id, doc); else db.avatars.insert(doc);
  const u = db.users.update(user._id, (d) => { d.hasAvatar = true; d.avatarVersion = (d.avatarVersion || 0) + 1; });
  return publicUser(u);
}

function readAvatar(userId) {
  const a = getDb().avatars.findOne({ userId });
  if (!a) throw E.notFound('AVATAR_NOT_FOUND', '尚未設定頭像');
  return { mime: a.mime, buffer: Buffer.from(a.data, 'base64') };
}

module.exports = {
  ROLES, publicUser, signToken, hashPassword, validatePassword, register, login, me, updateProfile,
  requestPasswordReset, confirmPasswordReset, saveAvatar, readAvatar, recordFailure, clearFailures,
};
