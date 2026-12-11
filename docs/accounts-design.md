# 帳號、登入與畫布保存：設計與 API 合約

> 2026-12-11 使用者裁定：(1) 同仁可從 Wiwi Hub 登入，外部使用者用 MOTX 自己的 email＋密碼登入，MOTX 內要有管理頁；(2) 每個人的畫布要跟著帳號保存。
> 本檔是前端與後端共同遵守的合約。要改合約先改這個檔。

## 1. 架構

- 單一服務：Node 22 的 Hono 伺服器同時提供 API 與建置後的 SPA（`dist/`），資料庫是 Postgres。
- 參考實作：`~/Developer/wiwi-inout-scan`（Hono＋`@hono/node-server`＋`pg`、scrypt 密碼、DB session、Hub 驗票，已上線）。寫法先看它，但**本專案裝的是 hono 5 與 @hono/node-server 2**，API 以 `node_modules` 內的型別為準，不要照抄舊版寫法。
- 目錄：
  - `server/src/`：後端原始碼（TypeScript、ESM、無框架以外的相依）。
  - `server/tests/`：vitest（`unit/`、`integration/`）。
  - `src/`：前端（既有）。後端只允許匯入 `src/types.ts`（列舉常數與上限的唯一來源），不得匯入其他前端檔案。
- 建置：`npm run build` ＝ `tsc -b`（前端型別）→ `vite build` → `tsc -p server/tsconfig.json`（後端型別，noEmit）→ esbuild 把 `server/src/server.ts` 打包成單一檔 `server/dist/server.cjs`（含 `hono`、`pg`；`pg-native` 設為 external）。
- 執行期映像只放 `dist/` 與 `server/dist/server.cjs`，**不放 `node_modules`**。資料庫遷移的 SQL 以字串常數寫在 `server/src/migrations.ts`，不讀檔案系統。

## 2. 環境變數

| 變數 | 必填 | 說明 |
|---|---|---|
| `DATABASE_URL` | 是 | Postgres 連線字串。缺少時啟動失敗（結束碼非 0）。 |
| `PORT` | 否 | 預設 8787；Docker 映像內設為 80。 |
| `NODE_ENV` | 否 | `production` 時 cookie 改用 `__Host-motx_session`（帶 `Secure`），且 `APP_ORIGIN` 必填。 |
| `APP_ORIGIN` | production 必填 | 對外網址的 origin，例如 `https://motx.wiwiapps.com`。用於 Origin 檢查。 |
| `BOOTSTRAP_ADMIN_EMAIL`、`BOOTSTRAP_ADMIN_PASSWORD`、`BOOTSTRAP_ADMIN_NAME` | 否 | 啟動時若這個 email 還沒有帳號，就建立一個啟用中的 admin。帳號已存在則**完全不動**（不重設密碼、不改角色；已停用或被降級的帳號也不會被恢復），而且不檢查 `BOOTSTRAP_ADMIN_PASSWORD`／`BOOTSTRAP_ADMIN_NAME`，所以帳號建好後可以把它們移除。帳號不存在而密碼缺少或不合規定時啟動失敗；email 不合法時一律啟動失敗。name 預設「管理員」。 |
| `HUB_JWT_SECRET` | 否 | 與 Wiwi Hub 相同的密鑰。未設、空白、或前後帶空白／換行一律視同未設，此時 `/sso/callback` 回 404。 |
| `HUB_LOGIN_URL` | 否 | Hub 啟動 MOTX 的網址（`https://<hub>/launch/motx-app`）。有設才在登入頁顯示「用 Wiwi Hub 登入」。 |

祕密值只放環境變數，不進 git。`.env.example` 只放鍵名與假值。

## 3. 資料表（`server/src/migrations.ts` 的第一筆遷移）

```sql
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,                 -- 一律存 trim＋小寫後的值
  name text NOT NULL,
  password_hash text,                  -- NULL＝沒有密碼，只能經 Hub 登入
  role text NOT NULL CHECK (role IN ('admin','user')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX users_email_key ON users (email);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,         -- cookie 內 token 的 SHA-256（hex）
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE canvases (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

第二筆遷移 `002_sessions_expires_at_idx`：`CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);`（清除過期 session 用）。

遷移執行器：`schema_migrations(name text primary key, applied_at timestamptz)`；啟動時在 advisory lock 內依序套用未套用的遷移，每筆一個交易。遷移失敗則啟動失敗。伺服器**先跑完遷移與 bootstrap，才開始 listen**。

## 4. 密碼與 session

- 密碼雜湊：`node:crypto` 的 scrypt，格式 `scrypt$N$r$p$salt$hash`（照 `wiwi-inout-scan/src/auth.ts`）。比對用 `timingSafeEqual`。帳號不存在、停用或沒有密碼時，仍做一次假比對，讓回應時間接近。
- scrypt 全域閘門：`hashPassword` 與 `verifyPasswordHash`（含假比對）都經過同一個閘門，同時最多 2 個在算、排隊上限 20 個，超過就立刻失敗；路由回 503 `busy`（見第 5 節），這種失敗**不計入**登入失敗次數。數值是 `auth.ts` 的 `SCRYPT_MAX_CONCURRENT`、`SCRYPT_MAX_QUEUED`。
- 密碼規則（刻意簡單，錯誤訊息要把規則講清楚）：8 到 128 個字元；不得等於該帳號的 email。沒有其他組成限制。
- email 規則：trim＋小寫後，長度 3–254，恰好一個 `@`、兩側非空，不含空白、控制字元（Cc）、格式字元（Cf）或孤立代理對。
- 姓名規則：trim 後 1–100 個字元，不含控制字元。
- session：cookie 名稱在非 production 是 `motx_session`，**production 是 `__Host-motx_session`**（`*.wiwiapps.com` 底下有其他系統，`__Host-` 前綴擋 cookie tossing）；讀取時只認該環境的那個名稱。值是 32 個隨機位元組的 base64url；資料庫只存它的 SHA-256。屬性：`HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age` 30 天、production 加 `Secure`。`__Host-` 的規則：設定與**清除**（登出、Hub 登入失敗）的 Set-Cookie 都必須帶 `Secure` 與 `Path=/`，且不可帶 `Domain`。效期從登入起算 30 天，不因使用而延長。
- session 有效的條件：資料列存在、未過期、使用者 `is_active`。每個請求都重查資料庫，角色以資料庫為準。
- 下列情況刪除該使用者的 session：登出（只刪這一個）；被停用；被刪除；密碼被改或被移除（自己改密碼時保留當下這一個，其餘刪除）。
- 建立 session 是**條件式寫入**（`users.ts` 的 `createSession`）：同一個 SQL 內鎖住（`FOR SHARE`）使用者那一列，並要求使用者仍 `is_active`，且（密碼登入時）`password_hash` 仍等於登入時驗過的那個雜湊（Hub 登入沒有密碼可比，只要求 `is_active`）。寫入 0 列就當作登入失敗（密碼登入回 401 `invalid_credentials`，Hub 登入導向 `/?sso=no_account`），不發 cookie。改密碼、移除密碼、停用、刪除（管理員 PATCH／DELETE、本人 change-password）都在**同一個交易內先鎖住該使用者那一列再刪 session**，兩邊互相等待。不變式：這些動作一旦提交，用變更前的憑證進行中的登入不會留下有效 session。
- 密碼登入成功時，若請求帶著舊的 session cookie，先刪掉那一筆舊 session 再發新的（Hub 登入本來就這樣做）。
- 登入限流（記憶體內、以正規化後的 email 為鍵，**不以 IP 為鍵**）：同一個 email 在 15 分鐘內失敗 5 次就暫停，回 429，時間過了自動恢復；登入成功則歸零。email 存不存在都一樣計數。紀錄數上限 10,000 筆；容量滿時先回收已過期的紀錄，仍滿就只淘汰「未鎖定」的最舊紀錄；如果全部都是未過期的鎖定紀錄，就不新增，且不在表內的 key 一律視為鎖定（fail closed），直到有紀錄過期。因此已鎖定的 key 在整個時間窗內保持鎖定，紀錄數永遠不超過上限。Hub 登入不受這個限流影響。
- 登入時 email 不符合 email 規則（含 NUL、過長、含空白等）一律直接回 401 `invalid_credentials`：不查資料庫、不做 scrypt、不計入限流。

## 5. HTTP 合約

共通規則：

- `/api/*` 的回應一律 `Cache-Control: no-store`、JSON。錯誤格式：`{ "error": { "code": "<代碼>", "message": "<給使用者看的中文訊息>" } }`。
- `/api/*` 的非 GET／HEAD 請求必須帶標頭 `X-Requested-With: XMLHttpRequest`，否則 403 `csrf`；若有 `Origin` 標頭，必須等於 `APP_ORIGIN`（非 production 時另外接受 `localhost`／`127.0.0.1` 的 5173 port（Vite）與伺服器自己的 `PORT`（直接開 `npm start` 時瀏覽器送的同源 Origin）），否則 403 `bad_origin`。有請求本文時 `Content-Type` 必須是 `application/json`，否則 415 `unsupported_media_type`。本文上限 256 KB（`PUT /api/canvas` 是 1 MiB，因為合法的最大畫布約 0.6 MB），超過回 413 `payload_too_large`；不是合法 JSON 回 400 `bad_request`。
- 未登入打需要登入的端點回 401 `unauthenticated`；非 admin 打 `/api/admin/*` 回 403 `forbidden`。
- 所有回應加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: same-origin`。HTML 回應加 CSP：`default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`。
- 未知的 `/api/*` 路徑回 404 JSON，不落到 SPA；判斷用 Hono 解碼後的路徑，所以 `/%61pi/x` 也一樣。`/sso/*`、`/healthz/*` 的未知路徑回 404，同樣不落到 SPA。
- 503 `busy`（訊息「系統忙碌中，請稍後再試。」，帶 `Retry-After`）：scrypt 閘門滿載時，任何需要做密碼雜湊或比對的端點（登入、change-password、管理端設定密碼）都可能回這個；請稍後重試。
- 靜態檔（`dist/`）：以 `realpath` 檢查解析後的實際路徑仍在根目錄內，指向外面的 symlink 當成找不到。

使用者物件（`User`）：

```ts
{ id: string; email: string; name: string; role: 'admin' | 'user'; hasPassword: boolean }
```

管理端的使用者物件（`AdminUser`）另加：`isActive: boolean; createdAt: string; lastLoginAt: string | null`（ISO 字串）。`password_hash` 永遠不回傳。

### 5.1 公開端點

- `GET /healthz` → 200 `{ "ok": true }`。不查資料庫。
- `GET /api/auth/config` → 200 `{ "hubLoginUrl": string | null }`。
- `POST /api/auth/login`，本文 `{ email, password }`
  - 200 `{ user: User }`，並設定 session cookie、更新 `last_login_at`。
  - 401 `invalid_credentials`：email 不合格、不存在、停用、沒有密碼、密碼錯，訊息都相同。
  - 429 `too_many_attempts`。
  - 503 `busy`：scrypt 閘門滿載，不計入失敗次數。
  - 400 `bad_request`：欄位缺少或型別不對。
- `POST /api/auth/logout` → 204，刪除這個 session、清 cookie。未登入也回 204。

### 5.2 Hub 登入：`GET /sso/callback?sso_token=<JWT>`

照 Wiwi Hub `CLAUDE_CONTEXT.md` §7.1 第 3 步的政策與 D69 的統一裁定：

1. `HUB_JWT_SECRET` 不可用 → 404 JSON，**不送 Set-Cookie**。
2. 其餘情況，不論成功或失敗，都先結束這個瀏覽器原本的登入：刪除 cookie 對應的 session 資料列，並清 cookie。
3. `sso_token` 必須恰好出現一次，以 `server/src/hub-sso.ts` 驗證（從 `wiwi-inout-scan/src/hub-sso.ts` 移植，`HUB_AUDIENCE` 改成 `motx-app`；嚴格 base64url、`alg` 必須 HS256、`iss=wiwi-hub`、`exp`／`iat` 容忍 30 秒、壽命上限 600 秒）。任何問題 → 302 `/?sso=invalid`。
4. 票證內的 email 套用第 4 節的 email 規則後，查啟用中的帳號。查無或停用 → 302 `/?sso=no_account`。**不自動建立帳號**；姓名與角色以 MOTX 自己的資料為準，不採用票證內的值。
5. 成功 → 建立新 session、更新 `last_login_at` → 302 `/`。
6. 回應一律 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`；`Location` 只用相對路徑；不接受 `next`／`redirect` 之類的參數；資料庫出錯時導向 `/?sso=invalid`，不回 500。
7. log 只記 `hub-sso <原因標籤>`，不記票證、密鑰或 email。

### 5.3 需要登入的端點

- `GET /api/auth/me` → 200 `{ user: User }`。
- `POST /api/auth/change-password`，本文 `{ currentPassword, newPassword }`
  - 204；刪除該使用者其他的 session。
  - 400 `no_password`：這個帳號沒有密碼（只能經 Hub 登入），要由管理員設定。
  - 401 `invalid_credentials`：目前密碼錯（計入登入限流；被暫停時回 429）。
  - 400 `invalid_password`：新密碼不符規則。
- `GET /api/canvas` → 200 `{ state: AppState | null, updatedAt: string | null }`。
- `PUT /api/canvas`，本文 `{ state: AppState }` → 200 `{ updatedAt: string }`；400 `invalid_state`。
  - 每個帳號一份畫布，後寫的覆蓋先寫的。
  - 伺服器以 `server/src/canvas.ts` 驗證並正規化：只保留 `AppState` 定義的欄位；列舉值必須在 `src/types.ts` 的清單內；`mots` 至多 `MAX_MOTS`；每個維度的品牌訊息至多 `MAX_MESSAGES_PER_DIMENSION`；id 符合 `/^[A-Za-z0-9-]{1,64}$/`；文字上限是 `src/types.ts` 的 `TEXT_LIMITS`（`brandName` 200、`taDescription` 2,000、`messageText` 500、`motText` 2,000、`x3Cell` 5,000 字，前端 `maxLength` 也用同一組）；`x3Canvas` 的鍵必須是 1–26 的整數（JSON 內是字串鍵）；
  - 文字欄位先正規化再檢查長度：移除 `\u0000`、孤立代理對換成 `U+FFFD`（jsonb 不收這兩種內容；整份拒絕會讓使用者之後所有編輯都存不進去）。`linkedMessageId` 與 `x3SelectedMotId` 是空字串或合格的 id。

### 5.4 管理端點（admin）

- `GET /api/admin/users` → 200 `{ users: AdminUser[] }`，依 `createdAt` 由舊到新。
- `POST /api/admin/users`，本文 `{ email, name, role, password? }` → 201 `{ user: AdminUser }`
  - `password` 省略＝不設密碼（只能經 Hub 登入）。
  - 409 `email_taken`；400 `invalid_email`／`invalid_name`／`invalid_role`／`invalid_password`。
- `PATCH /api/admin/users/:id`，本文是下列欄位的任意子集：`{ email, name, role, isActive, password }` → 200 `{ user: AdminUser }`
  - `password` 是字串＝設定新密碼；`null`＝移除密碼。
  - 404 `not_found`；409 `email_taken`；409 `last_admin`：這次修改會讓系統沒有任何「啟用中的 admin」。
  - 停用、改密碼或移除密碼時刪除對方的 session（對象是自己且只是改密碼時，保留當下這一個）。
  - `:id` 通過 UUID 格式檢查後一律轉小寫再使用（含與操作者 id 的比較），大寫的自己 id 一樣回 `cannot_delete_self`。
- `DELETE /api/admin/users/:id` → 204；404 `not_found`；409 `cannot_delete_self`；409 `last_admin`。刪除會連帶刪掉對方的 session 與畫布。
- 「最後一個啟用中的 admin」的檢查與寫入要在同一個交易內完成，並鎖住相關資料列，兩個同時進行的請求不能一起通過。

## 6. 前端行為

- 沒有 router。`App` 依登入狀態決定畫面：載入中 → 登入頁 → 主畫面。
- API 呼叫集中在 `src/api/`，每個請求帶 `credentials: 'same-origin'`；非 GET 請求帶 `X-Requested-With: XMLHttpRequest`。任何端點回 401 `unauthenticated` 時回到登入頁。
- 登入頁：email、密碼、錯誤訊息；`hubLoginUrl` 不是 null 時顯示「用 Wiwi Hub 登入」連結。網址帶 `?sso=invalid` 或 `?sso=no_account` 時顯示對應訊息（白名單，其他值忽略），並立刻用 `history.replaceState(window.history.state, '', '/')` 清掉參數。
  - `invalid`：「Wiwi Hub 登入票證無效或已逾時，請回 Hub 重新點一次。」
  - `no_account`：「這個 Email 在 MOTX 沒有啟用中的帳號，請聯絡管理員。」
- 主畫面頂部顯示使用者姓名、儲存狀態、「變更密碼」（`hasPassword` 為 true 才顯示）、「登出」。admin 多一個分頁「使用者管理」。
- 使用者管理頁：列表（姓名、email、角色、狀態、是否有密碼、最後登入）、新增、編輯（姓名、email、角色、啟用／停用）、設定或移除密碼、刪除。刪除與移除密碼要有頁面內的確認步驟。**不得使用 `window.alert`／`confirm`／`prompt`**。API 回的錯誤訊息要顯示出來。
- 畫布保存：登入後先 `GET /api/canvas`，有資料就當成 `AppProvider` 的初始狀態；之後狀態一有變動，延遲約 1 秒後 `PUT /api/canvas`。頂部顯示「已儲存／儲存中…／儲存失敗」。頁面隱藏或關閉時（`pagehide`、`visibilitychange`）用 `fetch(..., { keepalive: true })` 送出尚未存的變動。換帳號登入時狀態要整個重來（`AppProvider` 以使用者 id 當 key）。
- ESLint 的 `react-refresh/only-export-components` 仍然有效：`.tsx` 只匯出元件，hook 與 context 放 `.ts`。

## 7. 本機開發

- `docker compose up -d postgres`：Postgres 在主機的 **5493** port（資料庫 `motx`，另建 `motx_test` 給整合測試）。
- `npm run dev:server`：後端在 8787；`npm run dev`：Vite 在 5173，把 `/api`、`/sso`、`/healthz` 代理到 8787。
- `npm test`：vitest（單元＋整合；整合測試需要上面的 Postgres）。

## 8. 範圍外（這次不做）

- 一個帳號多份畫布、畫布分享、版本紀錄。
- 忘記密碼信件、自助註冊、兩步驟驗證。
- 稽核紀錄。
