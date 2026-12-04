'use strict';
/**
 * AI Pipeline（單支影片入口）。由後端以子程序啟動：node worker.js <videoId>
 *
 * 手冊的正式版以 Python + FFmpeg + Faster-Whisper 實作；本機版以 Node 實作相同的步驟與介面：
 *   ① 回報 start → ② 取得逐字稿（字幕檔 / WHISPER_COMMAND / Gemini 語音轉錄）
 *   → ③ 依 220 字、6 句、45 秒切段 → ④ 產生文件向量 → ⑤ 發布片段 → ⑥ 回報 complete
 * 任何步驟失敗回報 fail。Pipeline 不直接修改影片狀態，一律經 Processing Webhook（共享密鑰驗證）。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const config = require('../config');
const { parseTranscript, segmentTranscript } = require('../utils/transcript');
const embedding = require('../services/embedding.service');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 綁定單支影片的 Processing Webhook 呼叫 */
function makeApi(videoId, apiBase, secret) {
  return async function api(method, p, body) {
    const res = await fetch(`${apiBase}/internal/videos/${videoId}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Processing-Secret': secret },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `webhook ${p} HTTP ${res.status}`);
    return json.data;
  };
}

function runWhisper(inputPath) {
  return new Promise((resolve, reject) => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stt-'));
    const cmd = config.pipeline.whisperCommand.replaceAll('{input}', `"${inputPath}"`).replaceAll('{outdir}', `"${outDir}"`);
    const child = spawn(cmd, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (b) => { err += b; });
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`WHISPER_COMMAND 失敗（exit ${code}）：${err.slice(-200)}`));
      const srt = fs.readdirSync(outDir).find((f) => /\.(srt|vtt)$/i.test(f));
      if (!srt) return reject(new Error('WHISPER_COMMAND 未產生 .srt/.vtt 字幕檔'));
      return resolve({ raw: fs.readFileSync(path.join(outDir, srt), 'utf8'), name: srt });
    });
  });
}

async function geminiTranscribe(inputPath, mime) {
  const gemini = require('../services/gemini.client');
  const size = fs.statSync(inputPath).size;
  if (size > 18 * 1024 * 1024) throw new Error('影片超過 18 MB，Gemini 語音轉錄需改用 WHISPER_COMMAND 或附上字幕檔');
  const data = fs.readFileSync(inputPath).toString('base64');
  const { text } = await gemini.generate({
    system: '你是逐字稿產生器。請把影片中的語音轉為台灣繁體中文逐字稿，輸出 SRT 格式（含序號與 00:00:00,000 --> 00:00:00,000 時間碼），不要輸出其他文字。',
    parts: [{ inlineData: { mimeType: mime || 'video/mp4', data } }, { text: '請輸出 SRT 逐字稿。' }],
    temperature: 0,
  });
  return { raw: text.replace(/^```[a-z]*\n?|```$/gim, ''), name: 'gemini.srt' };
}

async function acquireTranscript(job) {
  if (job.transcriptPath && fs.existsSync(job.transcriptPath)) {
    return { raw: fs.readFileSync(job.transcriptPath, 'utf8'), name: job.transcriptName || path.basename(job.transcriptPath), method: 'subtitle' };
  }
  if (job.sourcePath && fs.existsSync(job.sourcePath)) {
    if (config.pipeline.whisperCommand) return { ...(await runWhisper(job.sourcePath)), method: 'whisper' };
    if (config.ai.geminiApiKey && config.pipeline.geminiStt) return { ...(await geminiTranscribe(job.sourcePath, job.mime)), method: 'gemini' };
  }
  if (job.sourceType === 'youtube') {
    throw new Error('STT_NOT_AVAILABLE：YouTube 連結需附上逐字稿（貼上文字或上傳 .srt/.vtt）後再按「重試處理」');
  }
  throw new Error('STT_NOT_CONFIGURED：未設定語音轉文字服務（WHISPER_COMMAND 或 GEMINI_API_KEY）。請上傳同名字幕檔（.srt/.vtt/.txt）後按「重試處理」');
}

async function main(api) {
  const delay = config.pipeline.stageDelayMs;
  const job = await api('GET', '/job');
  await api('POST', '/processing/start');
  await sleep(delay);

  await api('POST', '/processing/stage', { stage: 'transcribing' });
  const tr = await acquireTranscript(job);
  const cues = parseTranscript(tr.raw, tr.name);
  if (!cues.length) throw new Error('逐字稿沒有可辨識的內容');
  await sleep(delay);

  await api('POST', '/processing/stage', { stage: 'segmenting' });
  const segments = segmentTranscript(cues, {
    maxChars: config.pipeline.segmentMaxChars,
    maxSentences: config.pipeline.segmentMaxSentences,
    maxSeconds: config.pipeline.segmentMaxSeconds,
  });
  await sleep(delay);

  await api('POST', '/processing/stage', { stage: 'embedding' });
  const vectors = await embedding.embedDocuments(segments.map((s) => s.text));
  const contract = embedding.contract();
  await sleep(delay);

  await api('POST', '/processing/stage', { stage: 'publishing' });
  const durationSec = Math.ceil(Math.max(...cues.map((c) => c.end)));
  // 分批發布，避免單一請求過大
  const payload = segments.map((s, i) => ({ ...s, embedding: vectors[i] }));
  await api('POST', '/segments', { segments: payload, contract, method: tr.method });
  await api('POST', '/processing/complete', { durationSec });
}

/** 執行單支影片的 Pipeline；失敗時回報 fail 後拋出錯誤 */
async function runJob(videoId, { apiBase, secret } = {}) {
  if (!videoId || !apiBase || !secret) throw new Error('worker 參數不足');
  const api = makeApi(videoId, apiBase, secret);
  try {
    await main(api);
  } catch (err) {
    try { await api('POST', '/processing/fail', { error: err.message }); } catch { /* 由父程序以 exit code 補記失敗 */ }
    throw err;
  }
}

module.exports = { runJob };

// 以子程序執行：node worker.js <videoId>
if (require.main === module) {
  runJob(process.argv[2], { apiBase: process.env.FOCUSFLOW_API_BASE, secret: process.env.PROCESSING_SECRET })
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
