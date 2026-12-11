'use strict';
/**
 * 示範資料（npm run seed / npm run seed:reset）。
 * 伺服器啟動時若資料庫沒有任何使用者，會自動執行 ensureBaseline()。
 *
 * 示範帳號（僅供本機開發／展示，正式環境請改用管理員建立帳號並刪除示範帳號）：
 *   管理員  admin@focusflow.local     / Admin1234      （從 /admin 登入）
 *   教師    teacher@focusflow.local   / Teacher1234
 *   教師    teacher2@focusflow.local  / Teacher1234
 *   學生    student@focusflow.local   / Student1234
 *   學生    student2@focusflow.local  / Student1234
 *   學生    student3@focusflow.local  / Student1234
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { getDb, COLLECTIONS } = require('../db');
const { hashPassword } = require('../services/auth.service');
const embedding = require('../services/embedding.service');
const { segmentTranscript } = require('../utils/transcript');
const { demoMediaFor } = require('./demoMedia');
const { dirs } = require('../middleware/upload.middleware');
const content = require('./demoContent');

const DEMO_USERS = [
  { key: 'admin', name: '系統管理員', email: 'admin@focusflow.local', password: 'Admin1234', role: 'admin' },
  { key: 'teacher', name: '林老師', email: 'teacher@focusflow.local', password: 'Teacher1234', role: 'teacher' },
  { key: 'teacher2', name: '張老師', email: 'teacher2@focusflow.local', password: 'Teacher1234', role: 'teacher' },
  { key: 'student', name: '王小明', email: 'student@focusflow.local', password: 'Student1234', role: 'student' },
  { key: 'student2', name: '李小華', email: 'student2@focusflow.local', password: 'Student1234', role: 'student' },
  { key: 'student3', name: '陳大文', email: 'student3@focusflow.local', password: 'Student1234', role: 'student' },
];

const ENROLL = { ai: ['student', 'student2'], cv: ['student', 'student3'] };

// 預先提問（回填到過去 1～14 天，不占用今天的提問額度），讓儀表板、提問熱區、FAQ 與短影音候選主題有資料。
// 每門課集中幾個學生容易卡住的觀念（熱區才看得出高峰）；重複的題目會命中 FAQ 快取；最後幾題是課程沒講到的。
// 每位學生同一天最多 2～3 題（每日上限 5 題）。
const SAMPLE_QUESTIONS = [
  // AI 入門：過度擬合（第二講）
  { course: 'ai', who: 'student', q: '什麼是過度擬合？', daysAgo: 13 },
  { course: 'ai', who: 'student2', q: '過度擬合要怎麼避免？', daysAgo: 12 },
  { course: 'ai', who: 'student2', q: '什麼是過度擬合？', daysAgo: 9 },
  { course: 'ai', who: 'student', q: '為什麼訓練時表現很好，遇到新資料就變差？', daysAgo: 8 },
  { course: 'ai', who: 'student', q: '過度擬合要怎麼避免？', daysAgo: 6 },
  { course: 'ai', who: 'student2', q: '模型把訓練資料背起來是什麼意思？', daysAgo: 4 },
  { course: 'ai', who: 'student', q: '什麼是過度擬合？', daysAgo: 2 },
  // AI 入門：監督式與非監督式（第二講）
  { course: 'ai', who: 'student', q: '監督式學習和非監督式學習差在哪？', daysAgo: 11 },
  { course: 'ai', who: 'student2', q: '監督式學習的標籤是什麼？', daysAgo: 10 },
  { course: 'ai', who: 'student', q: '分群屬於哪一種機器學習？', daysAgo: 7 },
  { course: 'ai', who: 'student2', q: '監督式學習和非監督式學習差在哪？', daysAgo: 5 },
  { course: 'ai', who: 'student2', q: '分類和迴歸有什麼不同？', daysAgo: 3 },
  { course: 'ai', who: 'student', q: 'AlphaGo 是用哪一種學習方法？', daysAgo: 3 },
  // AI 入門：反向傳播與黑盒子（第三講）
  { course: 'ai', who: 'student', q: '反向傳播是怎麼調整權重的？', daysAgo: 12 },
  { course: 'ai', who: 'student2', q: '學習率太大會怎麼樣？', daysAgo: 11 },
  { course: 'ai', who: 'student', q: '為什麼深度學習像黑盒子？', daysAgo: 9 },
  { course: 'ai', who: 'student2', q: '反向傳播是怎麼調整權重的？', daysAgo: 6 },
  { course: 'ai', who: 'student', q: '梯度下降法是什麼？', daysAgo: 5 },
  { course: 'ai', who: 'student2', q: '為什麼深度學習像黑盒子？', daysAgo: 2 },
  { course: 'ai', who: 'student2', q: 'CNN 和 RNN 各自擅長處理什麼？', daysAgo: 1 },
  // AI 入門：第一講、第四講
  { course: 'ai', who: 'student2', q: 'AI 這個名詞是什麼時候提出來的？', daysAgo: 14 },
  { course: 'ai', who: 'student', q: '弱人工智慧和強人工智慧差在哪？', daysAgo: 14 },
  { course: 'ai', who: 'student2', q: '規則式系統有什麼缺點？', daysAgo: 8 },
  { course: 'ai', who: 'student', q: '大型語言模型的原理是什麼？', daysAgo: 10 },
  { course: 'ai', who: 'student2', q: '注意力機制是什麼？', daysAgo: 13 },
  { course: 'ai', who: 'student2', q: '什麼是 RAG？', daysAgo: 7 },
  { course: 'ai', who: 'student', q: '生成式 AI 的幻覺是什麼？', daysAgo: 4 },
  { course: 'ai', who: 'student', q: '什麼是模型崩潰？', daysAgo: 1 },
  // AI 入門：課程沒講到
  { course: 'ai', who: 'student2', q: '老師的辦公室在哪裡？', daysAgo: 12 },
  { course: 'ai', who: 'student', q: '期末考會考哪些範圍？', daysAgo: 1 },

  // OpenCV：BGR 顏色與顯示（第一講）
  { course: 'cv', who: 'student', q: '為什麼 OpenCV 讀進來的顏色怪怪的？', daysAgo: 12 },
  { course: 'cv', who: 'student3', q: 'BGR 和 RGB 差在哪？', daysAgo: 10 },
  { course: 'cv', who: 'student3', q: '為什麼 OpenCV 讀進來的顏色怪怪的？', daysAgo: 6 },
  { course: 'cv', who: 'student', q: '用 matplotlib 顯示影像顏色不對怎麼辦？', daysAgo: 5 },
  { course: 'cv', who: 'student3', q: 'imshow 的視窗為什麼一閃就關掉？', daysAgo: 13 },
  { course: 'cv', who: 'student', q: '怎麼開啟電腦的攝影機？', daysAgo: 11 },
  // OpenCV：Canny 與濾波（第三講）
  { course: 'cv', who: 'student3', q: 'Canny 的兩個門檻值是做什麼的？', daysAgo: 11 },
  { course: 'cv', who: 'student', q: 'Canny 的兩個門檻值是做什麼的？', daysAgo: 8 },
  { course: 'cv', who: 'student3', q: '椒鹽雜訊要用哪一種濾波？', daysAgo: 7 },
  { course: 'cv', who: 'student', q: '做 Canny 之前為什麼要先模糊？', daysAgo: 4 },
  { course: 'cv', who: 'student3', q: 'Canny 的兩個門檻值是做什麼的？', daysAgo: 3 },
  { course: 'cv', who: 'student', q: 'Sobel 運算子是什麼？', daysAgo: 13 },
  // OpenCV：人臉偵測（第四講）
  { course: 'cv', who: 'student3', q: '怎麼用 OpenCV 做人臉偵測？', daysAgo: 9 },
  { course: 'cv', who: 'student', q: 'Haar 分類器有什麼缺點？', daysAgo: 6 },
  { course: 'cv', who: 'student3', q: 'minNeighbors 要怎麼設定？', daysAgo: 4 },
  { course: 'cv', who: 'student', q: '怎麼用 OpenCV 做人臉偵測？', daysAgo: 2 },
  { course: 'cv', who: 'student3', q: '偵測到人臉之後怎麼畫出方框？', daysAgo: 1 },
  // OpenCV：色彩空間與二值化（第二講）
  { course: 'cv', who: 'student3', q: 'HSV 適合用來做什麼？', daysAgo: 12 },
  { course: 'cv', who: 'student', q: '光線不均勻時二值化要怎麼做？', daysAgo: 9 },
  { course: 'cv', who: 'student3', q: 'Otsu 二值化是什麼？', daysAgo: 2 },
  { course: 'cv', who: 'student3', q: '灰階影像的像素值範圍是多少？', daysAgo: 8 },
  // OpenCV：課程沒講到
  { course: 'cv', who: 'student3', q: '這門課的作業要怎麼繳交？', daysAgo: 5 },
];

/** 依中文語速（約每秒 4.2 字）為每句產生時間軸 */
function buildCues(sentences) {
  let t = 2;
  return sentences.map((text) => {
    const dur = Math.max(3, [...text].length / 4.2);
    const cue = { start: Math.round(t * 100) / 100, end: Math.round((t + dur) * 100) / 100, text };
    t += dur + 0.6;
    return cue;
  });
}

function toSrt(cues) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const ts = (sec) => {
    const total = Math.round(sec * 1000);
    const h = Math.floor(total / 3600000);
    const m = Math.floor((total % 3600000) / 60000);
    const s = Math.floor((total % 60000) / 1000);
    return `${pad(h)}:${pad(m)}:${pad(s)},${pad(total % 1000, 3)}`;
  };
  return cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`).join('\n');
}

function daysAgoIso(days, hour = 20, minute = 0) {
  const d = new Date(Date.now() - days * 86400000);
  // 以台北時間的晚上時段為主，避免回填到「今天」
  d.setUTCHours(hour - 8, minute, 0, 0);
  return d.toISOString();
}

function resetAll() {
  const db = getDb();
  db.store.transaction(() => { for (const key of Object.keys(COLLECTIONS)) db[key].clear(); });
  for (const d of [dirs.videos, dirs.transcripts, dirs.shorts, dirs.tmp, dirs.feedback]) {
    for (const f of fs.readdirSync(d)) {
      try { fs.rmSync(path.join(d, f), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

async function createVideo(db, course, courseKey, teacher, v, index) {
  // 有產生好的動畫影片時，用影片旁白的真實時間軸；否則用估計的語速
  const media = demoMediaFor(`${courseKey}-${index + 1}`, v.sentences);
  const cues = media ? media.cues : buildCues(v.sentences);
  const segs = segmentTranscript(cues, {
    maxChars: config.pipeline.segmentMaxChars,
    maxSentences: config.pipeline.segmentMaxSentences,
    maxSeconds: config.pipeline.segmentMaxSeconds,
  });
  const vecs = await embedding.embedDocuments(segs.map((s) => s.text));
  const ctr = embedding.contract();
  const fileName = `demo-${course._id}-${index + 1}.srt`;
  fs.writeFileSync(path.join(dirs.transcripts, fileName), toSrt(cues), 'utf8');
  const durationSec = media ? media.durationSec : Math.ceil(cues[cues.length - 1].end + 2);
  const now = new Date().toISOString();
  const video = db.videos.insert({
    courseId: course._id, uploaderId: teacher._id, title: v.title, batchId: null,
    source: { type: 'demo', originalName: `${v.title}.srt`, ...(media ? { mediaFile: media.mediaFile } : {}) },
    transcript: { fileName, originalName: `${v.title}.srt` },
    durationSec,
    processing: { status: 'completed', stage: 'done', attempts: 1, queuedAt: now, startedAt: now, completedAt: now, failedAt: null, error: null },
    youtubeUpload: null, segmentCount: segs.length, demo: true,
  });
  db.store.transaction(() => {
    segs.forEach((s, i) => db.segments.insert({
      videoId: video._id, courseId: course._id, chunkId: `${video._id}-${String(i).padStart(4, '0')}`, order: i,
      startSec: s.startSec, endSec: s.endSec, text: s.text, embedding: vecs[i],
      embeddingModel: ctr.model, embeddingDims: ctr.dims, embeddingProvider: ctr.provider,
    }));
  });
  return video;
}

async function seedQuestions(db, users, courses, log) {
  const qa = require('../services/qa.service');
  let answered = 0;
  // 依時間先後提問：同一題第二次問才會命中第一次存下的 FAQ 快取
  const ordered = SAMPLE_QUESTIONS.map((item, i) => ({ ...item, i })).sort((a, b) => b.daysAgo - a.daysAgo || a.i - b.i);
  for (const item of ordered) {
    const user = db.users.findById(users[item.who]._id);
    const course = courses[item.course];
    const beforeLogs = new Set(db.usageLogs.scan({ type: 'ask' }).map((e) => e._id));
    try {
      const r = await qa.ask(user, { courseId: course._id, question: item.q, channel: 'web' });
      const when = daysAgoIso(item.daysAgo, 18 + (item.i % 5), (item.i * 7) % 60);
      if (r.questionId) db.questions.restamp(r.questionId, when);
      for (const e of db.usageLogs.scan({ type: 'ask' })) if (!beforeLogs.has(e._id)) db.usageLogs.restamp(e._id, when);
      if (r.status === 'answered') answered += 1;
    } catch (err) {
      log(`[seed] 示範提問失敗：${item.q}（${err.code || err.message}）`);
    }
  }
  return answered;
}

async function seedShortScript(db, teacher, course, log) {
  try {
    const shorts = require('../services/shortScript.service');
    const t = db.users.findById(teacher._id);
    const cands = shorts.buildCandidates(course._id);
    const target = cands.find((c) => c.topic.includes('過度擬合')) || cands[0];
    if (!target) return null;
    const script = await shorts.create(t, course._id, { topicKey: target.topicKey });
    return await shorts.generate(t, script._id);
  } catch (err) {
    log(`[seed] 示範短影音腳本略過：${err.code || err.message}`);
    return null;
  }
}

async function ensureBaseline({ log = () => {}, reset = false } = {}) {
  const db = getDb();
  if (reset) resetAll();
  if (db.users.count()) {
    log('[seed] 已有使用者資料，略過示範資料（如需重建請執行 npm run seed:reset）');
    return { skipped: true };
  }

  const users = {};
  for (const u of DEMO_USERS) {
    users[u.key] = db.users.insert({
      name: u.name, email: u.email, passwordHash: hashPassword(u.password), role: u.role, isActive: true,
      lineUserId: null, lineConversationState: 'idle', activeCourseId: null, lineHistory: [], hasAvatar: false,
      dailyAskLimit: null, tokenVersion: 0, demo: true,
    });
  }
  const teacher = users.teacher;

  const courses = {};
  for (const c of content) {
    const course = db.courses.insert({ title: c.title, description: c.description, status: c.status, teacherId: teacher._id, videoIds: [] });
    const videoIds = [];
    for (let i = 0; i < c.videos.length; i += 1) {
      const v = await createVideo(db, course, c.key, teacher, c.videos[i], i);
      videoIds.push(v._id);
    }
    courses[c.key] = db.courses.update(course._id, { videoIds });
  }
  // 第二位教師的草稿課程（學生看不到；可用來測試發布、掛載影片）
  courses.draft = db.courses.insert({
    title: '資料結構（籌備中）', description: '尚在準備中的課程，發布前學生看不到。可從其他課程掛載影片進來試試看。',
    status: 'draft', teacherId: users.teacher2._id, videoIds: [],
  });

  const now = new Date().toISOString();
  for (const [courseKey, studentKeys] of Object.entries(ENROLL)) {
    for (const sk of studentKeys) {
      db.enrollments.insert({
        studentId: users[sk]._id, courseId: courses[courseKey]._id, status: 'active', assignedBy: teacher._id, assignedAt: now,
        revokedBy: null, revokedAt: null, watchedVideoIds: [], openedVideoIds: [], progress: 0,
      });
    }
  }
  // 王小明已看完 AI 課第一講
  const en = db.enrollments.findOne({ studentId: users.student._id, courseId: courses.ai._id });
  const firstVideo = courses.ai.videoIds[0];
  db.enrollments.update(en._id, { watchedVideoIds: [firstVideo], openedVideoIds: [firstVideo], progress: 25 });

  for (const sk of ['student', 'student2', 'student3']) {
    db.notifications.insert({
      userId: users[sk]._id, type: 'announcement', title: '歡迎使用 FocusFlow', urgent: false, dedupeKey: `welcome-${users[sk]._id}`,
      body: '看課時遇到不懂的地方，直接在影片旁邊問 AI 助教，回答會附上可以點擊跳轉的影片時間點。也可以到「LINE 綁定」把助教加進 LINE。',
      link: '/student/courses', meta: {}, readAt: null,
    });
  }

  // 示範資料一律用本機模板產生：連續幾十次請求容易撞到 Gemini 免費額度上限，也確保 demo 一定有事先產生好的短影音腳本
  const useGemini = config.ai.useGeminiAnswer;
  config.ai.useGeminiAnswer = false;
  let answered;
  let script;
  try {
    answered = await seedQuestions(db, users, courses, log);
    script = await seedShortScript(db, teacher, courses.ai, log);
  } finally {
    config.ai.useGeminiAnswer = useGemini;
  }

  db.feedbacks.insert({
    userId: users.student2._id, role: 'student', category: 'ui', severity: 'low',
    description: '手機直式畫面時，影片下方的問答框有點小，希望可以放大。', page: '/student/courses',
    attachments: [], status: 'open', adminNote: '', handledBy: null, handledAt: null,
  });

  const summary = {
    users: db.users.count(), courses: db.courses.count(), videos: db.videos.count(), segments: db.segments.count(),
    questions: db.questions.count(), answered, faqs: db.faqs.count(), shortScript: script ? script.status : null,
  };
  log(`[seed] 完成：${JSON.stringify(summary)}`);
  log('[seed] 示範帳號請見 README.md 或 backend/src/scripts/seedDemo.js 檔頭');
  return summary;
}

module.exports = { ensureBaseline, DEMO_USERS };

if (require.main === module) {
  const reset = process.argv.includes('--reset');
  ensureBaseline({ log: console.log, reset })
    .then(() => { getDb().store.close(); process.exit(0); })
    .catch((err) => { console.error(err); process.exit(1); });
}
