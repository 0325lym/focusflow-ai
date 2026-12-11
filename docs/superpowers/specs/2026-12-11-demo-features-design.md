# Demo 強化：檢索過程、提問熱區、重點摘要、教師預覽、示範資料、Demo 腳本

日期：2026-12-11　分支：`feat/demo-features`

## 目的

專題要 demo 給教授看。現有功能已涵蓋手冊 23 項需求，但畫面上缺少「看得出原理」和「看得出跟一般 AI 工具不同」的亮點。會議紀錄中教授特別提醒要理解 Embedding、向量比對與 cosine similarity；手冊第 1 章也列了「影片重點摘要」與「由提問紀錄判斷學生卡在哪段」等方向。

成功的樣子：用一台筆電、照著腳本 5 分鐘內，讓教授看到（1）答案是怎麼被找出來的、（2）老師能看出學生卡在影片哪一段、（3）每支影片有可點的重點，並能回答教授追問的原理。

## 目標

1. **檢索過程**：每則 AI 回答可展開「檢索過程」，顯示關鍵詞、候選片段的 cosine 相似度、關鍵詞命中率、總分與是否採用。
2. **提問熱區**：播放器下方一條熱度條，顯示影片各時段被學生提問引用的次數；點擊跳到該時間。老師點擊時另外列出該段的學生提問。
3. **影片重點摘要**：每支影片 3～5 個重點，各附時間點可點。
4. **教師課程預覽頁**：老師與管理員可以用學生的畫面看自己的課程（播放、提問、熱區、摘要）。
5. **示範資料加量**：示範提問由 11 題增加到約 50 題，集中在幾個「容易卡住」的段落，讓熱區有明顯高峰、FAQ 快取有命中。
6. **Demo 腳本**：`docs/demo-script.md`，含展示前檢查清單、5 分鐘流程、教授可能的提問與回答、備案。

## 非目標

- Cloudflare 上線、真的 LINE Bot（之後再做）
- 加入真的影片檔或 Gemini 金鑰（由使用者提供；程式已支援）
- 一鍵評測頁、助教角色、學習歷程、複習推薦、知識圖譜

## 反目標（做到了但算失敗的情況）

- 學生畫面看得到其他學生的姓名或提問內容
- 新功能讓 GitHub Pages 展示版壞掉，或首次載入明顯變慢（示範資料建立超過約 10 秒）
- 沒有 Gemini 金鑰時新功能無法使用
- 既有 34 項測試失敗

## 限制

- 後端程式要能同時在 Node 和 GitHub Pages 的 Service Worker 裡執行：不新增 Node 專屬套件，沿用現有 shim。
- 本機雜湊向量（512 維）是預設；Gemini 為選用。
- 示範影片很短（約 1.5～2 分鐘，每支 3～6 個片段）。

## 做法

每一項都只有一種合理做法，取捨如下：

| 項目 | 採用 | 不採用與原因 |
| --- | --- | --- |
| 檢索過程 | 提問時把檢索細節（trace）跟著問答紀錄一起存，前端展開時直接顯示 | 展開時再重新計算：之後片段或 FAQ 改變就對不上當時的答案 |
| 提問熱區 | 依需要即時從問答紀錄統計（`GET .../heatmap`） | 寫入時累加計數：要處理刪除影片、撤銷修課等同步問題，資料量小時沒有必要 |
| 重點摘要 | 第一次查看時產生並快取在影片資料上；影片重新處理時清除 | 只在 Pipeline 產生：示範資料與既有影片都不會有摘要 |
| 摘要內容 | 有 Gemini 用 Gemini；沒有就用擷取式（從片段挑代表句） | 只做 Gemini：展示版和沒金鑰時無法使用 |
| 教師預覽 | 沿用學生的 `CourseView`，加上管理模式 | 另做一頁：兩邊會分岔，維護成本高 |

## 設計細節

### 1. 檢索過程（trace）

後端 `qa.service.retrieve()` 為每個候選片段多回傳：`cos`（cosine 相似度）、`lexical`（關鍵詞命中率 0～1）、`matchedTerms`、`rank`（總分 = cos + 0.3 × lexical）。`ask()` 組出：

```js
trace: {
  mode: 'retrieval' | 'faq',
  question, retrievalQuery, contextualized,          // 追問時會補上前一題主題
  terms: ['過度', '擬合', …],
  embedding: { provider, model, dims },
  lexicalWeight: 0.3, topK, candidateCount, scopeVideoCount,
  candidates: [{ segmentId, videoId, videoTitle, startSec, endSec, preview, cos, lexical, matchedTerms, rank, used }],
  faq: { similarity, threshold, matchedQuestion } | null,   // mode = 'faq' 時
}
```

- `candidates` 只存前 `topK` 名，`preview` 是片段前 40 字（不存全文，紀錄不會太大）。
- trace 存在 `questions` 紀錄與對話中的 assistant 訊息上，並在 `POST /qa/ask`、對話訊息 API 回傳。
- 舊紀錄沒有 trace：前端不顯示展開鈕。
- 失敗（`failed`）不存 trace。`no_match` 存 trace（可以展示「最高分太低所以拒答」）。

前端 `QAPanel` 每則回答下方加「🔍 檢索過程」，預設收合。展開後：

```
實際檢索句：過度擬合要怎麼避免（追問已補上前題主題）
關鍵詞：[過度] [擬合] [避免]
向量：local-hash・512 維　候選：從 23 個片段取前 15 名
總分 = cosine 相似度 + 0.3 × 關鍵詞命中率

#  片段                         cosine   命中   總分   採用
1  第二講 01:12  訓練模型時最怕…  ████ .62  2/3   .82    ✓
2  第二講 01:25  避免過度擬合的…  ███  .55  3/3   .85    ✓
3  第一講 00:40  所以後來發展出…  █    .21  0/3   .21
```

點片段列可跳到影片時間。FAQ 命中時改顯示「與快取問題『…』相似度 0.97 ≥ 門檻 0.95，直接使用快取答案」。

所有角色都看得到（學生也是），因為 demo 主要用學生帳號提問。內容不含任何個人資料。

### 2. 提問熱區

`GET /api/v1/courses/:courseId/videos/:videoId/heatmap`，權限同逐字稿（`assertCanReadCourse` 且影片屬於該課程）。

- 資料來源：該課程中 `askerRole = 'student'`、`status = 'answered'` 的提問，其 `sources` 中屬於這支影片的片段。
- 切成 `binCount = 40` 個等長時段（長度 = max(影片長度, 最後片段結束)）。每個（提問, 片段）對與片段重疊的時段各加 1；同一題在同一時段最多算 1 次。
- 回傳 `{ durationSec, binSec, bins: [{ startSec, endSec, count }], max, total }`。
- 管理者（課程教師、管理員）另外拿到 `bins[i].questions: [{ question, askedAt }]`（最多 20 筆，新到舊），不含學生姓名。學生拿不到 `questions`。

前端 `HeatStrip` 元件放在播放器正下方：40 格色塊，顏色深淺依 count / max；滑過顯示「01:10–01:20・被問 5 次」；點擊跳到該時段開頭。total 為 0 時顯示「還沒有學生針對這支影片提問」。管理模式下點擊另外在下方列出該時段的提問。

### 3. 影片重點摘要

新服務 `summary.service.js`：`getSummary(videoId)`。

- 快取：存在影片的 `summary` 欄位 `{ points, provider, segmentCount, generatedAt }`。`segmentCount` 與目前片段數不同時重新產生；`publishSegments` 時清除。
- 重點數：`clamp(round(片段數 / 2), 3, 5)`，片段少於 3 個就每個片段一點。
- Gemini（`ANSWER_PROVIDER` 為 gemini 時）：把片段（附開始秒數）送出，要求回傳 JSON 陣列 `[{ title, text, startSec }]`。驗證：數量 3～5、`startSec` 必須落在某片段內、文字長度上限；不通過或出錯就改用擷取式。
- 擷取式：把片段依時間順序平均分成 N 組；每組用 TF‑IDF（`keyTerms` 詞在本影片各片段的分佈）挑出最具代表性的片段，再用現有 `rankSentences` 挑該片段最好的一句（略過開場白句）。`title` 留空，`text` 為該句（截至 60 字），`startSec` 為該句所在片段開始。

`GET /api/v1/courses/:courseId/videos/:videoId/summary`，權限同逐字稿，回傳 `{ points: [{ title, text, startSec, endSec }], provider }`。

前端 `CourseView` 分頁改為「影片清單／重點摘要／逐字稿／我的提問」，重點摘要每點顯示時間鈕（點了跳轉）與文字。

### 4. 教師課程預覽頁

- 新路由 `/teacher/courses/:courseId/preview` 與 `/admin/courses/:courseId/preview`，渲染 `CourseView` 並帶 `manage` 模式。
- 管理模式差異：
  - 只列處理完成的影片（後端對管理者回傳全部影片，前端過濾 `processing.status === 'completed'`）。
  - 隱藏課程進度、LINE 按鈕、「我的提問」分頁；觀看紀錄 API 照常呼叫（後端已對非學生回傳 `recorded: false`）。
  - 頁首顯示「教師預覽」標記與返回課程管理的連結。
  - 熱度條可點出該段提問清單。
  - 可以提問（後端已允許），提問不計入熱區（只算學生）。
- 教師「課程管理」每門課加「預覽」按鈕；教師首頁「最常被引用的影片」改為可點，連到該課程預覽並選定影片。

### 5. 示範資料加量

- `SAMPLE_QUESTIONS` 增加到約 50 題，三位學生、兩門課、八支影片都有；每門課刻意集中在 2～3 個熱門概念（AI 課：過度擬合、監督式與非監督式、反向傳播／黑盒子；OpenCV：BGR 顏色、Canny 門檻、人臉偵測），讓熱區有明顯高峰。包含幾題重複或相似的問題（觸發 FAQ 命中）與 3～4 題課程沒講到的問題。
- 題目只能用逐字稿裡真的有的內容回答；寫完後跑一次確認回答狀態符合預期。
- 時間分散在近 14 天，每位學生每天不超過每日上限（5 題）。
- 建立示範資料時，回答一律用本機模板產生（向量仍用目前設定的服務）。原因：設定 Gemini 金鑰後重建示範資料會連續送出約 50 次回答請求，容易撞到免費額度的每分鐘上限而大量失敗。demo 現場的新提問照常用 Gemini。
- 已經開過展示版的訪客要按「重置」才會看到新資料（寫進 README）。

### 6. Demo 腳本

`docs/demo-script.md`，繁體中文：

1. 展示前檢查清單（用自己的筆電、本機版 `npm start`、重置示範資料、Gemini 金鑰是否設定、網路斷線備案）
2. 5 分鐘流程：學生登入 → 問一題 → 點引用跳影片 → 展開檢索過程講 cosine 與混合排序 → 看重點摘要 → 換老師帳號 → 課程預覽看熱區 → 點熱區看學生問了什麼 → 「課程沒講到的問題」
3. 教授可能的提問與回答（cosine similarity 公式、為什麼要混合關鍵詞、本機雜湊向量與 Gemini 差異、如何避免幻覺、FAQ 門檻 0.95 的理由、學生隱私）
4. 備案（影片播不出來改逐字稿模式、展示版與本機版差異）

## 測試

- 單元：trace 欄位與總分計算、熱區分段與「同題同段只算一次」、擷取式摘要（數量、時間落在片段內、略過開場白）。
- API：熱區與摘要的權限（未修課學生 403、其他老師 403、學生拿不到 `questions`）、trace 隨 `/qa/ask` 與對話訊息回傳、教師提問不計入熱區、重新處理後摘要失效。
- 示範資料：seed 後提問數約 50、各課程熱區 max ≥ 3。
- 手動：本機與展示版各走一次 demo 腳本。

## 留給實作者決定的

- 元件樣式細節（顏色沿用現有 CSS 變數）。
- 擷取式摘要的 TF‑IDF 細節與句子截斷方式，只要符合上面的驗證條件。
