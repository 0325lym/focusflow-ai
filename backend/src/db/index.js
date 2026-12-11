'use strict';
/**
 * 集合（collection）註冊。名稱沿用手冊第 8 章的 MongoDB 集合命名。
 * 以 getDb() 取得單例；測試時可 useStore(new Store(':memory:')) 注入。
 */
const config = require('../config');
const { Store, newId, isValidId } = require('./store');

const COLLECTIONS = {
  users: 'users',
  avatars: 'avatars',
  courses: 'courses',
  enrollments: 'enrollments',
  videos: 'videos',
  videoBatches: 'videobatches',
  segments: 'video_segments_text',
  questions: 'questions',
  usageLogs: 'usage_logs',
  faqs: 'faqs',
  lineBindTokens: 'line_bind_tokens',
  notifications: 'notifications',
  conversations: 'conversations',
  messages: 'messages',
  shortScripts: 'shortscripts',
  shortAssets: 'shortassets',
  feedbacks: 'feedbacks',
  feedbackAttachments: 'feedbackattachments',
  loginAttempts: 'login_attempts',
  lineOutbox: 'dev_line_outbox',
  mailOutbox: 'dev_mail_outbox',
  settings: 'settings',
  evalRuns: 'eval_runs',
};

let store = null;
let models = null;

function buildModels(s) {
  const m = {};
  for (const [key, name] of Object.entries(COLLECTIONS)) m[key] = s.collection(name);
  m.store = s;
  return m;
}

function getDb() {
  if (!models) useStore(new Store(config.dbFile));
  return models;
}

function useStore(s) {
  if (store && store !== s) store.close();
  store = s;
  models = buildModels(s);
  return models;
}

module.exports = { getDb, useStore, newId, isValidId, COLLECTIONS };
