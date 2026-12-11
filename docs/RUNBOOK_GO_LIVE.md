# 上線步驟：帳號、登入與畫布保存

這份文件給負責上線的人照著做。MOTX 從「純靜態網站」變成「有資料庫、需要登入的網站」，所以**上線順序很重要**：先準備好資料庫與環境變數，最後才合併分支。Coolify 畫面上的細節我沒有親眼確認，標「未確認」的地方請以實際畫面為準。

---

## 步驟 1：在 Coolify 建一個 Postgres 並取得連線字串

1. 打開 Coolify，進入放 motx 應用的那個 Project／Environment。
2. 按 **New Resource**，在 Databases 底下選 **PostgreSQL**（已用 17 與 18 跑過全部測試）。接著選 server 與 destination：**兩個都要和 motx 應用相同**，內部連線才通。
3. 按 **Start**，等狀態變成 running（healthy）。
4. 在資料庫的 **General** 頁複製 **Postgres URL (internal)**。不需要開 Public access。
5. 把連線字串複製起來，下一步會用到。**不要貼進任何文件或聊天室。**

確認：資料庫狀態是 Running，且你手上有一串以 `postgres://` 開頭的連線字串。

## 步驟 2：在 Coolify 的 motx 應用設定環境變數

1. 進入 motx 應用，打開左側選單的 **Environment Variables** 頁。
2. 按 **Add**，填 Name 與 Value，再按 **Add Variable**；逐一新增下表的變數。**值由你自己貼上，這份文件不寫值。**

| 變數 | 必填 | 用途 |
|---|---|---|
| `DATABASE_URL` | 是 | 步驟 1 取得的 Postgres 連線字串。缺少時容器啟動失敗。 |
| `NODE_ENV` | 否 | **不用設**，映像內已固定為 `production`（登入 cookie 會加 `Secure`，並要求設定 `APP_ORIGIN`）。 |
| `APP_ORIGIN` | 是 | 對外網址的 origin，例如 `https://motx.wiwiapps.com`（不要結尾斜線、不要路徑）。用來檢查請求的 Origin 標頭。缺少時容器啟動失敗。 |
| `BOOTSTRAP_ADMIN_EMAIL` | 建議（第一次） | 第一位管理員的 Email。啟動時這個 Email 若還沒有帳號，就建立一個啟用中的 admin。 |
| `BOOTSTRAP_ADMIN_PASSWORD` | 建議（第一次） | 第一位管理員的初始密碼（8 到 128 個字元，不得與 Email 相同）。 |
| `BOOTSTRAP_ADMIN_NAME` | 否 | 第一位管理員的姓名，預設「管理員」。 |
| `HUB_JWT_SECRET` | 否 | 與 Wiwi Hub 相同的共用密鑰，用來驗證 Hub 登入票證。未設就沒有 Hub 登入。貼的時候前後不能有空白或換行，否則視同未設。 |
| `HUB_LOGIN_URL` | 否 | Hub 啟動 MOTX 的網址（`https://<hub 網域>/launch/motx-app`）。有設才會在登入頁顯示「用 Wiwi Hub 登入」。 |

不需要設定 `PORT`（映像內已固定為 80，Coolify 的應用埠維持 80）。`STATIC_DIR` 也不用設。

3. 每個變數的 **Build time** 選「Not available during build」（這些值只在執行期需要，不要帶進建置過程），**Runtime** 維持「Available in the container」。新增或修改後要重新部署或重啟才會生效；合併分支觸發的那次部署就會套用。

確認：環境變數頁能看到上表中你要用的每一個鍵（值被遮蔽也沒關係）。

## 步驟 2b：把 motx 的記憶體上限調高

motx 原本是靜態網站，記憶體上限設得很小（64 MB）。新版是 Node 服務，實測：

- 上限 64 MB：平常能跑（閒置約 20 MB），但「多人同時儲存大畫布＋同時登入」時容器會被系統強制終止（exit code 137），當下所有請求失敗。
- 上限 512 MB：同樣的測試全部成功，記憶體峰值 68 MB。

請在 motx 應用左側選單的 **Resource Limits** 頁，把 Memory 區的 **Memory limit** 改成 `512m`（至少 `256m`），再按 **Save changes**。這個設定同樣是下一次部署才生效（頁面上方會出現「Changes pending」）。

## 步驟 3：順序——先做完 1、2、2b，才把分支合併進 main

合併進 `main` 會自動觸發部署。新版容器沒有 `DATABASE_URL` 或 `APP_ORIGIN` 就會啟動失敗，Coolify 會保留舊版繼續服務或顯示部署失敗（行為未確認）。所以：

1. 確認步驟 1、2、2b 都完成。
2. 把 `feat/accounts` 分支合併進 `main`（在 GitHub 的 PR 頁面操作）。
3. 回到 Coolify 看這次部署的 Logs。成功時會看到 `motx listening on port 80`；第一次若有設 `BOOTSTRAP_ADMIN_*`，還會看到 `bootstrap admin created`。資料庫的資料表由容器啟動時自動建立，不需要手動執行 SQL。

確認：部署狀態是 Running 且 healthy（映像內建健康檢查 `/healthz`）。

## 步驟 4：部署後的黑盒檢查

在自己的電腦用終端機執行（把 `<網址>` 換成 `APP_ORIGIN` 的值）：

1. `curl -i <網址>/healthz` → 應該是 `200`，內容 `{"ok":true}`。
2. `curl -i <網址>/api/auth/me` → 未登入應該是 `401`。
3. `curl -i "<網址>/sso/callback?sso_token=x"`
   - 沒有設 `HUB_JWT_SECRET`：應該是 `404`，且沒有 `Set-Cookie`。
   - 設了 `HUB_JWT_SECRET`：壞票應該是 `302`，`Location: /?sso=invalid`。
4. 用瀏覽器打開網址，應該看到登入頁（而不是舊的畫布）。

若第 3 項設了密鑰卻得到 404，多半是貼上時帶了前後空白或換行；容器 Logs 會有一行「HUB_JWT_SECRET 已設定但不可用」的警告。

## 步驟 5：第一次登入

1. 用 `BOOTSTRAP_ADMIN_EMAIL` 與 `BOOTSTRAP_ADMIN_PASSWORD` 登入。
2. **立刻按頂部的「變更密碼」改成新的密碼**（初始密碼曾經貼在環境變數裡，視為已外洩）。
3. 到「使用者管理」頁新增同仁與外部使用者的帳號。
4. 之後修改 `BOOTSTRAP_ADMIN_*` 這幾個變數**對既有帳號完全沒有作用**（不會重設密碼、不會改角色）。
5. 改完密碼後，把 `BOOTSTRAP_ADMIN_EMAIL` 和 `BOOTSTRAP_ADMIN_PASSWORD` **兩個都**從 Coolify 移除（Coolify 會在 Preview deployments 區另存一份同名變數，也一起刪）。兩個都留著的話，日後這個帳號若被刪除，下一次啟動會用那組初始密碼把它重新建回來。只移除密碼、留著 Email 也不會出錯：帳號還在時這組變數完全沒有作用；但帳號若被刪除，下一次啟動會失敗並提示缺少 `BOOTSTRAP_ADMIN_PASSWORD`。所以最乾淨的做法是兩個都移除。

確認：改密碼後用新密碼重新登入成功；用舊的初始密碼登入失敗。

## 步驟 6：開通 Wiwi Hub 登入

正式環境已於 2026-12-11 照下面的順序開通，並實測通過。以後重建環境時，兩邊也要照這個順序做；Hub 那邊的變更由 Hub 專案處理：

1. MOTX 先上 `/sso/callback`。沒設 `HUB_JWT_SECRET` 時它回 404，所以可以先部署。
2. 在 Coolify 的 motx 新增兩個變數（都不帶進建置）：`HUB_JWT_SECRET` 填和 Hub 相同的值（由有權限的人自己貼，前後不能有空白或換行）；`HUB_LOGIN_URL` 填 `https://<hub 網域>/launch/motx-app`。然後重新部署 motx，變數才會生效。
3. 用步驟 4 第 3 項確認：壞票打 `/sso/callback` 由 `404` 變成 `302`、`Location: /?sso=invalid`。登入頁會出現「用 Wiwi Hub 登入」。
4. 確認之後，Hub 才把 `motx-app` 這張卡的網址改成 `https://motx.wiwiapps.com/sso/callback` 並開啟 SSO。順序反過來的話，點卡片會落在 404。
5. 從 Hub 登入、點 MOTX 卡片，應該不用輸入密碼就直接進到畫布。

### 讓同仁從 Hub 進 MOTX

兩邊都要開好：

- **MOTX**：在「使用者管理」用**和 Hub 相同的 Email** 建帳號（不分大小寫、前後空白會被去掉）。可以不設密碼，這樣只能從 Hub 登入。MOTX **不會**自動建立帳號：找不到對應的啟用中帳號時，會回到登入頁並顯示「這個 Email 在 MOTX 沒有啟用中的帳號，請聯絡管理員。」
- **Hub**：在 Hub 後台給這個人 MOTX 這張卡的權限。
- 角色（管理員或一般使用者）以 MOTX 自己的設定為準，不看這個人在 Hub 的角色。

## 上線前要知道的限制與建議

- **一定要走 HTTPS**。正式環境的登入 cookie 名稱是 `__Host-motx_session`，瀏覽器只在 HTTPS 下接受它；用 http 開正式站會登入後立刻被當成未登入。
- **只能跑一個實例**。登入限流和密碼運算的併發上限都記在行程的記憶體裡，Coolify 上不要把 motx 設成多個副本。
- **替資料庫設定備份**。帳號和所有人的畫布都在步驟 1 那個 Postgres 裡。在資料庫的 **Backups** 頁按 **Add**，Frequency 填 `daily`，再到該排程的 **Retention** 頁設定保留份數（在欄位裡按 Enter 送出，看到「Backup updated successfully」才算存成功）；最後按一次 **Back Up Now**，到 **Executions** 確認狀態是 Success。預設只存在資料庫所在的那台伺服器上：防得了誤刪與資料庫損壞，防不了整台伺服器出事，要防後者得另外設定 S3 storage。回滾應用程式不會動到資料庫，但資料庫本身壞了就只能靠備份。
- **建議在反向代理加一層以 IP 為鍵的限流**（選做）：對 `POST /api/auth/login` 限制每個 IP 每分鐘 10 到 20 次。應用程式本身已有以 Email 為鍵的鎖定，以及全站同時只算 2 筆密碼、超過排隊上限回 `503` 的保護；代理層限流是多一道防線。Coolify／Traefik 的設定方式未確認。
- **Wiwi Hub 登入沿用 Hub 的共用接入規範**。MOTX 這邊照規範實作、沒有單方面加料；規範層級若要調整（例如票證的使用次數限制），應在 Hub 端統一處理，讓所有接入的系統一起受益。相關討論不放在這個公開的 repo。

## 步驟 7：回滾

- **整體回滾**：先照下一項請 Hub 那邊把 MOTX 這張卡改回純連結（舊版沒有 `/sso/callback`，不先改的話從 Hub 點卡片會壞）。再在 Coolify 的 motx 應用，重新部署上一個版本（Deployments 列表中選舊的那一筆，按鈕名稱未確認）。注意：舊版是純靜態網站，沒有登入；資料庫裡的帳號與畫布資料會保留在 Postgres，不會被刪除，再次部署新版即可繼續使用。
- **只關掉 Hub 登入**：兩邊要一起改。先請 Hub 那邊把 MOTX 這張卡的 SSO 關掉、網址改回 `https://motx.wiwiapps.com`（Hub 後台的改法立即生效，但 Hub 下次重啟就會被它自己的程式設定蓋回，要長期關閉得改 Hub 的程式設定）；再在 Coolify 清掉（或刪除）motx 的 `HUB_JWT_SECRET` 和 `HUB_LOGIN_URL`，重新部署或重啟。`/sso/callback` 會回 404，登入頁只剩 Email＋密碼。只清 MOTX 這邊的話，從 Hub 點卡片會落在 404。
- **有人被鎖在外面**：同一個 Email 連續輸入錯誤密碼 5 次會暫停 15 分鐘（記憶體內計數），重啟容器也會立即清除。
