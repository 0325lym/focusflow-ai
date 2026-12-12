'use strict';
const express = require('express');
const config = require('../config');
const { ah, ok, E } = require('../utils/errors');
const { authenticate } = require('../middleware/auth.middleware');
const { avatarUpload, wrap } = require('../middleware/upload.middleware');
const auth = require('../services/auth.service');
const mailer = require('../services/mailer.service');
const line = require('../services/line.service');
const guest = require('../services/guest.service');

const r = express.Router();

r.post('/auth/register', ah(async (req, res) => ok(res, auth.register(req.body || {}), 201)));
r.post('/auth/guest', ah(async (_req, res) => ok(res, guest.enter(), 201)));
r.post('/auth/login', ah(async (req, res) => ok(res, auth.login(req.body || {}, { allowAdmin: !req.isPublic, allowDemo: !req.isVisitor }))));
r.get('/auth/me', authenticate, ah(async (req, res) => ok(res, auth.me(req.user))));
r.patch('/auth/me', authenticate, ah(async (req, res) => ok(res, auth.updateProfile(req.user, req.body || {}))));
r.post('/auth/change-password', authenticate, ah(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword) throw E.badRequest('PASSWORD_REQUIRED', '請輸入新密碼');
  ok(res, auth.updateProfile(req.user, { currentPassword, newPassword }));
}));
r.post('/auth/forgot-password', ah(async (req, res) => ok(res, await auth.requestPasswordReset((req.body || {}).email))));
r.post('/auth/reset-password', ah(async (req, res) => ok(res, auth.confirmPasswordReset(req.body || {}))));
r.post('/auth/avatar', authenticate, wrap(avatarUpload.single('avatar'), { tooLargeMsg: '頭像大小不可超過 1 MiB' }), ah(async (req, res) => ok(res, auth.saveAvatar(req.user, req.file))));
r.get('/auth/avatar', authenticate, ah(async (req, res) => {
  const a = auth.readAvatar(req.user._id);
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(a.buffer);
}));

/** 公開的前端設定（不含任何金鑰） */
r.get('/meta', (req, res) => ok(res, {
  appName: 'FocusFlow AI',
  features: { shortScripts: config.features.shortScripts, devTools: config.features.devTools && !req.isPublic, demoAccounts: config.features.devTools && !req.isVisitor, guestLogin: config.features.guestLogin },
  limits: {
    maxQuestionLength: config.qa.maxQuestionLength, dailyAskLimit: config.qa.dailyAskLimit, // Cloudflare 通道單次上傳上限 100 MB
    maxVideoMb: req.isPublic ? Math.min(config.upload.maxVideoMb, 95) : config.upload.maxVideoMb,
    maxBatch: config.upload.maxBatch, passwordMinLength: config.auth.passwordMinLength, rosterMax: config.upload.rosterMax,
  },
  line: { basicId: config.line.basicId, addFriendUrl: line.addFriendUrl(), mode: config.line.accessToken ? 'live' : 'simulator' },
  mail: { mode: mailer.mode() },
  surveyUrl: config.features.surveyUrl || null,
  youtubeChannelUrl: config.youtube.channelUrl,
}));

module.exports = r;
