'use strict';
/**
 * 影片服務（UC-03、FR-08～FR-11）：多影片批次上傳、YouTube 連結、字幕附檔、
 * 狀態查詢、重試、跨課程掛載/解除、刪除（一併移除片段與 FAQ 快取，YouTube 轉私人）。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config');
const { getDb, isValidId } = require('../db');
const { E } = require('../utils/errors');
const { inspectVideoContainer, VIDEO_EXT, SUBTITLE_EXT } = require('../utils/media');
const { assertCanManageCourse, canManage } = require('./courseAccess.service');
const processing = require('./videoProcessing.service');
const faqCache = require('./faqCache.service');
const youtube = require('./youtubeUpload.service');
const { dirs } = require('../middleware/upload.middleware');

const stem = (name) => path.basename(String(name || ''), path.extname(String(name || ''))).trim();

function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function moveFile(src, destDir) {
  const name = path.basename(src);
  const dest = path.join(destDir, name);
  try { fs.renameSync(src, dest); } catch { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
  return name;
}

function newProcessing() {
  return { status: 'queued', stage: 'queued', attempts: 0, queuedAt: new Date().toISOString(), startedAt: null, completedAt: null, failedAt: null, error: null };
}

/** 播放資訊：真 YouTube → iframe；本機檔 → /uploads；示範影片 → /demo-media 動畫（沒有影片檔時用逐字稿播放器） */
function playbackOf(v) {
  const ytId = v.source?.youtubeVideoId
    || (v.youtubeUpload?.status === 'uploaded' && !v.youtubeUpload?.simulated ? v.youtubeUpload.youtubeVideoId : null);
  if (ytId) return { kind: 'youtube', youtubeId: ytId, url: `https://www.youtube.com/watch?v=${ytId}` };
  if (v.source?.type === 'demo' && v.source.mediaFile) {
    const url = `/demo-media/${encodeURIComponent(v.source.mediaFile)}`;
    return { kind: 'file', url, poster: url.replace(/\.mp4$/, '.jpg') };
  }
  if (v.source?.filePath) return { kind: 'file', url: `/uploads/videos/${encodeURIComponent(v.source.filePath.split('/').pop())}` };
  return { kind: 'transcript' };
}

function youtubeLinkAt(v, sec) {
  const p = playbackOf(v);
  return p.kind === 'youtube' ? `https://youtu.be/${p.youtubeId}?t=${Math.floor(sec || 0)}` : null;
}

function presentVideo(v, course) {
  const db = getDb();
  return {
    _id: v._id,
    title: v.title,
    courseId: v.courseId,
    ownerCourseTitle: db.courses.findById(v.courseId)?.title || null,
    mounted: course ? v.courseId !== course._id : false,
    sourceType: v.source?.type,
    originalName: v.source?.originalName || null,
    size: v.source?.size || null,
    youtubeUrl: v.source?.youtubeUrl || null,
    hasTranscript: !!v.transcript,
    durationSec: v.durationSec || null,
    processing: v.processing,
    youtubeUpload: v.youtubeUpload || null,
    segmentCount: v.segmentCount || 0,
    batchId: v.batchId || null,
    playback: playbackOf(v),
    uploaderId: v.uploaderId,
    createdAt: v.createdAt,
  };
}

function attachCourse(course, videoId) {
  getDb().courses.update(course._id, (d) => { d.videoIds = [...new Set([...(d.videoIds || []), videoId])]; });
}

/** 多影片批次上傳：逐檔檢查，部分失敗不回滾（圖 7-4-2） */
async function createBatch(user, courseId, { videoFiles = [], transcriptFiles = [], title }) {
  const course = assertCanManageCourse(user, courseId);
  if (!videoFiles.length) throw E.badRequest('VIDEO_FILES_REQUIRED', '請至少選擇一支影片');
  if (videoFiles.length > config.upload.maxBatch) throw E.badRequest('VIDEO_BATCH_TOO_LARGE', `一次最多上傳 ${config.upload.maxBatch} 支影片`);
  const db = getDb();
  const batch = db.videoBatches.insert({ courseId, createdBy: user._id, status: 'creating', items: [], mode: 'per-video' });
  const transcriptsByStem = new Map(transcriptFiles.map((t) => [stem(t.originalname).toLowerCase(), t]));
  const usedTranscripts = new Set();
  const existingHashes = new Set((course.videoIds || []).map((id) => db.videos.findById(id)?.source?.sha256).filter(Boolean));
  const created = [];

  for (const f of videoFiles) {
    const item = { fileName: f.originalname, size: f.size, status: 'failed', videoId: null, error: null };
    try {
      if (!VIDEO_EXT.test(f.originalname)) throw new Error('不是支援的影片格式（MP4、MOV、MKV）');
      if (f.size > config.upload.maxVideoMb * 1024 * 1024) throw new Error(`超過 ${config.upload.maxVideoMb} MB`);
      const check = inspectVideoContainer(f.path);
      if (!check.ok) throw new Error(check.reason);
      const hash = await sha256File(f.path);
      if (existingHashes.has(hash)) {
        item.status = 'duplicate';
        item.error = '與此課程既有影片重複';
        fs.promises.unlink(f.path).catch(() => {});
      } else {
        existingHashes.add(hash);
        const storedName = moveFile(f.path, dirs.videos);
        let transcript = null;
        let t = transcriptsByStem.get(stem(f.originalname).toLowerCase());
        if (!t && videoFiles.length === 1 && transcriptFiles.length === 1) [t] = transcriptFiles;
        if (t) {
          usedTranscripts.add(t);
          transcript = { fileName: moveFile(t.path, dirs.transcripts), originalName: t.originalname };
        }
        const vTitle = videoFiles.length === 1 && String(title || '').trim() ? String(title).trim().slice(0, 120) : stem(f.originalname).slice(0, 120) || '未命名影片';
        const v = db.videos.insert({
          courseId, uploaderId: user._id, title: vTitle, batchId: batch._id,
          source: { type: 'upload', filePath: `videos/${storedName}`, originalName: f.originalname, size: f.size, sha256: hash, mime: f.mimetype, container: check.container },
          transcript, durationSec: null, processing: newProcessing(), youtubeUpload: null, segmentCount: 0,
        });
        attachCourse(course, v._id);
        item.status = 'created';
        item.videoId = v._id;
        created.push(v._id);
      }
    } catch (err) {
      item.error = err.message;
      fs.promises.unlink(f.path).catch(() => {});
    }
    db.videoBatches.update(batch._id, (d) => { d.items.push(item); d.status = 'processing'; });
  }
  for (const t of transcriptFiles) if (!usedTranscripts.has(t)) fs.promises.unlink(t.path).catch(() => {});
  for (const id of created) processing.enqueue(id);
  return getBatch(user, batch._id);
}

function deriveBatchStatus(batch) {
  const db = getDb();
  let pending = 0; let ok = 0; let bad = 0;
  for (const it of batch.items) {
    if (it.status !== 'created') { bad += 1; continue; }
    const v = db.videos.findById(it.videoId);
    const st = v?.processing?.status;
    if (!v) bad += 1;
    else if (st === 'completed') ok += 1;
    else if (st === 'failed') bad += 1;
    else pending += 1;
  }
  if (!batch.items.length) return 'creating';
  if (pending) return 'processing';
  if (ok && !bad) return 'completed';
  if (bad && !ok) return 'failed';
  return 'partial';
}

function getBatch(user, batchId) {
  if (!isValidId(batchId)) throw E.badRequest('INVALID_ID', '批次識別碼格式錯誤');
  const db = getDb();
  const batch = db.videoBatches.findById(batchId);
  if (!batch) throw E.notFound('VIDEO_BATCH_NOT_FOUND', '找不到上傳批次');
  const course = db.courses.findById(batch.courseId);
  if (!(user.role === 'admin' || batch.createdBy === user._id || (course && canManage(user, course)))) {
    throw E.forbidden('VIDEO_BATCH_FORBIDDEN', '沒有此批次的存取權');
  }
  const status = deriveBatchStatus(batch);
  if (status !== batch.status) db.videoBatches.update(batch._id, { status });
  const items = batch.items.map((it) => {
    const v = it.videoId ? db.videos.findById(it.videoId) : null;
    return { ...it, video: v ? presentVideo(v, course) : null };
  });
  return { _id: batch._id, courseId: batch.courseId, courseTitle: course?.title || null, status, items, createdAt: batch.createdAt };
}

function listMyBatches(user, limit = 5) {
  const db = getDb();
  return db.videoBatches.find({ createdBy: user._id }, { sort: { createdAt: -1 }, limit }).map((b) => getBatch(user, b._id));
}

function parseYoutubeId(url) {
  const s = String(url || '').trim();
  const m = s.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#/].*)?$/)
    || s.match(/^([A-Za-z0-9_-]{11})$/);
  return m ? m[1] : null;
}

async function fetchYoutubeTitle(id) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const j = await res.json();
    return j.title || null;
  } catch { return null; }
}

async function createFromYoutube(user, courseId, { url, title, transcriptText, transcriptFile }) {
  const course = assertCanManageCourse(user, courseId);
  const ytId = parseYoutubeId(url);
  if (!ytId) throw E.badRequest('YOUTUBE_URL_INVALID', 'YouTube 網址無效');
  const db = getDb();
  const dup = (course.videoIds || []).map((id) => db.videos.findById(id)).find((v) => v?.source?.youtubeVideoId === ytId);
  if (dup) throw E.conflict('YOUTUBE_DUPLICATE', '此課程已加入相同的 YouTube 影片');
  let transcript = null;
  if (transcriptFile) {
    if (!SUBTITLE_EXT.test(transcriptFile.originalname)) throw E.badRequest('TRANSCRIPT_FORMAT_INVALID', '逐字稿僅支援 .srt、.vtt、.txt');
    transcript = { fileName: moveFile(transcriptFile.path, dirs.transcripts), originalName: transcriptFile.originalname };
  } else if (String(transcriptText || '').trim()) {
    const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`;
    fs.writeFileSync(path.join(dirs.transcripts, name), String(transcriptText), 'utf8');
    transcript = { fileName: name, originalName: '貼上的逐字稿.txt' };
  }
  const t = String(title || '').trim() || (await fetchYoutubeTitle(ytId)) || `YouTube 影片 ${ytId}`;
  const v = db.videos.insert({
    courseId, uploaderId: user._id, title: t.slice(0, 120), batchId: null,
    source: { type: 'youtube', youtubeUrl: `https://www.youtube.com/watch?v=${ytId}`, youtubeVideoId: ytId },
    transcript, durationSec: null, processing: newProcessing(), youtubeUpload: null, segmentCount: 0,
  });
  attachCourse(course, v._id);
  processing.enqueue(v._id);
  return presentVideo(v, course);
}

function getManageableVideo(user, videoId) {
  if (!isValidId(videoId)) throw E.badRequest('INVALID_ID', '影片識別碼格式錯誤');
  const v = processing.getVideoOr404(videoId);
  const db = getDb();
  const owner = db.courses.findById(v.courseId);
  const containing = processing.coursesContaining(videoId);
  if (user.role === 'admin' || (owner && canManage(user, owner)) || containing.some((c) => canManage(user, c))) return v;
  throw E.forbidden('VIDEO_FORBIDDEN', '只有課程教師或管理員可以管理此影片');
}

function listCourseVideos(user, courseId) {
  const course = assertCanManageCourse(user, courseId);
  const db = getDb();
  return (course.videoIds || []).map((id) => db.videos.findById(id)).filter(Boolean).map((v) => presentVideo(v, course));
}

function getVideoStatus(user, videoId) {
  const v = getManageableVideo(user, videoId);
  return presentVideo(v, getDb().courses.findById(v.courseId));
}

function retry(user, videoId) {
  getManageableVideo(user, videoId);
  return presentVideo(processing.retry(videoId));
}

function attachTranscript(user, videoId, { file, text }) {
  const v = getManageableVideo(user, videoId);
  if (v.processing?.status === 'processing') throw E.conflict('VIDEO_PROCESSING_IN_PROGRESS', '影片處理中，請待處理結束後再附加逐字稿');
  let transcript;
  if (file) {
    if (!SUBTITLE_EXT.test(file.originalname)) {
      fs.promises.unlink(file.path).catch(() => {});
      throw E.badRequest('TRANSCRIPT_FORMAT_INVALID', '逐字稿僅支援 .srt、.vtt、.txt');
    }
    transcript = { fileName: moveFile(file.path, dirs.transcripts), originalName: file.originalname };
  } else if (String(text || '').trim()) {
    const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.txt`;
    fs.writeFileSync(path.join(dirs.transcripts, name), String(text), 'utf8');
    transcript = { fileName: name, originalName: '貼上的逐字稿.txt' };
  } else throw E.badRequest('TRANSCRIPT_REQUIRED', '請上傳字幕檔或貼上逐字稿');
  const updated = getDb().videos.update(videoId, { transcript });
  // 失敗的影片補上逐字稿後自動重新排入處理
  if (updated.processing?.status === 'failed') return presentVideo(processing.retry(videoId));
  return presentVideo(updated);
}

function retryYoutube(user, videoId) {
  const v = getManageableVideo(user, videoId);
  if (v.source?.type !== 'upload') throw E.conflict('YOUTUBE_UPLOAD_RETRY_NOT_ALLOWED', '只有本機上傳的影片需要上傳 YouTube');
  if (v.processing?.status !== 'completed') throw E.conflict('YOUTUBE_UPLOAD_RETRY_NOT_ALLOWED', '影片處理完成後才會上傳 YouTube');
  youtube.assertRetryAllowed(v.youtubeUpload);
  const p = v.source.filePath ? path.join(config.uploadDir, v.source.filePath) : null;
  if (!p || !fs.existsSync(p)) throw E.conflict('VIDEO_SOURCE_MISSING', '本機影片檔已不存在，無法重新上傳');
  processing.scheduleYoutubeUpload(videoId);
  return presentVideo(getDb().videos.findById(videoId));
}

/** 掛載既有影片至另一門可管理的課程（不重新上傳、不重新處理） */
function mount(user, videoId, targetCourseId) {
  const v = getManageableVideo(user, videoId);
  const target = assertCanManageCourse(user, targetCourseId);
  if ((target.videoIds || []).includes(videoId)) throw E.conflict('VIDEO_ALREADY_MOUNTED', '此影片已在該課程中');
  const db = getDb();
  if (v.source?.youtubeVideoId) {
    const dup = (target.videoIds || []).map((id) => db.videos.findById(id)).find((x) => x?.source?.youtubeVideoId === v.source.youtubeVideoId);
    if (dup) throw E.conflict('YOUTUBE_DUPLICATE', '該課程已有相同的 YouTube 影片');
  }
  attachCourse(target, videoId);
  faqCache.invalidateCourse(target._id);
  return presentVideo(db.videos.findById(videoId), db.courses.findById(target._id));
}

function unmount(user, videoId, courseId) {
  const course = assertCanManageCourse(user, courseId);
  if (!isValidId(videoId)) throw E.badRequest('INVALID_ID', '影片識別碼格式錯誤');
  if (!(course.videoIds || []).includes(videoId)) throw E.notFound('VIDEO_NOT_IN_COURSE', '此影片不在課程中');
  const v = processing.getVideoOr404(videoId);
  if (v.courseId === courseId) throw E.conflict('VIDEO_UNMOUNT_OWNER', '影片原屬此課程，若要移除請改用刪除');
  getDb().courses.update(courseId, (d) => { d.videoIds = d.videoIds.filter((id) => id !== videoId); });
  faqCache.invalidateCourse(courseId);
  return { unmounted: true };
}

/** 刪除影片：先清 FAQ（失敗則不刪），再移除課程掛載、片段、本機檔，YouTube 轉私人 */
async function deleteVideo(user, videoId) {
  const v = getManageableVideo(user, videoId);
  const db = getDb();
  const owner = db.courses.findById(v.courseId);
  if (user.role !== 'admin' && !(owner && canManage(user, owner))) {
    throw E.forbidden('VIDEO_DELETE_FORBIDDEN', '只有影片所屬課程的教師或管理員可以刪除影片；掛載的影片請改用「解除」');
  }
  if (v.processing?.status === 'processing') throw E.conflict('VIDEO_PROCESSING_IN_PROGRESS', '影片處理中，請待處理結束後再刪除');
  const containing = processing.coursesContaining(videoId);
  try {
    faqCache.invalidateCourses(containing.map((c) => c._id));
  } catch (err) {
    throw E.unavailable('FAQ_INVALIDATION_FAILED', '清除 FAQ 快取失敗，影片未刪除，可安全重試');
  }
  db.store.transaction(() => {
    for (const c of containing) db.courses.update(c._id, (d) => { d.videoIds = d.videoIds.filter((id) => id !== videoId); });
    db.segments.deleteMany({ videoId });
    db.videos.delete(videoId);
  });
  if (v.youtubeUpload?.youtubeVideoId) await youtube.setPrivacy(v.youtubeUpload.youtubeVideoId, 'private');
  for (const rel of [v.source?.filePath, v.transcript ? `transcripts/${v.transcript.fileName}` : null]) {
    if (rel) fs.promises.unlink(path.join(config.uploadDir, rel)).catch(() => {});
  }
  return { deleted: true, affectedCourses: containing.length };
}

/** 供 Pipeline 取得工作資訊（內部 webhook） */
function jobInfo(videoId) {
  const v = processing.getVideoOr404(videoId);
  return {
    videoId: v._id,
    title: v.title,
    sourceType: v.source?.type,
    sourcePath: v.source?.filePath ? path.join(config.uploadDir, v.source.filePath) : null,
    mime: v.source?.mime || null,
    transcriptPath: v.transcript ? path.join(dirs.transcripts, v.transcript.fileName) : null,
    transcriptName: v.transcript?.originalName || null,
  };
}

module.exports = {
  createBatch, getBatch, listMyBatches, createFromYoutube, listCourseVideos, getVideoStatus, retry, attachTranscript,
  retryYoutube, mount, unmount, deleteVideo, jobInfo, presentVideo, playbackOf, youtubeLinkAt, parseYoutubeId, getManageableVideo,
};
