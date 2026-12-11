# Demo 強化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 加上檢索過程、提問熱區、影片重點摘要、教師課程預覽、約 50 題示範提問與 demo 腳本，讓專題能完整 demo 給教授看。

**Architecture:** 後端在既有 service 層加三個能力：`qa.service` 產生並保存檢索 trace、新的 `heatmap.service` 從問答紀錄即時統計、新的 `summary.service` 產生並快取影片重點。前端沿用學生的 `CourseView`，加上 `manage` 模式給教師與管理員使用，並新增 `TracePanel`、`HeatStrip` 兩個元件。

**Tech Stack:** Node.js 22（Express、`node:sqlite`、`node:test`）、React 19、Vite 6。

**Spec:** `docs/superpowers/specs/2026-12-11-demo-features-design.md`

## Global Constraints

- 不新增任何 npm 套件；後端程式必須能在 GitHub Pages 的 Service Worker 執行，只能用 `pages/shims/` 已提供的 Node 模組（fs、path、crypto、events、buffer、os、sqlite）。
- 沒有 Gemini 金鑰時所有新功能都要能用。
- 介面文字一律台灣繁體中文。
- 數值：總分 = cos + 0.3 × lexical；trace 候選取前 `topK`（預設 15）；`preview` 取片段前 40 字；熱區 `binCount = 40`；管理者每段提問最多 20 筆；摘要 3～5 點，`clamp(round(片段數 / 2), 3, 5)`，片段少於 3 個時每片段一點；摘要文字上限 60 字。
- 學生拿到的熱區資料不可含提問內容或學生身分。
- 熱區只計 `askerRole === 'student'` 且 `status === 'answered'` 的提問。
- 既有 34 項測試必須維持通過。
- 每個任務完成後在 `feat/demo-features` 分支 commit 一次，不推送。

## Review Focus

1. 影片只有 1～2 個片段：摘要回傳等量的點，不補空點、不當掉（Task 4 測試）。
2. 提問來源指向已刪除的影片或超出影片長度的時間：熱區略過或夾到最後一段，不產生 NaN 或超出範圍的格（Task 3 測試）。
3. FAQ 命中的提問：熱區照樣計入（有 sources），trace 顯示 FAQ 相似度與門檻（Task 1、Task 3 測試）。
4. 舊對話訊息沒有 trace：重新載入對話時不顯示展開鈕，也不報錯（Task 1 測試 `messages` 回傳 `trace` 為 undefined 時前端的處理在 Task 2 驗證）。
5. 管理者預覽的課程含處理中或失敗的影片：只列處理完成的影片；全部未完成時顯示空狀態（Task 5 手動驗證）。

---

### Task 1: 檢索 trace（後端）

**Files:**
- Modify: `backend/src/services/qa.service.js`（`retrieve`、`ask`）
- Modify: `backend/src/services/conversation.service.js`（`runAsk` 寫入 assistant 訊息時帶 `trace`）
- Test: `backend/tests/course-qa.test.js`

**Interfaces:**
- Produces: `retrieve(course, queryVec, topK, queryText)` 回傳 `{ scored, scopeVideoCount, candidateCount, terms }`，`scored[i]` 在原欄位外多 `cos`、`lexical`、`matchedTerms: string[]`、`rank`（皆四捨五入到小數 4 位）。
- Produces: `ask()` 回傳物件與 `questions` 紀錄多一個 `trace`，形狀如下（`failed` 時沒有 trace）：

```js
{
  mode: 'retrieval' | 'faq',
  question, retrievalQuery, contextualized: boolean,
  terms: string[],
  embedding: { provider, model, dims },
  lexicalWeight: 0.3, topK, candidateCount, scopeVideoCount,
  candidates: [{ segmentId, videoId, videoTitle, startSec, endSec, preview, cos, lexical, matchedTerms, rank, used }],
  faq: null | { similarity, threshold, matchedQuestion },
}
```

- FAQ 模式：`candidates` 為空陣列，`faq` 有值；`matchedQuestion` 取快取紀錄的原始問題。
- 對話 API（`POST /conversations/:id/messages`、`GET .../messages`）的 assistant 訊息帶 `trace`。

- [ ] **Step 1: 寫失敗測試** `test('提問回傳檢索過程 trace：分數、關鍵詞與採用標記', ...)`

```js
const r = await s.req('POST', '/qa/ask', { token: st, body: { courseId: ai._id, question: '監督式學習的標籤是什麼？' } });
const t = r.data.trace;
assert.equal(t.mode, 'retrieval');
assert.ok(t.terms.length > 0);
assert.equal(t.lexicalWeight, 0.3);
assert.ok(t.candidates.length > 0 && t.candidates.length <= t.topK);
for (const c of t.candidates) {
  assert.ok(Math.abs(c.rank - (c.cos + 0.3 * c.lexical)) < 0.001);
  assert.ok([...c.preview].length <= 40);
}
assert.deepEqual(t.candidates.filter((c) => c.used).map((c) => c.segmentId).sort(), r.data.sources.map((x) => x.segmentId).sort());
const ranks = t.candidates.map((c) => c.rank);
assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a));
```

另一個測試 `test('FAQ 命中時 trace 顯示相似度與門檻', ...)`：同一題由兩位學生各問一次，第二次 `trace.mode === 'faq'`、`trace.faq.similarity >= trace.faq.threshold`、`trace.faq.threshold === 0.95`。
第三個測試 `test('對話訊息帶 trace', ...)`：建立對話、送出問題，`assistantMessage.trace.mode === 'retrieval'`，再 `GET messages` 取回同一則訊息時 `trace` 仍在。

- [ ] **Step 2: 執行確認失敗**：`cd backend; node --test tests/course-qa.test.js`，預期新測試因 `trace` 為 undefined 失敗。
- [ ] **Step 3: 實作**：`retrieve` 保留排序用的 `cos`、`lexical` 並用 `termOverlap` 之外另外列出命中的詞（`terms.filter((w) => text.toLowerCase().includes(w))`）；`ask` 組 trace，`used` 依 `gen.used` 的索引標記；`contextualized = retrievalQuery !== q`；`conversation.runAsk` 寫入 `trace: r.trace`。
- [ ] **Step 4: 執行確認通過**：`npm test`，預期 37 項全過。
- [ ] **Step 5: Commit**：`git commit -m "feat(qa): 保存並回傳檢索過程 trace"`

### Task 2: 檢索過程面板（前端）

**Files:**
- Create: `frontend/src/components/TracePanel.jsx`
- Modify: `frontend/src/components/QAPanel.jsx`（assistant 訊息下方掛 `TracePanel`）
- Modify: `frontend/src/styles.css`

**Interfaces:**
- Consumes: Task 1 的 `trace`；QAPanel 既有的 `onJump(source)`。
- Produces: `<TracePanel trace={trace} onJump={(seg) => void} />`，`trace` 為 falsy 時回傳 `null`。

- [ ] **Step 1: 實作 TracePanel**：預設收合，按鈕文字「🔍 檢索過程」／「收合檢索過程」。展開內容依序為：實際檢索句（`contextualized` 時加註「已補上前一題主題」）、關鍵詞 chips、向量資訊行「{model}・{dims} 維　從 {candidateCount} 個片段取前 {topK} 名」、公式行「總分 = cosine 相似度 + 0.3 × 關鍵詞命中率」、候選表格（欄位：#、片段〔影片標題 + 時間 + preview〕、cosine〔數值 + 長條〕、命中〔`matchedTerms.length`/`terms.length`〕、總分、採用 ✓）。點片段列呼叫 `onJump({ videoId, startSec })`。FAQ 模式改顯示一段文字：「與快取問題「{matchedQuestion}」的相似度 {similarity} ≥ 門檻 {threshold}，直接使用快取答案，不重新檢索。」
- [ ] **Step 2: 建置**：`cd frontend; npm run build`，預期無錯誤。
- [ ] **Step 3: 瀏覽器驗證**：本機 `npm start`，學生帳號在「AI 入門基礎課」提問，展開檢索過程，確認表格、公式、採用標記與點擊跳轉；重新整理後從對話紀錄開啟仍可展開；切到一則舊訊息（沒有 trace）時沒有展開鈕。
- [ ] **Step 4: Commit**：`git commit -m "feat(ui): 回答下方可展開檢索過程"`

### Task 3: 提問熱區（後端）

**Files:**
- Create: `backend/src/services/heatmap.service.js`
- Modify: `backend/src/routes/course.routes.js`（新增 `GET /courses/:courseId/videos/:videoId/heatmap`）
- Test: `backend/tests/unit.test.js`、`backend/tests/course-qa.test.js`

**Interfaces:**
- Produces: `buildHeatmap({ questions, videoId, durationSec, binCount = 40, includeQuestions = false })` → `{ durationSec, binSec, bins: [{ startSec, endSec, count, questions? }], max, total }`。純函式，`questions` 為問答紀錄陣列。
- Produces: `heatmapFor(user, courseId, videoId)`：權限同 `course.service.transcript`（`assertCanReadCourse` 且影片在 `course.videoIds`），篩選該課程的學生已回答提問，`durationSec = max(video.durationSec, 最後片段 endSec)`，`includeQuestions = user.role !== 'student'`，每格提問依 `createdAt` 新到舊取 20 筆，欄位只有 `{ question, askedAt }`。
- `total` = 至少有一個來源落在這支影片的提問數。

- [ ] **Step 1: 寫失敗單元測試** `test('buildHeatmap：重疊時段計數、同題同段只算一次、超出長度夾到最後一格', ...)`

```js
const { buildHeatmap } = require('../src/services/heatmap.service');
const qs = [
  { _id: 'a', question: 'A', createdAt: '2026-12-01T00:00:00Z', sources: [{ videoId: 'v', startSec: 0, endSec: 10 }, { videoId: 'v', startSec: 5, endSec: 12 }] },
  { _id: 'b', question: 'B', createdAt: '2026-12-02T00:00:00Z', sources: [{ videoId: 'v', startSec: 95, endSec: 130 }] },
  { _id: 'c', question: 'C', createdAt: '2026-12-03T00:00:00Z', sources: [{ videoId: 'other', startSec: 0, endSec: 10 }] },
];
const h = buildHeatmap({ questions: qs, videoId: 'v', durationSec: 100, binCount: 10, includeQuestions: true });
assert.equal(h.bins.length, 10);
assert.equal(h.binSec, 10);
assert.equal(h.bins[0].count, 1);          // A 的兩個來源都碰到第 0 格，只算一次
assert.equal(h.bins[1].count, 1);
assert.equal(h.bins[9].count, 1);          // B 超出 100 秒，夾到最後一格
assert.equal(h.total, 2);                  // C 不屬於這支影片
assert.equal(h.max, 1);
assert.deepEqual(h.bins[0].questions.map((q) => q.question), ['A']);
assert.equal(buildHeatmap({ questions: qs, videoId: 'v', durationSec: 100, binCount: 10 }).bins[0].questions, undefined);
```

- [ ] **Step 2: 寫失敗 API 測試** `test('熱區：學生只拿到次數，老師看得到提問，無權限者 403，老師提問不計入', ...)`：學生 GET 該課第一支影片熱區 200 且所有 bin 沒有 `questions`；老師 GET 200，`questions` 存在於 count > 0 的 bin；student3 GET AI 課影片 403；teacher2 GET 403；老師自己 `POST /qa/ask` 一題後 `total` 不變。
- [ ] **Step 3: 執行確認失敗**：`node --test tests/unit.test.js tests/course-qa.test.js`
- [ ] **Step 4: 實作** `heatmap.service.js` 與路由（沿用 course.routes 的 `ah`、`ok` 寫法）。
- [ ] **Step 5: 執行確認通過**：`npm test`
- [ ] **Step 6: Commit**：`git commit -m "feat(stats): 影片提問熱區 API"`

### Task 4: 影片重點摘要（後端）

**Files:**
- Create: `backend/src/services/summary.service.js`
- Modify: `backend/src/services/answerGeneration.service.js`（匯出 `rankSentences`、`INTRO_RE`）
- Modify: `backend/src/services/videoProcessing.service.js:publishSegments`（同時把 `summary` 設為 `null`）
- Modify: `backend/src/routes/course.routes.js`（新增 `GET /courses/:courseId/videos/:videoId/summary`）
- Test: `backend/tests/unit.test.js`、`backend/tests/course-qa.test.js`、`backend/tests/video-shorts.test.js`

**Interfaces:**
- Produces: `extractiveSummary(segments)` → `[{ title: '', text, startSec, endSec }]`，純函式，依 `startSec` 排序。
- Produces: `async summaryFor(user, courseId, videoId)` → `{ points, provider, generatedAt }`。快取在影片的 `summary` 欄位 `{ points, provider, segmentCount, generatedAt }`；快取的 `segmentCount` 與影片目前 `segmentCount` 相同才沿用。`provider` 為 `'gemini:<model>'` 或 `'extractive'`。
- Gemini（`config.ai.useGeminiAnswer` 為真）：system 指示「依片段整理 3～5 個重點，台灣繁體中文，只輸出 JSON 陣列 [{"title","text","startSec"}]，title 不超過 12 字，text 不超過 60 字，startSec 必須是提供的片段開始秒數之一」，prompt 為 `[startSec 秒] 片段文字` 逐行。驗證：數量 3～5（片段少於 3 個時等於片段數）、每個 `startSec` 都等於某片段的 `startSec`、`text` 非空；不通過或丟錯就改用 `extractiveSummary`。

擷取式演算法（測試不完全決定，寫在這裡）：

```
n = segments.length < 3 ? segments.length : clamp(round(n / 2), 3, 5)
依時間順序把片段平均切成 n 組（第 i 組 = segments[floor(i*len/n) .. floor((i+1)*len/n))）
df[w] = 含詞 w 的片段數；每個片段 score = Σ_{w ∈ keyTerms(text)} log(1 + len / df[w])，除以 sqrt(詞數)
每組取 score 最高的片段，再用 rankSentences(該片段全部詞, text) 取第一個不符合 INTRO_RE 的句子（都符合就取第一句）
text = truncate(句子, 60)，startSec / endSec = 該片段的時間
```

- [ ] **Step 1: 寫失敗單元測試** `test('extractiveSummary：點數、時間對齊片段、略過開場白、字數上限', ...)`：用 `demoContent` 第二講的句子組 6 個片段（每 2 句一段），斷言 `points.length === 3`、每點 `startSec` 都是某片段的 `startSec`、依時間遞增、沒有一點的 `text` 以「上一講」「今天」開頭、`[...text].length <= 60`；另斷言 2 個片段時回傳 2 點、0 個片段回傳 `[]`。
- [ ] **Step 2: 寫失敗 API 測試** `test('重點摘要：學生可讀並快取，無權限者 403', ...)`：學生 GET 第一支影片摘要 200、`points.length` 在 3～5 之間或等於片段數、`provider === 'extractive'`；再 GET 一次 `generatedAt` 相同；student3 GET AI 課影片 403。
- [ ] **Step 3: 在既有「補上逐字稿後自動重新處理完成」測試尾端加斷言**：重新處理完成後 `getDb().videos.findById(id).summary` 為 `null`，老師 GET 摘要後快取的 `segmentCount` 等於影片 `segmentCount`。
- [ ] **Step 4: 執行確認失敗**：`node --test tests/unit.test.js tests/course-qa.test.js tests/video-shorts.test.js`
- [ ] **Step 5: 實作** summary service、路由、`publishSegments` 清除快取。
- [ ] **Step 6: 執行確認通過**：`npm test`
- [ ] **Step 7: Gemini 實測**（本機有金鑰）：`node -e` 對示範影片呼叫 `summaryFor`（老師身分），確認 `provider` 以 `gemini:` 開頭且點數 3～5；故意把模型名設錯（`GEMINI_ANSWER_MODEL=nope`）時回傳 `extractive`。
- [ ] **Step 8: Commit**：`git commit -m "feat(video): 影片重點摘要（Gemini／擷取式）"`

### Task 5: 教師預覽、熱度條與重點分頁（前端）

**Files:**
- Create: `frontend/src/components/HeatStrip.jsx`
- Modify: `frontend/src/pages/student/CourseView.jsx`（`manage` prop、重點摘要分頁、熱度條）
- Modify: `frontend/src/App.jsx`（新增 `/teacher/courses/:courseId/preview`、`/admin/courses/:courseId/preview`）
- Modify: `frontend/src/pages/teacher/Courses.jsx`（每門課加「👁 預覽」連結）
- Modify: `frontend/src/pages/teacher/Dashboard.jsx` 與 `backend/src/services/stats.service.js`（`mostCited` 每筆多回傳 `courseId`，取第一門包含該影片且屬於這位老師的課程；前端 bar-label 改為連到預覽頁 `?video=<id>`）
- Modify: `frontend/src/styles.css`

**Interfaces:**
- Consumes: Task 3 的 heatmap API、Task 4 的 summary API。
- Produces: `<HeatStrip data={heatmap} current={秒} onSeek={(t) => void} manage={bool} />`；`<CourseView manage />`。

- [ ] **Step 1: HeatStrip**：40 格橫條，每格背景透明度 `0.08 + 0.92 × count / max`（max 為 0 時全部淡色），目前播放位置以細線標示；`title` 提示「mm:ss–mm:ss・被問 N 次」；點擊呼叫 `onSeek(bin.startSec)`。`manage` 時點擊另外選定該格，下方列出 `questions`（問題文字＋相對時間），沒有提問時顯示「這段沒有學生提問」。`total === 0` 時只顯示一行「還沒有學生針對這支影片提問」。標題列：「提問熱區　共 {total} 題引用這支影片」。
- [ ] **Step 2: CourseView**：
  - 換影片時同時取 `heatmap` 與 `summary`（失敗時各自顯示錯誤字樣，不影響播放）。
  - 分頁改為 影片清單／重點摘要／逐字稿／我的提問（`manage` 時不顯示「我的提問」）。重點摘要每點：時間按鈕（呼叫 `seekInVideo`）＋ `title`（有才顯示）＋ `text`；底部小字「由 {Gemini／課程片段擷取} 產生」。
  - `manage` 時：影片清單只留 `processing.status === 'completed'`；頁首副標改為「教師預覽・以學生畫面檢視」，actions 換成「← 回課程管理」連結；不顯示課程進度與 LINE 按鈕。
  - 學生在 QAPanel 問完一題後重新抓熱區（QAPanel 新增 `onAnswered` callback）。
- [ ] **Step 3: 路由與入口**：App.jsx 兩條路由都渲染 `<CourseView manage />`；Courses.jsx 在每門課操作列最前面加 `<Link className="btn btn-sm" to={`${base}/courses/${c._id}/preview`}>👁 預覽</Link>`；Dashboard 的「最常被引用的影片」各列可點。
- [ ] **Step 4: 建置與測試**：`cd frontend; npm run build`；`cd backend; npm test`。
- [ ] **Step 5: 瀏覽器驗證**：學生帳號看到熱度條與重點摘要、點熱區與摘要時間會跳轉、看不到提問內容；老師帳號從課程管理點「預覽」進入，看到熱區提問清單、可提問；老師首頁點「最常被引用的影片」直接開到該影片；管理員從 `/admin/courses` 預覽也可用；把一支影片改成處理中狀態（示範資料中老師 2 的草稿課程或直接用失敗影片）確認不出現在清單。
- [ ] **Step 6: Commit**：`git commit -m "feat(ui): 教師課程預覽、提問熱區與重點摘要"`

### Task 6: 示範資料加量

**Files:**
- Modify: `backend/src/scripts/seedDemo.js`（`SAMPLE_QUESTIONS`、`ensureBaseline`）
- Test: `backend/tests/unit.test.js`（或新檔 `backend/tests/seed.test.js`，用 `startServer` 取得已 seed 的資料庫）

**Interfaces:**
- Consumes: Task 3 的 `heatmapFor`。
- `ensureBaseline` 在 `seedQuestions` 與 `seedShortScript` 期間把 `config.ai.useGeminiAnswer` 暫時設為 `false`，結束後（含丟錯）還原。

- [ ] **Step 1: 寫失敗測試** `test('示範資料：約 50 題提問、各課程熱區有明顯高峰、每人每天不超過上限', ...)`：`db.questions.count()` 介於 45～60；AI 課與 OpenCV 課各至少一支影片 `heatmapFor(老師, ...)` 的 `max >= 3`；同一位學生同一天（台北時間）的提問數 ≤ 5；`no_match` 題數 3～4；至少 2 題 `faqHit === true`；示範短影音腳本存在（`db.shortScripts.count() >= 1`，集合名稱以 `db/index.js` 的 COLLECTIONS 為準）。
- [ ] **Step 2: 執行確認失敗**
- [ ] **Step 3: 寫題目**：讀 `demoContent.js` 八支影片的逐字稿，題目只問逐字稿裡有答案的內容；每門課集中 2～3 個熱門概念（AI：過度擬合、監督式與非監督式、反向傳播／黑盒子；OpenCV：BGR 顏色、Canny 門檻、人臉偵測），其餘影片各 2～4 題；3～4 題課程沒講到；`daysAgo` 分散在 1～14；`who` 分給 student、student2、student3（student3 只修 OpenCV）。加上 Gemini 切換保護。
- [ ] **Step 4: 執行確認通過**：`npm test`，並計時 `npm run seed:reset`（本機雜湊向量應在數秒內完成）。
- [ ] **Step 5: Commit**：`git commit -m "feat(seed): 示範提問增加到約 50 題並固定用本機模板產生"`

### Task 7: Demo 腳本與文件

**Files:**
- Create: `docs/demo-script.md`
- Modify: `README.md`（功能清單加三個特點與教師預覽；GitHub Pages 段落註明舊訪客要按「重置」才看到新示範資料；設定表的 `GEMINI_ANSWER_MODEL` 預設值為 `gemini-3.5-flash-lite`）

- [ ] **Step 1: 寫 `docs/demo-script.md`**，章節照 spec 第 6 節：展示前檢查清單、5 分鐘流程（每步寫出帳號角色、要點哪裡、要說的一句話；帳號密碼不寫在腳本裡，指向 README）、教授可能的提問與回答（cosine similarity 公式 `cos θ = (A·B) / (‖A‖‖B‖)`、為什麼混合關鍵詞、本機雜湊向量與 Gemini 向量差異、如何避免幻覺、FAQ 門檻 0.95、學生隱私）、備案（短影音展示預先產生的腳本，不現場按生成；影片播不出來改逐字稿模式；展示版與本機版差異）。腳本裡的提問句要先在本機實際問過、確認回答與 trace 合理。
- [ ] **Step 2: 更新 README**。
- [ ] **Step 3: Commit**：`git commit -m "docs: demo 腳本與 README 更新"`

### Task 8: 整體驗證與展示版

- [ ] **Step 1**: `cd backend; npm test`，預期全部通過（34 + 新增）。
- [ ] **Step 2**: `node pages/build.mjs`，啟動 `pages-demo` 預覽，在全新瀏覽器狀態下首次載入計時（示範資料建立應在 10 秒內），照 demo 腳本走一次學生與老師流程。
- [ ] **Step 3**: 本機版（有 Gemini 金鑰）照 demo 腳本走一次。
- [ ] **Step 4**: 結束 `pages-demo` 與本機預覽伺服器，回報結果；合併到 main 與推送（會觸發重新部署）先問使用者。
