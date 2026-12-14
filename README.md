# FocusFlow AI

依《四技第115413組 FocusFlow AI 系統手冊》實作的課程影片 AI 助教系統。老師上傳課程影片，系統轉成逐字稿並切段、建立向量索引。學生提問時只根據課程內容回答，並附上可以點擊跳回影片時間點的參考片段。網頁與 LINE 都能提問，另外支援短影音腳本生成、審核與上架流程。

- 後端：Node.js（Express）、內建 `node:sqlite` 文件式儲存、JWT 驗證、背景 Pipeline worker
- 前端：React 19、Vite、React Router
- 不設定任何外部金鑰也能完整操作：AI、LINE、寄信、YouTube 都有本機模擬

**線上展示：<https://0325lym.github.io/focusflow-ai/>**（瀏覽器展示版，說明見下方「GitHub Pages 展示版」）

## 快速開始

需要 Node.js 22.13 以上（內建 `node:sqlite`）。

```powershell
cd backend; npm install
```

```powershell
cd frontend; npm install; npm run build
```

```powershell
cd backend; npm start
```

開啟 <http://localhost:4000>。第一次啟動時資料庫是空的，會自動建立示範資料。

其他指令（都在 `backend/` 內執行）：

| 指令 | 用途 |
| --- | --- |
| `npm run dev` | 修改程式後自動重啟 |
| `npm run seed:reset` | 清空資料庫並重建示範資料（先停止伺服器） |
| `npm test` | 執行後端測試（34 項，各測試檔使用獨立的暫存資料庫） |

前端開發模式：在 `frontend/` 執行 `npm run dev`，開啟 <http://localhost:5173>，API 會轉送到 4000 埠。

## 示範帳號

僅供本機展示，正式環境請刪除。

| 角色 | Email | 密碼 | 備註 |
| --- | --- | --- | --- |
| 管理員 | admin@focusflow.local | Admin1234 | 從 `/admin` 登入 |
| 教師 | teacher@focusflow.local | Teacher1234 | 有「AI 入門」「OpenCV」兩門課 |
| 教師 | teacher2@focusflow.local | Teacher1234 | 有一門草稿課程 |
| 學生 | student@focusflow.local | Student1234 | 修兩門課，有提問紀錄 |
| 學生 | student2@focusflow.local | Student1234 | 只修 AI 入門 |
| 學生 | student3@focusflow.local | Student1234 | 只修 OpenCV |

示範資料包含約 50 題回填到過去兩週的學生提問，讓儀表板、提問熱區與 FAQ 有內容。要給別人展示時，照 [docs/demo-script.md](docs/demo-script.md) 的流程與檢查清單走。

## 功能

### 學生

- 註冊、登入、忘記密碼（Email 驗證碼）、變更密碼、個人頭像
- 我的課程、學習進度（影片看到 80% 記為完成）
- 課程頁：播放影片，旁邊是 AI 助教
  - 每題 50 字以內
  - 回答附參考片段，點一下就跳到影片時間點
  - 可以接著追問（帶入前文）
  - 「🔍 檢索過程」：展開看這題用了哪些關鍵詞、各片段的 cosine 相似度、關鍵詞命中與總分，以及最後採用哪幾段
  - 每日提問上限與剩餘次數
  - 失敗可重試
- 熱門問題 FAQ：相同或相似的問題直接用快取回答
- 影片重點摘要：每支影片 3～5 個重點，各附時間點，點了就跳（有 Gemini 時由 Gemini 整理，否則從片段擷取代表句）
- 提問熱區：播放器下方標出同學最常問的段落，顏色越深越多人問
- LINE 綁定：在網頁產生綁定碼或 QR Code
  - LINE 上可以提問、切換課程、解除綁定
  - 提問次數與網頁合併計算
- 短影音牆：瀏覽修課課程已審核通過的短影音
- 通知中心、使用回饋問卷、問題回報（可附截圖）

### 教師

- 課程管理：建立、編輯、發布或草稿、刪除（連帶移除修課紀錄與 FAQ）
- 學生名單：
  - 用 Email 加入學生
  - CSV 批次匯入（自動建立帳號，預設密碼為學號，首次登入須改密碼）
  - 移除學生
- 影片上傳與處理：
  - 一次最多 10 支影片，可同時附上同名字幕檔（.srt / .vtt / .txt）
  - 也可以加入 YouTube 連結並貼上逐字稿
  - Pipeline 處理順序：取得逐字稿、切段、建立向量、發布。可即時查看進度
  - 失敗時顯示原因，補上逐字稿後自動重新處理
  - 影片可掛載到其他課程，或取消掛載
- 學生提問紀錄與提問情形統計
- 課程預覽：用學生的畫面檢視課程（影片、重點摘要、AI 助教），並看到提問熱區。點熱區列出學生在該段問了什麼（不顯示是誰問的）；老師自己預覽時的提問不算進熱區
- 教學儀表板的「最常被引用的影片」可以直接點進該影片的預覽
- 短影音：
  - 從學生常問的主題挑候選
  - 系統凍結證據片段後生成 8 段腳本，引用只能來自這些證據
  - 可以要求修改後重新生成，保留版本歷程
  - 上傳成品影片，須勾選 AI 生成標示與授權確認
  - 審核（通過或退回並附原因）後上架到學生短影音牆

### 管理員

- 系統總覽：使用者分佈、各外部服務狀態、最近活動
- 帳號管理：
  - 建立教師或學生帳號，首次登入須改密碼
  - 停用或啟用帳號，停用後立即登出
  - 個別設定每日提問上限
- 所有課程與影片的管理（與教師相同的功能，但範圍是全系統）
- 使用統計：
  - 近 14 天每日提問
  - 本月問答品質（FAQ 命中率、Token 用量）
  - 操作紀錄
  - 重建向量索引（切換向量模型後使用）
  - LINE 連線檢查：Bot 資訊、Webhook 網址與常見設定問題，可直接設定並測試 Webhook
- AI 回答評測：一鍵用固定 50 題題庫（事實題、跨片段歸納題、教材沒講的負向題）評測示範課程
  - 可重現的指標：Top-1 與 Top-3 檢索命中率、引用正確率、負向題正確拒答率、誤拒率、跨片段涵蓋率、回應時間
  - 有 Gemini 時另由 AI 評審以課程完整逐字稿為參考，評正確性、忠實性、完整性、清晰度（加上引用與拒答共六項），並標記致命錯誤
  - Gemini 免費額度碰到每分鐘上限時會自動等待再繼續（50 題約 6 分鐘），每日額度用完則停止並說明
  - 不走 FAQ 快取、不寫入提問紀錄；每次評測保存題庫版本、模型設定與逐題原始輸出
- 問題回報處理

### 開發工具（`DEV_TOOLS_ENABLED=true` 時才開放）

- `/dev/line`：LINE 模擬器。不需要真的 LINE 帳號就能測綁定、提問和切換課程
- `/dev/mail`：開發信箱。未設定 SMTP 時，忘記密碼的驗證信會出現在這裡

## 設定

把 `backend/.env.example` 複製為 `backend/.env` 再修改，或直接設定環境變數。全部留空也能執行。常用項目：

| 變數 | 說明 |
| --- | --- |
| `GEMINI_API_KEY` | 設定後改用 Gemini 向量與回答（`EMBEDDING_PROVIDER`、`ANSWER_PROVIDER` 可個別指定） |
| `GEMINI_ANSWER_MODEL` | 回答、重點摘要與短影音腳本使用的模型，預設 `gemini-3.5-flash-lite` |
| `DAILY_ASK_LIMIT` | 每位學生每日提問次數，預設 5，`-1` 為不限 |
| `GUEST_LOGIN_ENABLED`、`GUEST_DAILY_LIMIT` | 免註冊體驗示範課程（正式環境預設關閉）、每天最多幾個訪客帳號（預設 300） |
| `LINE_CHANNEL_SECRET` / `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_BOT_BASIC_ID` | 真的 LINE Bot（見下方「真的 LINE Bot」）。Webhook 網址為 `/api/v1/line/webhook` |
| `SMTP_HOST` 等 | 寄送密碼重設信 |
| `YOUTUBE_UPLOAD_MODE` | `mock`（預設）、`live`（需要 `YOUTUBE_CLIENT_ID` / `SECRET` / `REFRESH_TOKEN`）或 `disabled` |
| `WHISPER_COMMAND` | 沒有字幕檔時用本機 Whisper 轉錄，例如 `whisper {input} --language zh --output_format srt --output_dir {outdir}` |
| `JWT_SECRET` / `PROCESSING_SECRET` | 留空時自動產生隨機值，存在 `backend/data/.secrets.json`，不要外流 |
| `SHORT_SCRIPT_AUTOMATION_ENABLED` | 短影音功能開關 |
| `FEEDBACK_SURVEY_URL` | 頂端列「使用回饋問卷」連結 |

## 現場 QR code

觀眾用手機掃描 → 按「免註冊，直接體驗」→ 進入示範課程提問。每個人有自己的訪客帳號，不會共用每日提問次數。有兩個網址可以做成 QR code：

| | 完整版（這台電腦＋通道） | 展示版（GitHub Pages） |
| --- | --- | --- |
| AI 回答 | Gemini；額度用完時自動改用課程片段摘錄 | 課程片段摘錄 |
| 資料 | 全場共用，老師的熱區會即時出現現場的提問 | 每支手機各自一份，互相看不到 |
| 網址 | 每次啟動都不同，要當天產生 | 固定，可以先印在海報或簡報上 |
| 什麼時候能用 | 電腦開著的時候 | 隨時 |
| 怎麼開 | 點兩下 `start-demo.cmd`（見下方） | 開啟 <https://0325lym.github.io/focusflow-ai/qr> |

建議現場投影完整版，另外準備展示版當備案。

### 一鍵啟動完整版

點兩下專案根目錄的 `start-demo.cmd`（等同在 `backend` 執行 `npm run demo`），它會啟動伺服器、開通道，等通道接通後自動打開 QR code 頁，通常要 30～60 秒。需要先安裝過 `cloudflared`（見下一節）。關掉那個視窗，伺服器和通道會一起停止，網址立刻失效。

- 伺服器已經在執行時會直接使用，不會重複啟動。
- 通道開不起來或中途斷線時，本機版照常使用，每 20 秒自動重試。重試成功時網址會換新，要改投影新的 QR code。
- 短時間內反覆開關，Cloudflare 會暫時拒絕開新通道，通常等一兩分鐘就恢復。開好之後就不要關。
- 想放在桌面：在 `start-demo.cmd` 上按右鍵 → 傳送到 → 桌面（建立捷徑）。搬動專案資料夾後要重做一次。

### 注意事項

- 請觀眾用手機**相機**掃描。用 LINE 等 App 內建的掃描器開啟時，展示版可能無法執行。
- QR code 進來的人不能登入示範帳號（密碼是公開的），所以不會有人在 demo 途中刪掉課程，或用掉示範學生的提問次數。
- 訪客帳號每天上限由 `GUEST_DAILY_LIMIT` 設定（預設 300）；`GUEST_LOGIN_ENABLED=false` 可以關閉。

## 用通道暫時公開這台電腦上的完整版

想讓別人用自己的手機或電腦試用完整版（含 Gemini），不用租主機，也不用申請帳號。最簡單的方式是上一節的 `start-demo.cmd`；想把伺服器和通道分開控制時：

1. 安裝一次 `cloudflared`：`winget install --id Cloudflare.cloudflared`
2. 在 `backend` 執行 `npm start`，視窗保持開著。
3. 另開一個終端機，在 `backend` 執行：

   ```powershell
   npm run share
   ```

4. 把畫面上印出的連結傳給對方，點開就能用。要給全場掃描時，改用同時印出的「投影用 QR code」（見上一節）。按 Ctrl+C 結束，網址立刻失效。

注意事項：

- 每次啟動的網址和存取碼都不同，沒有存取碼的人只看得到輸入存取碼的畫面。
- 訪客可以用學生和教師的功能。管理員、LINE 模擬器、開發信箱和內部 API 只能在這台電腦的 `localhost` 使用，因為示範帳號的密碼寫在這份文件裡。
- 訪客用示範教師帳號可以修改或刪除課程。用完想還原示範資料，執行 `npm run seed:reset`（會清掉所有現有資料）。
- 每個學生帳號每天的提問次數有上限（`DAILY_ASK_LIMIT`），大家共用示範學生帳號時會共用額度；也可以各自註冊。
- 電腦進入睡眠、關掉視窗或斷網，網站就會中斷。臨時通道沒有穩定性保證，只適合短期展示。
- 經由通道上傳的影片單檔上限約 95 MB（Cloudflare 的限制），大檔請在本機上傳。
- `npm run share -- --local` 只在本機開啟同樣的畫面、不對外，可以先看訪客會看到什麼。

## 真的 LINE Bot

沒有設定時，LINE 功能走開發用的 LINE 模擬器（`/dev/line`）。要讓手機上的 LINE 實際使用：

1. 到 [LINE Developers](https://developers.line.biz/) 建立 Provider 與 **Messaging API** channel（會同時建立 LINE 官方帳號）。
2. 在 `backend/.env` 填入：
   - `LINE_CHANNEL_SECRET`：Basic settings 分頁的 Channel secret
   - `LINE_CHANNEL_ACCESS_TOKEN`：Messaging API 分頁最下方發行的 Channel access token（long-lived）
   - `LINE_BOT_BASIC_ID`：Messaging API 分頁的 Bot basic ID（`@` 開頭），學生的加好友連結會用到
3. 在 Messaging API 分頁開啟「Use webhook」；在 LINE Official Account Manager 的回應設定關閉「自動回應訊息」，並把回應模式設為 Bot。
4. 啟動後端（`npm start`），再開另一個終端機執行：

   ```powershell
   npm run line:tunnel
   ```

   這會用 Cloudflare 臨時通道（需要安裝 `cloudflared`：`winget install --id Cloudflare.cloudflared`）把**只有 Webhook 這一個路徑**公開成 https 網址，網站和登入 API 都不會對外；並自動把網址設成 LINE 的 Webhook、送一次連線測試。臨時通道每次啟動網址都不同，視窗關掉通道就關閉。
5. 管理員 →「使用統計」→「LINE 連線」可以檢查設定。學生在網頁的 LINE 綁定頁加 Bot 好友，再用按鈕或 QR code 帶出「綁定 綁定碼」訊息送出，就能在 LINE 提問。

正式上線時請把後端部署到有固定網址的主機，再把 Webhook 設成該網址。

## 示範課程影片

示範課程的 8 支影片放在 `backend/demo-media/`，由 `tools/demo-media/generate.js` 產生（只能在 Windows 執行）：

1. 旁白：逐字稿的每一句用 Windows 內建的台灣中文語音合成，量出每句的真實長度當作字幕時間軸。
2. 分鏡：Gemini 依每段旁白挑版型（重點卡片、比較、流程、程式碼、名詞定義）並寫畫面文字，存在 `tools/demo-media/storyboards/`；講到哪一句，對應的卡片才出現。
3. 畫面：無頭 Edge 逐格繪製動畫（`renderer.html`），用瀏覽器內建的 WebCodecs 編成 H.264＋Opus，再封裝成 MP4，不需要 ffmpeg。
4. `backend/src/scripts/demoMedia.json` 記錄每支影片的旁白時間軸；示範資料用這個時間軸切片段，引用跳轉才會和影片對得上。逐字稿改過但沒重新產生影片時，示範資料會自動改回逐字稿模式。

```powershell
node tools/demo-media/generate.js
```

只重做某幾支：`node tools/demo-media/generate.js ai-2 cv-1`；只看預覽圖：加上 `--preview`；檢查成品：`node tools/demo-media/verify.js`。

## 30 秒展示影片

`docs/focusflow-demo-30s.mp4`（1920×1080、H.264＋AAC，可以直接放進 PowerPoint）。畫面是真的操作一遍系統擷取下來的，只另外加上鏡頭、游標、重點框和字幕；旁白是 Windows 內建的台灣中文語音。

可以直接播放的網址（隨展示版一起發布）：https://0325lym.github.io/focusflow-ai/focusflow-demo-30s.mp4

改了畫面或旁白後重新產生（只能在 Windows 執行）。旁白、字幕和時間點在 `tools/promo/script.json`：

```powershell
node tools/promo/capture.js
```

```powershell
node tools/promo/build.js
```

```powershell
node tools/promo/verify.js
```

`capture.js` 使用資料庫副本，不影響現有資料；評測那一幕顯示的是最近一次的評測結果，要先在管理員頁面跑過評測。

## 與系統手冊的差異

| 手冊 | 本實作 | 原因 |
| --- | --- | --- |
| MongoDB Atlas + Atlas Vector Search | `node:sqlite` 文件式儲存，向量相似度在程式內計算 | 不需要雲端資料庫，下載即可執行。資料存取集中在 `backend/src/db`，之後可以換成 MongoDB |
| Python 影片處理 Pipeline | Node.js 背景 worker（`backend/src/pipeline/worker.js`），以內部 Webhook 回報進度 | 單一語言、單一指令啟動。流程與狀態設計照手冊 |
| Gemini 向量與回答 | 有金鑰時使用 Gemini；沒有時改用本機雜湊向量（512 維），回答則從片段擷取摘要 | 沒有金鑰也能展示完整流程。回答一樣只根據課程片段，並附引用 |
| 純向量檢索 | 向量相似度加上關鍵詞命中加權的混合檢索 | 中文短問句（例如「RAG 是什麼」）只靠向量時容易找不到 |
| YouTube 實際上架 | 預設為模擬上架（本機播放），設定 OAuth 後可以實際上傳 | 展示不需要 Google 帳號 |
| 示範影片 | 示範課程的影片是用程式產生的動畫講解（見下方「示範課程影片」），不是實際錄影 | 沒有真人錄製的授權影片；動畫講解可以和逐字稿精確對齊 |

## GitHub Pages 展示版

GitHub Pages 只能放靜態檔案，所以展示版把整個後端打包成 Service Worker，在訪客的瀏覽器裡執行：

- 後端的 routes 和 services 原封不動，Node 專屬的模組換成 `pages/shims/` 裡的瀏覽器版本：
  - `node:sqlite` 和 `fs` 改成記憶體版，資料存在 IndexedDB
  - Express 和 multer 改成精簡版
  - `crypto` 改用純 JS 的 SHA-256 與 HMAC
  - 影片處理 worker 改在同一個程序裡執行
- 每位訪客的資料只存在自己的瀏覽器，彼此看不到。左下角「展示版」可以重置資料。之前開過展示版的瀏覽器要重置一次，才會看到新的示範資料（約 50 題提問、提問熱區、重點摘要）
- 示範影片由 GitHub Pages 直接提供（不經過 Service Worker），可以正常播放與跳轉
- AI 一律使用本機模板回答，「AI 回答評測」也只有可重現的指標、沒有 AI 評審。LINE 和寄信請用側邊欄的「LINE 模擬器」與「開發信箱」。上傳影片上限 50 MB，且不支援語音轉錄，請附上字幕檔
- 需要支援 Service Worker 的瀏覽器。部分瀏覽器的無痕模式無法使用

建置與部署：

```powershell
node pages/build.mjs
```

輸出到 `frontend/dist-pages`。子路徑預設為 `/focusflow-ai/`，可以用環境變數 `PAGES_BASE` 修改。推送到 `main` 時，GitHub Actions（`.github/workflows/pages.yml`）會自動跑測試、建置並部署。

## 專案結構

```
focusflow/
├─ backend/
│  ├─ src/
│  │  ├─ routes/      REST API（/api/v1/...）
│  │  ├─ services/    商業邏輯：問答、FAQ、影片處理、短影音、LINE、統計…
│  │  ├─ pipeline/    影片處理 worker
│  │  ├─ db/          儲存層
│  │  ├─ scripts/     示範資料
│  │  └─ config/      設定
│  └─ tests/          node:test 測試
├─ frontend/
│  └─ src/
│     ├─ pages/       student / teacher / admin / public / dev
│     ├─ components/  播放器、問答面板、LINE QR Code
│     └─ layout/      版面、通知、回報
└─ pages/             GitHub Pages 展示版：瀏覽器替身模組、Service Worker、建置腳本
```
