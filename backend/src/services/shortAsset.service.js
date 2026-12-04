'use strict';
/**
 * 短影音成品（UC-07、UC-08、FR-20、FR-22、圖 7-4-8）：
 * 上傳（確認 AI 揭露與同意）→ 以 unlisted 上傳 YouTube 供預覽 → 教師/管理員審核
 * → 核准且上傳完成才上架（published）並進入學生短影音牆；退回時腳本回到 changes_requested、
 * 通知腳本負責人、YouTube 轉私人。同一代（generationVersion）只能審核一次。
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { inspectVideoContainer, VIDEO_EXT } = require('../utils/media');
const access = require('./courseAccess.service');
const scripts = require('./shortScript.service');
const youtube = require('./youtubeUpload.service');
const notifications = require('./notification.service');
const { logEvent } = require('./usageLog.service');
const { dirs } = require('../middleware/upload.middleware');

const REASON_CODES = {
  contentIncorrect: '內容不正確',
  audioIssue: '聲音問題',
  visualQuality: '畫面品質問題',
  subtitleIssue: '字幕問題',
  incomplete: '內容不完整',
  other: '其他',
};

function playbackOf(a) {
  if (a.youtubeVideoId && !a.youtubeVideoId.startsWith('mock-')) return { kind: 'youtube', youtubeId: a.youtubeVideoId, url: `https://www.youtube.com/shorts/${a.youtubeVideoId}` };
  if (a.filePath) return { kind: 'file', url: `/uploads/shorts/${encodeURIComponent(path.basename(a.filePath))}` };
  return { kind: 'none' };
}

function present(a) {
  const db = getDb();
  const script = a.sourceScriptId ? db.shortScripts.findById(a.sourceScriptId) : null;
  return {
    _id: a._id,
    title: a.title,
    description: a.description,
    courseId: a.courseId,
    courseTitle: db.courses.findById(a.courseId)?.title || a.courseSnapshot?.title || null,
    sourceScriptId: a.sourceScriptId,
    sourceVersionNo: a.sourceVersionNo,
    scriptTopic: script?.topic || null,
    status: a.status,
    reviewStatus: a.reviewStatus,
    generationVersion: a.generationVersion,
    reviewedGenerationVersion: a.reviewedGenerationVersion,
    reviewReasons: a.reviewReasons || [],
    reviewHistory: a.reviewHistory || [],
    disclosure: a.disclosure,
    youtubeUpload: a.youtubeUpload,
    youtubeVideoId: a.youtubeVideoId || null,
    youtubeUrl: a.youtubeUrl || null,
    youtubeAvailability: a.youtubeAvailability,
    youtubePrivacyStatus: a.youtubePrivacyStatus,
    publishedAt: a.publishedAt,
    playback: playbackOf(a),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

function startUpload(assetId) {
  const db = getDb();
  const claimed = db.shortAssets.updateIf(assetId, (a) => a.youtubeUpload?.status !== 'uploading' && a.status !== 'archived', (d) => {
    d.youtubeUpload = { ...(d.youtubeUpload || {}), status: 'uploading', attemptCount: (d.youtubeUpload?.attemptCount || 0) + 1, lastAttemptAt: new Date().toISOString(), error: null };
  });
  if (!claimed) return;
  const gen = claimed.generationVersion;
  youtube.uploadFile({ filePath: claimed.filePath ? path.join(config.uploadDir, claimed.filePath) : null, title: claimed.title, description: `${claimed.description || ''}\n\n#FocusFlow #Shorts`.trim() })
    .then((r) => {
      const cur = db.shortAssets.findById(assetId);
      if (!cur || cur.generationVersion !== gen) { youtube.setPrivacy(r.youtubeVideoId, 'private'); return; } // 已換代：舊上傳作廢
      db.shortAssets.update(assetId, (d) => {
        d.youtubeUpload = { ...d.youtubeUpload, status: 'uploaded', uploadedAt: new Date().toISOString(), error: null, retrySafe: true, simulated: !!r.simulated };
        d.youtubeVideoId = r.youtubeVideoId;
        d.youtubeUrl = r.youtubeUrl;
        d.youtubeAvailability = d.reviewStatus === 'rejected' ? 'unavailable' : 'playable';
        d.youtubePrivacyStatus = r.privacy;
        d.lastCheckedAt = new Date().toISOString();
      });
      tryPublish(assetId); // 審核比上傳早完成時，於上傳完成後補做上架
    })
    .catch((err) => {
      if (!db.shortAssets.findById(assetId)) return;
      db.shortAssets.update(assetId, (d) => {
        d.youtubeUpload = { ...d.youtubeUpload, status: 'failed', failedAt: new Date().toISOString(), error: String(err.message).slice(0, 300), retrySafe: !!err.retrySafe };
      });
    });
}

/** 上傳成品並送審（POST /short-scripts/:scriptId/asset） */
async function uploadAsset(user, scriptId, { file, title, description, aiDisclosureConfirmed, consentConfirmed }) {
  const script = scripts.getScript(user, scriptId);
  const cleanup = () => { if (file?.path) fs.promises.unlink(file.path).catch(() => {}); };
  try {
    if (!['generated', 'changes_requested'].includes(script.status)) throw E.conflict('SHORT_SCRIPT_STATE_INVALID', '腳本須為「已生成」或「要求修改」狀態才能上傳成品');
    const yes = (v) => v === true || v === 'true' || v === '1' || v === 'on';
    if (!yes(aiDisclosureConfirmed) || !yes(consentConfirmed)) throw E.badRequest('SHORT_DISCLOSURE_REQUIRED', '請勾選 AI 揭露標示與數位分身書面同意兩項確認');
    if (!file) throw E.badRequest('SHORT_FILE_REQUIRED', '請選擇成品影片檔');
    if (!VIDEO_EXT.test(file.originalname)) throw E.badRequest('SHORT_FILE_FORMAT_INVALID', '只接受 MP4、MOV、MKV');
    const check = inspectVideoContainer(file.path);
    if (!check.ok) throw E.badRequest('SHORT_FILE_CORRUPTED', `成品檔無效：${check.reason}`);
    if (!youtube.enabled()) throw E.conflict('SHORT_YOUTUBE_NOT_CONFIGURED', 'YouTube 上傳未設定，無法送審');
    const t = String(title || '').trim();
    if (!t) throw E.badRequest('SHORT_TITLE_REQUIRED', '請填寫 YouTube 標題');
    if (t.length > 100) throw E.badRequest('SHORT_TITLE_TOO_LONG', 'YouTube 標題最多 100 字');
    const desc = String(description || '').trim().slice(0, 4000);
    const db = getDb();
    const storedName = path.basename(file.path);
    fs.renameSync(file.path, path.join(dirs.shorts, storedName));
    const course = db.courses.findById(script.courseId);
    const latest = script.versions[script.versions.length - 1];
    const now = new Date().toISOString();
    const disclosure = { aiDisclosureConfirmed: true, consentConfirmed: true, confirmedBy: user._id, confirmedAt: now };
    const existing = db.shortAssets.findOne((a) => a.sourceScriptId === scriptId && a.status !== 'archived');
    let asset;
    if (existing) {
      if (existing.status === 'published') throw E.conflict('SHORT_ASSET_ALREADY_PUBLISHED', '此腳本的成品已上架，不會換代');
      const oldYt = existing.youtubeVideoId;
      const oldFile = existing.filePath;
      asset = db.shortAssets.update(existing._id, (d) => {
        d.generationVersion += 1;
        d.reviewStatus = 'pending'; d.reviewedBy = null; d.reviewedAt = null; d.reviewReasons = [];
        d.filePath = `shorts/${storedName}`; d.title = t; d.description = desc; d.sourceVersionNo = latest?.versionNo || null;
        d.disclosure = disclosure; d.youtubeVideoId = null; d.youtubeUrl = null; d.youtubeAvailability = 'pending'; d.youtubePrivacyStatus = 'unknown';
        d.youtubeUpload = { status: null, attemptCount: 0, error: null, retrySafe: true };
      });
      if (oldYt) youtube.setPrivacy(oldYt, 'private');
      if (oldFile) fs.promises.unlink(path.join(config.uploadDir, oldFile)).catch(() => {});
    } else {
      asset = db.shortAssets.insert({
        courseId: script.courseId, sourceVideoId: script.evidence[0]?.videoId || null, jobId: null,
        sourceScriptId: scriptId, sourceVersionNo: latest?.versionNo || null, filePath: `shorts/${storedName}`,
        disclosure, youtubeUpload: { status: null, attemptCount: 0, error: null, retrySafe: true },
        title: t, description: desc, status: 'draft', reviewStatus: 'pending', reviewedBy: null, reviewedAt: null,
        reviewReasons: [], generationVersion: 1, reviewedGenerationVersion: null, reviewHistory: [],
        youtubeUrl: null, thumbnail: null, publishedAt: null, archivedAt: null, archivedBy: null, archiveReason: null,
        statusBeforeArchive: null, courseSnapshot: { courseId: course._id, title: course.title, teacherId: course.teacherId, status: course.status },
        youtubeAvailability: 'pending', youtubePrivacyStatus: 'unknown', lastCheckedAt: null, uploadedBy: user._id,
      });
    }
    startUpload(asset._id);
    return present(getDb().shortAssets.findById(asset._id));
  } catch (err) {
    cleanup();
    throw err;
  }
}

function getAssetForManage(user, assetId) {
  scripts.assertFeature();
  if (!isValidId(assetId)) throw E.badRequest('INVALID_ID', '成品識別碼格式錯誤');
  const a = getDb().shortAssets.findById(assetId);
  if (!a) throw E.notFound('SHORT_ASSET_NOT_FOUND', '找不到短影音成品');
  access.assertCanManageCourse(user, a.courseId);
  return a;
}

function retryUpload(user, scriptId) {
  scripts.getScript(user, scriptId);
  const a = getDb().shortAssets.findOne((x) => x.sourceScriptId === scriptId && x.status !== 'archived');
  if (!a) throw E.notFound('SHORT_ASSET_NOT_FOUND', '此腳本尚無成品');
  youtube.assertRetryAllowed(a.youtubeUpload);
  if (!a.filePath || !fs.existsSync(path.join(config.uploadDir, a.filePath))) throw E.conflict('SHORT_FILE_MISSING', '本機成品檔已遺失，請重新上傳');
  startUpload(a._id);
  return present(getDb().shortAssets.findById(a._id));
}

function listForScript(user, scriptId) {
  scripts.getScript(user, scriptId);
  return getDb().shortAssets.find((a) => a.sourceScriptId === scriptId, { sort: { createdAt: -1 } }).map(present);
}

/** 審核列表：可管理課程中待審（或依 status 篩選）的成品 */
function reviewList(user, { status = 'pending' } = {}) {
  scripts.assertFeature();
  const db = getDb();
  const manageable = new Set(db.courses.find((c) => user.role === 'admin' || c.teacherId === user._id).map((c) => c._id));
  return db.shortAssets.find((a) => manageable.has(a.courseId) && a.status !== 'archived'
    && (status === 'all' || (status === 'pending' ? a.reviewStatus === 'pending' && a.status === 'draft' : a.reviewStatus === status)), { sort: { updatedAt: -1 } })
    .map(present);
}

function getOne(user, assetId) {
  return present(getAssetForManage(user, assetId));
}

function tryPublish(assetId) {
  const db = getDb();
  const a = db.shortAssets.findById(assetId);
  if (!a || a.status !== 'draft') return a;
  if (a.reviewStatus !== 'approved' || a.reviewedGenerationVersion !== a.generationVersion) return a;
  if (a.youtubeUpload?.status !== 'uploaded' || !a.disclosure?.aiDisclosureConfirmed || !a.disclosure?.consentConfirmed) return a;
  const published = db.shortAssets.update(assetId, { status: 'published', publishedAt: new Date().toISOString() });
  scripts.markApprovedBySystem(a.sourceScriptId);
  const course = db.courses.findById(a.courseId);
  if (course && course.status === 'published') {
    for (const en of db.enrollments.find({ courseId: course._id, status: 'active' })) {
      notifications.notify(en.studentId, {
        type: 'short_published', title: `新的教學短片：${a.title}`, body: `「${course.title}」有新的教學短片上架。`,
        link: '/student/shorts', dedupeKey: `short_published:${a._id}:${en.studentId}`,
      });
    }
  }
  return published;
}

/** 明確上架（API）：未通過當代審核回 409 SHORT_ASSET_NOT_APPROVED */
function publish(user, assetId) {
  const a = getAssetForManage(user, assetId);
  if (a.status === 'published') return present(a);
  if (a.reviewStatus !== 'approved' || a.reviewedGenerationVersion !== a.generationVersion) throw E.conflict('SHORT_ASSET_NOT_APPROVED', '成品尚未通過目前版本的審核');
  if (a.youtubeUpload?.status !== 'uploaded') throw E.conflict('SHORT_ASSET_UPLOAD_PENDING', 'YouTube 上傳尚未完成，完成後會自動上架');
  return present(tryPublish(a._id));
}

/** 審核（POST /shorts/:id/review） */
async function review(user, assetId, { decision, generationVersion, reasons = [] }) {
  const a = getAssetForManage(user, assetId);
  if (!['approve', 'reject'].includes(decision)) throw E.badRequest('SHORT_REVIEW_DECISION_INVALID', '審核結果須為通過或不通過');
  if (a.status !== 'draft') throw E.conflict('SHORT_ASSET_REVIEW_CONFLICT', '此短片已被處理，請重新載入待審清單');
  if (Number(generationVersion) !== a.generationVersion) throw E.conflict('SHORT_ASSET_REVIEW_STALE', '成品版本已變更，請重新載入');
  if (a.reviewedGenerationVersion === a.generationVersion) throw E.conflict('SHORT_ASSET_REVIEW_CONFLICT', '此版本已審核過，請重新載入待審清單');
  const db = getDb();
  const now = new Date().toISOString();
  let cleanReasons = [];
  if (decision === 'reject') {
    if (!Array.isArray(reasons) || !reasons.length) throw E.badRequest('SHORT_REVIEW_REASON_REQUIRED', '不通過時至少需選擇一項退回理由');
    cleanReasons = reasons.map((r) => ({ code: String(r.code || ''), note: String(r.note || '').trim().slice(0, 500) }));
    for (const r of cleanReasons) {
      if (!REASON_CODES[r.code]) throw E.badRequest('SHORT_REVIEW_REASON_INVALID', `未知的退回理由：${r.code}`);
      if (r.code === 'other' && !r.note) throw E.badRequest('SHORT_REVIEW_NOTE_REQUIRED', '勾選「其他」時必須填寫說明');
    }
  }
  const status = decision === 'approve' ? 'approved' : 'rejected';
  const updated = db.shortAssets.updateIf(assetId, (cur) => cur.generationVersion === a.generationVersion && cur.reviewedGenerationVersion !== a.generationVersion, (d) => {
    d.reviewStatus = status; d.reviewedBy = user._id; d.reviewedAt = now; d.reviewedGenerationVersion = d.generationVersion;
    d.reviewReasons = cleanReasons;
    d.reviewHistory = [...(d.reviewHistory || []), { generationVersion: d.generationVersion, status, reviewedBy: user._id, reviewedAt: now, reasons: cleanReasons }];
    if (status === 'rejected') { d.youtubeAvailability = 'unavailable'; d.youtubePrivacyStatus = d.youtubeVideoId ? 'private' : d.youtubePrivacyStatus; }
  });
  if (!updated) throw E.conflict('SHORT_ASSET_REVIEW_CONFLICT', '此版本已被其他教師處理，請重新載入待審清單');
  if (status === 'approved') {
    const published = tryPublish(assetId);
    return { asset: present(published), published: published.status === 'published', waitingForUpload: published.status !== 'published' };
  }
  // 退回：腳本回到 changes_requested（內容有誤 → retrieval，其餘 → narrative），通知負責人，YouTube 轉私人
  const feedbackType = cleanReasons.some((r) => r.code === 'contentIncorrect') ? 'retrieval' : 'narrative';
  const feedback = cleanReasons.map((r) => `${REASON_CODES[r.code]}${r.note ? `：${r.note}` : ''}`).join('；');
  const script = db.shortScripts.findById(a.sourceScriptId);
  if (script && ['generated', 'approved', 'changes_requested'].includes(script.status)) {
    if (script.status === 'changes_requested') {
      db.shortScripts.update(script._id, (d) => {
        const v = d.versions[d.versions.length - 1];
        if (v) Object.assign(v, { feedback, feedbackType, reviewedBy: user._id, reviewedAt: now, rejectedAsAsset: true });
      });
    } else {
      scripts.requestChanges(user, script._id, { feedbackType, feedback }, { fromAsset: true });
    }
    notifications.notify(script.createdBy, {
      type: 'short_rejected', title: `短片未通過審核：${a.title}`, body: `退回理由：${feedback}`,
      link: `/teacher/shorts/scripts?courseId=${a.courseId}&scriptId=${script._id}`,
      dedupeKey: `short_rejected:${a._id}:${a.generationVersion}`,
    });
  }
  if (a.youtubeVideoId) await youtube.setPrivacy(a.youtubeVideoId, 'private');
  return { asset: present(db.shortAssets.findById(assetId)), published: false };
}

// ---------------- 學生短影音牆（游標分頁） ----------------
function encodeCursor(a) {
  return Buffer.from(JSON.stringify({ p: a.publishedAt, id: a._id })).toString('base64url');
}
function decodeCursor(c) {
  try {
    const o = JSON.parse(Buffer.from(String(c), 'base64url').toString('utf8'));
    if (typeof o.p !== 'string' || !isValidId(o.id)) throw new Error('bad');
    return o;
  } catch { throw E.badRequest('SHORTS_CURSOR_INVALID', '分頁游標格式錯誤'); }
}

function listStudentShorts(user, { cursor, limit } = {}) {
  const lim = Math.min(Math.max(Number(limit) || config.shorts.pageSize, 1), 30);
  const after = cursor ? decodeCursor(cursor) : null;
  const readable = access.listReadableCoursesForStudent(user._id).map((x) => x.course);
  if (!readable.length) return { items: [], nextCursor: null, channelUrl: config.youtube.channelUrl };
  const ids = new Set(readable.map((c) => c._id));
  const db = getDb();
  let all = db.shortAssets.find((a) => ids.has(a.courseId) && a.status === 'published' && a.publishedAt && a.youtubeAvailability === 'playable')
    .sort((a, b) => (a.publishedAt === b.publishedAt ? (a._id < b._id ? 1 : -1) : (a.publishedAt < b.publishedAt ? 1 : -1)));
  if (after) all = all.filter((a) => a.publishedAt < after.p || (a.publishedAt === after.p && a._id < after.id));
  const page = all.slice(0, lim);
  return {
    items: page.map((a) => ({
      _id: a._id, title: a.title, description: a.description, courseId: a.courseId,
      courseTitle: db.courses.findById(a.courseId)?.title || a.courseSnapshot?.title, publishedAt: a.publishedAt, playback: playbackOf(a),
    })),
    nextCursor: all.length > lim ? encodeCursor(page[page.length - 1]) : null,
    channelUrl: config.youtube.channelUrl,
  };
}

function recordView(user, assetId) {
  if (!isValidId(assetId)) throw E.badRequest('INVALID_ID', '短片識別碼格式錯誤');
  const a = getDb().shortAssets.findById(assetId);
  if (!a || a.status !== 'published') throw E.notFound('SHORT_NOT_FOUND', '找不到短片');
  const course = getDb().courses.findById(a.courseId);
  if (!access.studentCanRead(user._id, course)) throw E.forbidden('COURSE_ACCESS_DENIED', '沒有此短片的觀看權限');
  logEvent('short_view', { userId: user._id, courseId: a.courseId, meta: { assetId } });
  return { recorded: true };
}

module.exports = {
  REASON_CODES, uploadAsset, retryUpload, listForScript, reviewList, getOne, review, publish, tryPublish,
  listStudentShorts, recordView, present, encodeCursor, decodeCursor,
};
