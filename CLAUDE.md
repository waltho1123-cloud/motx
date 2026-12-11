# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 專案概要

MOTX 峰值體驗戰略設計畫布系統。前端是 SPA（Vite 7 + React 19 + TypeScript + Tailwind v4，沒有 router）；後端是同一個 repo 裡的 Node 22 服務（Hono + `pg`，在 `server/`），負責登入、使用者管理和每人一份畫布的保存，資料庫是 Postgres。正式環境只有一個 Node 行程，同時提供 API 和建置好的 SPA。

- UI 文案全部是繁體中文。`README.md` 是 Vite 範本原文，沒有專案資訊。
- `docs/accounts-design.md` 是帳號、登入與畫布保存的設計與 **HTTP 合約正本**（端點、錯誤碼、環境變數、資料表）。改 API 之前先讀它，改完同步更新。
- `docs/RUNBOOK_GO_LIVE.md` 是上線步驟（Coolify 的資料庫與環境變數、Wiwi Hub 那邊要改的設定、回滾）。

## 指令

```bash
npm ci                 # 安裝相依套件
npm run db:up          # 啟動本機 Postgres（docker compose，主機 port 5493）
npm run dev:server     # 後端，port 8787（tsx watch，會讀 .env）
npm run dev            # Vite，port 5173；把 /api、/sso、/healthz 代理到 8787
npm run build          # tsc -b && vite build，再型別檢查並打包後端成 server/dist/server.cjs
npm run start          # 跑打包後的後端（同時提供 dist/ 的 SPA）
npm run lint           # eslint .
npm test               # vitest run（後端單元＋整合，以及 src/**/*.test.ts）
npx vitest run server/tests/unit/auth.test.ts      # 只跑一個檔
npx vitest run -t "last_admin"                     # 只跑名稱符合的案例
```

- 本機第一次：`cp .env.example .env` 後照註解填值（`.env` 不進 git）。`npm run dev:server` 用 `--env-file-if-exists=.env` 讀它；`npm run start` 不會自動讀，要用 `node --env-file=.env server/dist/server.cjs`。
- **整合測試需要本機 Postgres**（`npm run db:up`）。測試連 `motx_test` 資料庫，每個測試檔開頭會清空資料表；連不上會明確失敗，不會跳過。前端只有自動保存排程器有單元測試（`src/hooks/saveScheduler.test.ts`），**元件沒有測試**：改前端後要 `npm run build` 通過，再起後端到瀏覽器實際操作。
- 前端（`tsconfig.app.json`）和後端（`server/tsconfig.json`）都開了 `strict`、`noUnusedLocals`、`noUnusedParameters`；後端另外開了 `noUncheckedIndexedAccess`。`npm run build` 兩邊都會檢查，未使用的變數會讓 build 和 Docker 部署失敗。
- ESLint 開了 `react-refresh/only-export-components`：`.tsx` 檔只能匯出元件，hook、常數、context 物件要放在另外的 `.ts` 檔（例如 `useAppContext.ts`、`authContext.ts`、`uiClasses.ts`）。
- 不要用瀏覽器原生的 `alert`／`confirm`／`prompt`；確認動作一律做成頁面內的區塊（見 `UserAdmin.tsx`）。

## 前端架構

### 進入流程

`src/App.tsx` → `AuthProvider`（`src/auth/`）先呼叫 `GET /api/auth/me`：

- 未登入 → `LoginPage`（email＋密碼；有設 `HUB_LOGIN_URL` 時多一個「用 Wiwi Hub 登入」連結；讀網址上的 `?sso=invalid|no_account` 顯示訊息後清掉參數）。
- 已登入 → `AuthedApp`：先 `GET /api/canvas` 取回這個人的畫布，**取不到就只顯示錯誤與重試，不進入可編輯畫面**（避免用空白狀態蓋掉伺服器上的資料）；成功後把它當成 `AppProvider` 的初始狀態，再顯示 `MainShell`。`AuthedApp` 和 `AppProvider` 都用 `key={user.id}`，換帳號時整棵重建。

`MainShell` 用 `useState` 切換分頁：

1. **戰略設定**（`StrategySetup`）：品牌名、TA（描述加四種類型）、四個維度的品牌訊息（每個維度最多 3 則）。
2. **MOT 設計**（`MOTDesign` → `MOTCard`）：最多 8 個 MOT。每個 MOT 綁定一個維度、峰終標籤、同維度的一則品牌訊息、認知系統、情緒動機和增量／存量。
3. **可視化輸出**（`Visualization`）：`BrandWheel`、`StrategyTable`、`X3Canvas`。內容全部由 state 推導而來，只有 X3 的手填格例外。
4. **使用者管理**（`UserAdmin`、`UserForms`）：只有 `role === 'admin'` 看得到。

### API 呼叫

所有請求都經過 `src/api/client.ts` 的 `request()`：同源 cookie、非 GET 自動帶 `X-Requested-With: XMLHttpRequest`（後端的 CSRF 檢查需要）、錯誤一律轉成 `ApiError { status, code, message }`。收到 401 `unauthenticated` 會通知 `AuthProvider` 回到登入頁。端點包裝在 `src/api/endpoints.ts`，新增 API 時在那裡加函式，不要在元件裡直接 `fetch`。

### 狀態與自動保存

- 畫布狀態集中在單一 `AppContext`（`useState`），元件只透過 context 提供的 action 修改狀態。`src/context/AppContext.tsx` 只放 `AppProvider`；`src/context/useAppContext.ts` 放 context 物件、`AppContextValue` 型別和 `useAppContext` hook；`src/context/initialState.ts` 是空白畫布。新增 action 時前兩個檔都要改。
- `MainShell` 用 `useAutoSave(state)` 把**整份 `AppState`** 以 `PUT /api/canvas` 存回去。排程邏輯在 `src/hooks/saveScheduler.ts`（不依賴 React，有單元測試）：變動後延遲送出、一次只有一個請求在路上、儲存途中又變動會補送；頁面隱藏（`hide()`）時經同一條序列化路徑用 `keepalive` 送出，頁面關閉（`close()`）時才允許和在路上的請求並行；失敗後回到前景或網路恢復會自動重試。`keepalive` 的本文超過約 60KB 時 `client.ts` 會改用一般請求（瀏覽器的上限）。登出前會先 `flush()`。改這個檔要一併更新測試。
- 自由文字欄位的長度上限是 `src/types.ts` 的 `TEXT_LIMITS`，前端的 `maxLength` 和後端的驗證共用這一組。新增文字欄位時兩邊都要套用；前端沒擋而後端拒絕的話，**整份畫布會存不進去**（狀態列會顯示伺服器回的原因）。
- **`AppState` 加欄位時要改三個地方**：`src/types.ts`、`src/context/initialState.ts`，以及後端的 `server/src/canvas.ts`。後端的 `validateCanvasState` 只保留它認得的欄位、其餘丟掉，漏改的話新欄位會在儲存時無聲消失。既有使用者存在資料庫裡的舊畫布沒有新欄位，`AuthedApp` 是用 `{...initialState, ...載入的 state}` 補上預設值（只補第一層）。

### 領域型別（`src/types.ts` 是唯一來源，後端也 import 它）

- 列舉都寫成 `as const` 陣列，再衍生出 union type。**這些值本身就是中文字串**（例如 `'進店率'`、`'最高'`、`'小紅'`），同時拿來當 key、顯示文字和比較值，也存在資料庫的畫布 JSON 裡。元件裡有硬編碼的比較，例如 `peakEndTag === '最高'`。改名時要全域搜尋這些字面值，而且要一併遷移資料庫裡已存的畫布：讀取時後端不重新驗證，舊值會照樣載入，但之後**每次儲存都會被後端以 `invalid_state` 拒絕**。
- `*_LABELS`、`DIMENSION_SLOGANS` 是對應的副標文字。

### 跨實體不變式（在 `AppContext` 的 action 內維護）

- `MOT.linkedMessageId` 只能指向**同一維度**的 `BrandMessage`。MOT 改維度時會清空這個欄位；刪除 BrandMessage 時，會一併清掉所有引用它的 MOT 的這個欄位。
- 上限 `MAX_MOTS`、`MAX_MESSAGES_PER_DIMENSION` 由 action 強制，後端驗證也會再擋一次。`addMOT`／`addBrandMessage` 回傳的 boolean 是在 `setState` 的 updater 裡設定的，React 不保證 updater 會同步執行，所以這個回傳值不可靠（目前沒有程式使用它）。要判斷是否已達上限，請直接讀 state。

### 顯示閘門與 X3 畫布

- 可視化分頁在 `mots` 為空時只顯示提示文字。
- `X3Canvas` 只會為 `peakEndTag === '最高'` 的 MOT 展開。有多個峰值 MOT 時用下拉選單選擇，預設取第一個。
- 畫布各格定義在 `X3Canvas.tsx` 的 `CELLS` 陣列。每一格的欄位：
  - `num`：畫布上的格號，不等於陣列順序。
  - `gridArea`：CSS grid 座標。
  - `autoFill(state, mot)`（選填）：有這個函式的格子是唯讀的，內容由 MOT 和戰略資料推導。
- 沒有 `autoFill` 的格子是手填格，內容存在 `state.x3Canvas[num]`。**`x3Canvas` 不分 MOT**：切換選中的峰值 MOT 時，手填內容不會跟著換。

### 樣式

- Tailwind v4 透過 `@tailwindcss/vite` 外掛載入，沒有 `tailwind.config`。
- 自訂的玻璃擬態／新擬態 class（`.glass`、`.glass-strong`、`.glass-dark`、`.neu-*`、`.input-glass`）定義在 `src/index.css`，元件會把它們和 Tailwind utilities 混著用。帳號相關畫面共用的 class 字串在 `src/components/uiClasses.ts`。
- 圖示使用 `lucide-react`。

## 後端架構（`server/src/`）

- `server.ts` 是進入點：讀環境變數（`env.ts`）→ 跑遷移 → 視需要建立第一位管理員 → 啟動。`app.ts` 的 `createApp({ env, pool })` 組出整個 Hono app，測試直接呼叫 `app.request()`，不開 port。
- **遷移**是 `migrations.ts` 裡的 SQL 字串常數，啟動時自動套用。只能往後加：已套用過的不可修改，要改結構就新增一筆。
- **認證**（`auth.ts`、`users.ts`）：密碼用 scrypt 雜湊，所有 scrypt 運算都經過一個全域閘門（同時 2 個、排隊 20 個，滿了回 503 `busy`），避免未登入者用大量登入請求拖垮服務。session 是資料庫裡的一列，cookie 存隨機 token、資料庫只存它的 SHA-256；cookie 名稱在 production 是 `__Host-motx_session`，其他環境是 `motx_session`。每個請求都重查資料庫，所以停用、降級、改密碼會立刻生效。登入限流是記憶體內、以 email 為鍵（重啟就清空）；它和 scrypt 閘門都**只適用單一行程**，不要部署成多個副本。
- **建立 session 一律走 `users.ts` 的 `createSession`**：它是條件式寫入並鎖住使用者那一列（仍啟用中，且密碼雜湊仍是登入時驗過的那個）。任何會讓憑證失效的操作（改密碼、移除密碼、停用、刪除）都必須在同一個交易內先鎖住使用者那一列、再刪 session，兩邊才會互相等待；`server/tests/integration/session-race.test.ts` 在守這個不變式。
- **CSRF**：`/api/*` 的非 GET 請求必須帶 `X-Requested-With: XMLHttpRequest`，而且有 `Origin` 標頭時必須在允許清單內。清單是 `APP_ORIGIN`，非 production 另外接受 `localhost`／`127.0.0.1` 的 5173 和伺服器自己的 port。
- **角色只有 `admin` 和 `user`**。`users.ts` 在交易內鎖列後檢查「系統至少保留一位啟用中的管理員」（`last_admin`）；管理員不能刪除自己。`password_hash` 為 NULL 代表這個帳號只能從 Wiwi Hub 登入。
- **Wiwi Hub 登入**（`hub-sso.ts` 驗票、`app.ts` 的 `GET /sso/callback`）：Hub 簽的短效 HS256 票證，共用密鑰 `HUB_JWT_SECRET`，audience 是 `motx-app`。政策：用票證裡的 email 對應**既有且啟用中**的帳號，不會自動建立帳號，角色以 MOTX 自己的資料為準；一進入接票流程就先結束原本的登入；失敗導回 `/?sso=invalid` 或 `/?sso=no_account`；沒設密鑰時這個路徑回 404。這套行為要和 `~/Developer/wiwi-hub-2/CLAUDE_CONTEXT.md` §7.1 的接入規範一致，不要單方面改。正式環境已開通（2026-12-11）：Hub 的 MOTX 卡片直接導到 `/sso/callback`，所以改這個路徑、或在正式環境拿掉密鑰之前，要先改 Hub 那邊的卡片設定（步驟見 `docs/RUNBOOK_GO_LIVE.md` 的回滾）。
- **畫布**（`canvas.ts`）：每位使用者一列 jsonb。`validateCanvasState` 逐欄驗證型別、長度和列舉值，回傳正規化後的新物件；文字會先移除 NUL、把孤立代理對換成 U+FFFD 再檢查長度（jsonb 不收這兩種內容）。`PUT /api/canvas` 的本文上限是 1 MiB，其他路由是 256KB。
- **靜態檔**（`static.ts`）：提供 `STATIC_DIR`（預設 `./dist`），不跟隨指向根目錄外的 symlink；找不到的非 `/assets/*` 路徑回 `index.html`，`/api/*`、`/sso/*`、`/healthz/*` 的未知路徑一律回 404、不會落到 SPA。
- 錯誤回應格式固定是 `{ error: { code, message } }`，`message` 是可以直接顯示給使用者的中文。log 不可以印出密碼、票證、連線字串或 email。

## 部署

- `deploy/coolify/Dockerfile`：用 Node 22 建置前後端，執行期映像只有 `dist/` 和打包好的 `server.cjs`（沒有 `node_modules`），以非 root 身分在 port 80 執行，健康檢查打 `/healthz`。對應的 Coolify 應用是 `motx`（見 `~/Developer/REGISTRY.md`）；push 到 `main` 會自動部署。
- 執行期**必須**有 `DATABASE_URL`；`NODE_ENV=production` 時還必須有 `APP_ORIGIN`，缺了會啟動失敗。完整清單在 `.env.example` 和 `docs/accounts-design.md` §2。
- 本機測試映像檔：`docker build -f deploy/coolify/Dockerfile -t motx .`，執行時要給 `-e DATABASE_URL=... -e APP_ORIGIN=http://localhost:8080`（見 Dockerfile 開頭的註解）。
- `package.json` 的 `overrides` 是相依套件的安全修補（commit e455f74）。升級相依套件時要保留這些設定，或重新檢查是否仍然需要。
