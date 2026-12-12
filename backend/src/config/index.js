'use strict';
/**
 * 執行期設定：讀取 backend/.env（若存在），再以環境變數覆寫。
 * 所有數值都有預設值，本機不需外部金鑰即可啟動（外部服務自動降級為本機模擬）。
 */
const path = require('node:path');
const fs = require('node:fs');
const { resolveSecrets } = require('../utils/localSecrets');

const BACKEND_ROOT = path.resolve(__dirname, '..', '..');
const envFile = process.env.FOCUSFLOW_ENV_FILE || path.join(BACKEND_ROOT, '.env');
if (fs.existsSync(envFile) && !process.env.FOCUSFLOW_SKIP_ENV_FILE) {
  try { process.loadEnvFile(envFile); } catch (err) { console.warn('[config] 無法讀取 .env：', err.message); }
}

const str = (k, d = '') => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const num = (k, d) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== '' && process.env[k] !== undefined ? v : d;
};
const bool = (k, d) => {
  const v = process.env[k];
  if (v === undefined || v === '') return d;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
};

const NODE_ENV = str('NODE_ENV', 'development');
const DATA_DIR = path.resolve(BACKEND_ROOT, str('DATA_DIR', './data'));
const secrets = resolveSecrets(['JWT_SECRET', 'PROCESSING_SECRET'], DATA_DIR);

const config = {
  env: NODE_ENV,
  isProd: NODE_ENV === 'production',
  isTest: NODE_ENV === 'test',
  port: num('PORT', 4000),
  appBaseUrl: str('APP_BASE_URL', `http://localhost:${num('PORT', 4000)}`),
  backendRoot: BACKEND_ROOT,
  dataDir: DATA_DIR,
  dbFile: path.join(DATA_DIR, str('DB_FILE', 'focusflow.db')),
  uploadDir: path.join(DATA_DIR, 'uploads'),
  frontendDist: path.resolve(BACKEND_ROOT, '..', 'frontend', 'dist'),
  demoMediaDir: path.resolve(BACKEND_ROOT, 'demo-media'),
  corsOrigins: str('CORS_ORIGINS', 'http://localhost:5173,http://localhost:4000,http://127.0.0.1:4000,http://127.0.0.1:5173')
    .split(',').map((s) => s.trim()).filter(Boolean),

  jwt: {
    secret: secrets.JWT_SECRET,
    expiresIn: str('JWT_EXPIRES_IN', '7d'),
  },
  processingSecret: secrets.PROCESSING_SECRET,

  auth: {
    loginMaxAttempts: num('LOGIN_MAX_ATTEMPTS', 5),
    loginWindowMin: num('LOGIN_WINDOW_MIN', 15),
    loginLockMin: num('LOGIN_LOCK_MIN', 15),
    passwordMinLength: 8,
    resetCodeTtlMin: num('RESET_CODE_TTL_MIN', 10),
    resetMaxAttempts: 5,
    resetResendSec: num('RESET_RESEND_SEC', 60),
    guestDailyLimit: num('GUEST_DAILY_LIMIT', 300), // 每天最多建立幾個訪客帳號
  },

  qa: {
    maxQuestionLength: num('MAX_QUESTION_LENGTH', 50),
    dailyAskLimit: num('DAILY_ASK_LIMIT', 5),
    topK: num('QA_TOP_K', 15),
    faqEnabled: bool('FAQ_CACHE_ENABLED', true),
    faqSimilarity: num('FAQ_SIMILARITY_THRESHOLD', 0.95),
    faqCapacityPerCourse: num('FAQ_CAPACITY_PER_COURSE', 200),
    maxConversationTurns: num('MAX_CONVERSATION_TURNS', 4),
    monthlyTokenQuotaGlobal: num('MONTHLY_TOKEN_QUOTA_GLOBAL', 5_000_000),
    monthlyTokenQuotaPerUser: num('MONTHLY_TOKEN_QUOTA_PER_USER', 200_000),
    noAnswerText: '目前資料庫片段不足以回答這個問題。',
  },

  ai: {
    geminiApiKey: str('GEMINI_API_KEY', ''),
    embeddingProvider: str('EMBEDDING_PROVIDER', 'auto'), // auto | gemini | local
    answerProvider: str('ANSWER_PROVIDER', 'auto'), // auto | gemini | template
    geminiEmbeddingModel: str('GEMINI_EMBEDDING_MODEL', 'gemini-embedding-001'),
    geminiEmbeddingDims: num('GEMINI_EMBEDDING_DIMS', 768),
    geminiAnswerModel: str('GEMINI_ANSWER_MODEL', 'gemini-3.5-flash-lite'),
    localEmbeddingDims: 512,
    requestTimeoutMs: num('AI_TIMEOUT_MS', 45000),
  },

  pipeline: {
    concurrency: num('PIPELINE_CONCURRENCY', 2),
    stageDelayMs: num('PIPELINE_STAGE_DELAY_MS', 900),
    segmentMaxChars: num('SEGMENT_MAX_CHARS', 220),
    segmentMaxSentences: num('SEGMENT_MAX_SENTENCES', 6),
    segmentMaxSeconds: num('SEGMENT_MAX_SECONDS', 45),
    whisperCommand: str('WHISPER_COMMAND', ''),
    geminiStt: bool('GEMINI_STT_ENABLED', true),
  },

  upload: {
    maxVideoMb: num('UPLOAD_MAX_MB', 500),
    maxBatch: 10,
    avatarMaxBytes: 1024 * 1024,
    feedbackMaxBytes: 10 * 1024 * 1024,
    feedbackMaxFiles: 3,
    rosterMax: 200,
  },

  line: {
    channelSecret: str('LINE_CHANNEL_SECRET', 'focusflow-dev-line-secret'),
    accessToken: str('LINE_CHANNEL_ACCESS_TOKEN', ''),
    basicId: str('LINE_BOT_BASIC_ID', '@focusflow'),
    apiBase: str('LINE_API_BASE', 'https://api.line.me'),
    bindTokenTtlMin: 10,
    maxCourseButtons: 4,
  },

  mail: {
    host: str('SMTP_HOST', ''),
    port: num('SMTP_PORT', 587),
    user: str('SMTP_USER', ''),
    pass: str('SMTP_PASS', ''),
    from: str('SMTP_FROM', 'FocusFlow <no-reply@focusflow.local>'),
    devOutbox: bool('DEV_MAIL_OUTBOX', NODE_ENV !== 'production'),
  },

  youtube: {
    // disabled：不上傳；mock：本機模擬（不連外，影片由本機播放）；live：以 OAuth 憑證上傳 YouTube
    mode: str('YOUTUBE_UPLOAD_MODE', NODE_ENV === 'production' ? 'disabled' : 'mock'),
    clientId: str('YOUTUBE_CLIENT_ID', ''),
    clientSecret: str('YOUTUBE_CLIENT_SECRET', ''),
    refreshToken: str('YOUTUBE_REFRESH_TOKEN', ''),
    maxAttempts: num('YOUTUBE_UPLOAD_MAX_ATTEMPTS', 3),
    mockDelayMs: num('YOUTUBE_MOCK_DELAY_MS', 1500),
    channelUrl: str('YOUTUBE_CHANNEL_URL', 'https://www.youtube.com/'),
  },

  features: {
    shortScripts: bool('SHORT_SCRIPT_AUTOMATION_ENABLED', true),
    devTools: bool('DEV_TOOLS_ENABLED', NODE_ENV !== 'production'),
    guestLogin: bool('GUEST_LOGIN_ENABLED', NODE_ENV !== 'production'), // 免註冊體驗示範課程（現場掃 QR code 用）
    surveyUrl: str('FEEDBACK_SURVEY_URL', ''),
  },

  shorts: {
    minAsks: num('SHORT_TOPIC_MIN_ASKS', 1),
    evidenceTopK: num('SHORT_EVIDENCE_TOP_K', 6),
    minEvidence: num('SHORT_MIN_EVIDENCE', 2),
    generationRetries: 2,
    pageSize: 12,
  },
};

config.ai.useGeminiEmbedding = config.ai.embeddingProvider === 'gemini'
  || (config.ai.embeddingProvider === 'auto' && !!config.ai.geminiApiKey);
config.ai.useGeminiAnswer = config.ai.answerProvider === 'gemini'
  || (config.ai.answerProvider === 'auto' && !!config.ai.geminiApiKey);

module.exports = config;
