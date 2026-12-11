# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 專案概要

MOTX 峰值體驗戰略設計畫布系統：純前端 SPA（Vite 7 + React 19 + TypeScript + Tailwind v4）。沒有後端、API、router 或持久化。`README.md` 是 Vite 範本原文，沒有專案資訊。UI 文案全部是繁體中文。

## 指令

```bash
npm ci              # 安裝相依套件
npm run dev         # 開發伺服器
npm run build       # tsc -b && vite build
npm run lint        # eslint .
npm run preview     # 預覽 build 產物
```

- **沒有測試框架，也沒有測試檔**。驗證方式：`npm run build` 通過，再到瀏覽器把三個分頁實際操作一遍。
- `tsconfig.app.json` 開了 `strict`、`noUnusedLocals`、`noUnusedParameters`。build 會先跑 `tsc -b`，所以未使用的變數或參數會讓 build 失敗（Docker 部署也會一起失敗）。
- `npm run lint` 目前是乾淨的。ESLint 開了 `react-refresh/only-export-components`：`.tsx` 檔只能匯出元件，hook、常數、context 物件要放在另外的 `.ts` 檔。

## 架構

### 三分頁流程（`src/App.tsx` 用 `useState` 切換）

1. **戰略設定**（`StrategySetup`）：品牌名、TA（描述加四種類型）、四個維度的品牌訊息（每個維度最多 3 則）。
2. **MOT 設計**（`MOTDesign` → `MOTCard`）：最多 8 個 MOT。每個 MOT 綁定一個維度、峰終標籤、同維度的一則品牌訊息、認知系統、情緒動機和增量／存量。
3. **可視化輸出**（`Visualization`）：`BrandWheel`、`StrategyTable`、`X3Canvas`。內容全部由 state 推導而來，只有 X3 的手填格例外。

### 狀態

- 所有狀態集中在單一 `AppContext`（`useState`），元件只透過 context 提供的 action 修改狀態。
- 檔案分成兩個：`src/context/AppContext.tsx` 只放 `AppProvider`（狀態與所有 action 的實作）；`src/context/useAppContext.ts` 放 context 物件、`AppContextValue` 型別和 `useAppContext` hook。新增 action 時兩邊都要改。
- 資料只存在記憶體裡，**重新整理頁面就會清空**。目前沒有 localStorage、匯出或任何後端。

### 領域型別（`src/types.ts` 是唯一來源）

- 列舉都寫成 `as const` 陣列，再衍生出 union type。**這些值本身就是中文字串**（例如 `'進店率'`、`'最高'`、`'小紅'`），同時拿來當 key、顯示文字和比較值。元件裡有硬編碼的比較，例如 `peakEndTag === '最高'`，所以改名時要全域搜尋這些字面值。
- `*_LABELS`、`DIMENSION_SLOGANS` 是對應的副標文字。

### 跨實體不變式（在 `AppContext` 的 action 內維護）

- `MOT.linkedMessageId` 只能指向**同一維度**的 `BrandMessage`。MOT 改維度時會清空這個欄位；刪除 BrandMessage 時，會一併清掉所有引用它的 MOT 的這個欄位。
- 上限 `MAX_MOTS`、`MAX_MESSAGES_PER_DIMENSION` 由 action 強制。`addMOT`／`addBrandMessage` 回傳的 boolean 是在 `setState` 的 updater 裡設定的，React 不保證 updater 會同步執行，所以這個回傳值不可靠（目前沒有程式使用它）。要判斷是否已達上限，請直接讀 state。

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
- 自訂的玻璃擬態／新擬態 class（`.glass`、`.glass-strong`、`.glass-dark`、`.neu-*`、`.input-glass`）定義在 `src/index.css`，元件會把它們和 Tailwind utilities 混著用。
- 圖示使用 `lucide-react`。

## 部署

- `deploy/coolify/Dockerfile`：先用 Node 22 build，再用 nginx 提供 `dist/` 靜態檔案，沒有執行期設定。對應的 Coolify 應用是 `motx`（見 `~/Developer/REGISTRY.md`）。
- 本機測試映像檔：`docker build -f deploy/coolify/Dockerfile -t motx . && docker run --rm -p 8080:80 motx`
- `package.json` 的 `overrides` 是相依套件的安全修補（commit e455f74）。升級相依套件時要保留這些設定，或重新檢查是否仍然需要。
