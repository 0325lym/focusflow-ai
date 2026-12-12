'use strict';
/**
 * 30 秒展示影片的素材：用資料庫副本啟動系統，在無頭 Edge 真的操作一遍並截圖。
 * 不會動到 backend/data 的資料。問答使用目前設定的模型（有金鑰時為 Gemini）。
 *   node tools/promo/capture.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { launch } = require('../demo-media/cdp');

const ROOT = path.resolve(__dirname, '../..');
const BACKEND = path.join(ROOT, 'backend');
const WORK = path.join(__dirname, '.work');
const SHOTS = path.join(WORK, 'shots');
const DATA = path.join(WORK, 'data');
const W = 1440;
const H = 900;
const QUESTION = '怎麼減少 AI 幻覺？'; // 出處在第四講 1:21，片段開頭就在講答案
const ANSWER_AT = 81.2;
const OFF_TOPIC = '期末考會考哪些範圍？';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function copyDatabase() {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  const dest = path.join(DATA, 'focusflow.db');
  const src = new DatabaseSync(path.join(BACKEND, 'data/focusflow.db'), { readOnly: true });
  src.exec(`VACUUM INTO '${dest.replace(/\\/g, '/')}'`);
  src.close();
}

async function main() {
  copyDatabase();
  process.env.DATA_DIR = DATA;
  process.env.FOCUSFLOW_NO_AUTO_SEED = '1';
  process.env.DEV_TOOLS_ENABLED = '0'; // 側邊欄不顯示開發工具
  const config = require(path.join(BACKEND, 'src/config'));
  if (path.resolve(config.dataDir) !== path.resolve(DATA)) throw new Error('沒有使用資料庫副本，停止');
  const { getDb } = require(path.join(BACKEND, 'src/db'));
  const { DEMO } = require(path.join(BACKEND, 'tests/helpers'));
  const server = require(path.join(BACKEND, 'src/app')).createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(`回答：${config.ai.useGeminiAnswer ? 'Gemini' : '本機模板'}`);

  fs.rmSync(SHOTS, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const shots = {};
  const b = await launch({ width: W, height: H, scale: 2 });
  const js = (s) => b.evaluate(s);
  const until = async (expr, what, ms = 40000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return; await sleep(100); }
    throw new Error(`等不到：${what}`);
  };
  /** 截圖並記下幾個元素的位置（CSS 像素），合成時用來放大和移動游標 */
  const shot = async (name, rects = {}) => {
    const r = {};
    for (const [k, sel] of Object.entries(rects)) {
      r[k] = await js(`(() => { const e = ${sel}; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
      if (!r[k]) throw new Error(`${name} 找不到 ${k}`);
    }
    fs.writeFileSync(path.join(SHOTS, `${name}.jpg`), await b.shot({ format: 'jpeg', quality: 90 }));
    shots[name] = { rects: r };
    return shots[name];
  };
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const last = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].at(-1)`;
  const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
  const click = async (expr) => {
    const p = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 });
  };
  const loginAs = async ([email, password, role, portal]) => {
    const r = await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, role, portal }) })).json();
    await b.open(`${base}/`);
    const key = await js(`(() => { const m = ${JSON.stringify(TOKEN_KEY)}; localStorage.clear(); sessionStorage.clear(); localStorage.setItem(m, ${JSON.stringify(r.data.token)}); return m; })()`);
    return key;
  };

  try {
    const db = getDb();
    const course = db.courses.find().find((c) => c.title.includes('AI 入門'));
    const videos = db.videos.find((v) => v.courseId === course._id);
    const lecture = (t) => videos.find((v) => v.title.includes(t))._id;

    // 學生：提問 → 回答 → 點出處 → 影片播放
    await loginAs(DEMO.student);
    await b.open(`${base}/student/courses/${course._id}?video=${lecture('第四講')}`);
    await until(q('.qa-input textarea'), '提問框');
    await until(q('.heat-track'), '熱區');
    await js(`${byText('.qa-head button', '新對話')}.click()`);
    await sleep(800);
    // 提問面板高度是「視窗高 − 100px」，捲到面板底部剛好入鏡
    const frame = () => js(`window.scrollTo(0, window.scrollY + ${q('.qa-panel')}.getBoundingClientRect().bottom - ${H - 14})`);
    await frame();
    const panel = { panel: q('.qa-panel'), input: q('.qa-input textarea'), send: q('.qa-input button'), video: q('.player-frame') };
    await shot('ask-00', panel);
    await js(`${q('.qa-input textarea')}.focus()`);
    const chars = [...QUESTION];
    for (let i = 0; i < chars.length; i += 1) {
      await b.send('Input.insertText', { text: chars[i] });
      await sleep(60);
      await shot(`ask-${String(i + 1).padStart(2, '0')}`, panel);
    }
    await click(q('.qa-input button'));
    await sleep(120);
    await shot('wait', panel);
    await until(`${last('.msg-bot .sources')}`, '回答', 60000);
    await sleep(500);
    console.log('回答：', await js(`${last('.msg-bot .answer')}.textContent`));
    await js(`${q('.qa-list')}.scrollTop = 0`);
    await sleep(200);
    await shot('answer', { ...panel, answer: last('.msg-bot .bubble') });
    await js(`(() => { const l = ${q('.qa-list')}; l.scrollTop += ${last('.msg-bot .sources')}.getBoundingClientRect().bottom - l.getBoundingClientRect().bottom + 8; })()`);
    await frame();
    await sleep(200);
    if (await js(`!!document.querySelector('.msg-bot .badge')`)) console.warn('⚠ 這題命中 FAQ 快取，不是模型即時回答');
    const source = `[...document.querySelectorAll('.msg-bot .sources > *')].find((e) => e.textContent.includes('01:21'))`;
    await shot('sources', { ...panel, source, user: last('.msg-user .bubble') });
    await click(source);
    await until(`${q('video')} && ${q('video')}.currentTime > 10 && !${q('video')}.seeking`, '影片跳轉');
    await js(`${q('video')}.playbackRate = 0.5`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 20 });
    const at = await js(`${q('video')}.currentTime`);
    if (Math.abs(at - ANSWER_AT) > 4) throw new Error(`跳到 ${at} 秒，不是 ${ANSWER_AT} 秒`);
    await frame();
    const frames = [];
    for (let i = 0; i < 80; i += 1) {
      const name = `play-${String(i).padStart(2, '0')}`;
      const t = await js(`${q('video')}.currentTime`);
      await shot(name, i ? {} : panel);
      frames.push({ name, t });
      if (t - frames[0].t > 4.2) break;
    }
    shots.play = { frames };
    console.log(`影片片段：${frames.length} 張，${frames[0].t.toFixed(1)}–${frames.at(-1).t.toFixed(1)} 秒`);

    // 教材沒講的
    await js(`${q('video')}.pause()`);
    await frame();
    await js(`${byText('.qa-head button', '新對話')}.click()`);
    await sleep(500);
    await js(`${q('.qa-input textarea')}.focus()`);
    await b.send('Input.insertText', { text: OFF_TOPIC });
    await sleep(150);
    await shot('off-ask', panel);
    await click(q('.qa-input button'));
    await until(`${last('.msg-bot .answer')}`, '拒答', 60000);
    await sleep(500);
    console.log('拒答：', await js(`${last('.msg-bot .answer')}.textContent`));
    await shot('off-answer', { ...panel, user: last('.msg-user .bubble'), answer: last('.msg-bot .bubble') });

    // 老師：提問熱區
    await loginAs(DEMO.teacher);
    await b.open(`${base}/teacher/courses/${course._id}/preview?video=${lecture('第二講')}`);
    await until(q('.heat-track'), '熱區');
    await sleep(800);
    const hot = `[...document.querySelectorAll('.heat-bin')].reduce((a, e) => { const n = (x) => Number(x.title.match(/被問 (\\d+)/)[1]); return n(e) > n(a) ? e : a; })`;
    await js(`${q('.heat')}.scrollIntoView({ block: 'center' })`);
    await sleep(300);
    const heat = { heat: q('.heat'), hot };
    await shot('heat', heat);
    await click(hot);
    await until(q('.heat-questions li'), '熱區題目');
    await js(`document.querySelector('video')?.pause()`);
    await sleep(400);
    await shot('heat-open', { ...heat, questions: q('.heat-questions') });

    // 管理員：評測結果
    await loginAs(DEMO.admin);
    await b.open(`${base}/admin/eval`);
    await until(byText('.page *', '引用正確'), '評測結果');
    await sleep(1200);
    const card = (t) => `[...document.querySelectorAll('.stat-grid > *')].find((e) => e.textContent.includes(${JSON.stringify(t)}))`;
    await shot('eval', { top1: card('Top-1 檢索命中率'), cite: card('引用正確率'), refuse: card('負向題正確拒答') });
    fs.writeFileSync(path.join(WORK, 'shots.json'), JSON.stringify({ width: W, height: H, shots }, null, 1));
    console.log(`完成：${Object.keys(shots).length} 張`);
  } catch (err) {
    fs.writeFileSync(path.join(WORK, 'error.jpg'), await b.shot({ format: 'jpeg', quality: 80 })); // 失敗當下的畫面
    throw err;
  } finally {
    await b.close();
    server.close();
    getDb().store.close();
    fs.rmSync(DATA, { recursive: true, force: true });
  }
}

let TOKEN_KEY = null;
{
  const src = fs.readFileSync(path.join(ROOT, 'frontend/src/api.js'), 'utf8');
  const m = src.match(/(?:TOKEN_KEY|KEY)\s*=\s*['"]([^'"]+)['"]/) || src.match(/localStorage\.(?:get|set)Item\(['"]([^'"]+)['"]/);
  if (!m) throw new Error('找不到前端存 token 的名稱');
  [, TOKEN_KEY] = m;
}
main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
