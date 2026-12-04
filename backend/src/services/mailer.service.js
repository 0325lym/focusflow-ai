'use strict';
/**
 * SMTP 寄信封裝（Nodemailer）。
 * 未設定 SMTP 時：開發環境寫入「開發信箱」（dev_mail_outbox，可於 /dev/mail 檢視）；
 * 正式環境回報功能未啟用（手冊 UC-06 E1）。
 */
const config = require('../config');
const { getDb } = require('../db');
const { E } = require('../utils/errors');

let transporter = null;
function smtpConfigured() {
  return !!(config.mail.host && config.mail.user && config.mail.pass);
}

function mode() {
  if (smtpConfigured()) return 'smtp';
  if (config.mail.devOutbox) return 'outbox';
  return 'disabled';
}

async function sendMail({ to, subject, text, html }) {
  const m = mode();
  if (m === 'disabled') throw E.unavailable('MAIL_NOT_CONFIGURED', '系統尚未開啟寄信功能，請聯絡授課教師協助重設密碼');
  if (m === 'outbox') {
    getDb().mailOutbox.insert({ to, subject, text, html: html || null });
    return { delivered: 'outbox' };
  }
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.port === 465,
      auth: { user: config.mail.user, pass: config.mail.pass },
    });
  }
  try {
    await transporter.sendMail({ from: config.mail.from, to, subject, text, html });
    return { delivered: 'smtp' };
  } catch (err) {
    throw E.unavailable('MAIL_SEND_FAILED', '驗證信寄送失敗，請稍後再試');
  }
}

module.exports = { sendMail, mode, smtpConfigured };
