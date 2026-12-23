# 專屬可愛娃娃集點卡 ✨

一款可愛、可安裝到手機主畫面（PWA）的獨立網頁集點卡小遊戲。打開網址就能直接玩，不會再跳回 Gemini！

## 主要特色
- 5 隻完整全身 Q 版娃娃（麻糬橘貓、奶茶小熊、草莓兔兔、布丁柴柴、呆萌水豚）
- 豪華小衣櫃換裝、拍立得匯出、常用穿搭儲存
- 每日報到、驚喜刮刮樂、幸運小轉盤、好運籤、餵食互動與成就徽章
- 悄悄話時光膠囊信箱、情侶小許願池、專屬兌換券核銷
- 完整支援 **PWA**（`manifest.json`、PNG 圖示、`sw.js` 離線快取），可安裝到 iPhone / Android 主畫面

## 已修復與改善項目
- 修復「票券夾」彈窗核銷時繞過 PIN 碼驗證的權限漏洞，與「兌換券」分頁保持一致
- 修復刮刮樂重複開啟時 `window` `pointerup` 事件監聽器洩漏問題，並加上 `setPointerCapture` 提升拖曳順暢度
- 修復小轉盤點擊背景關閉時背景動畫 `requestAnimationFrame` 未停止的問題
- 新增 `Escape` 鍵關閉彈窗與統一的 `modalCleanup` 生命週期機制
- 修正載入畫面固定顯示「早安！」以及文案中寫死衣櫃數量的問題
- 補齊 PNG App 圖示、`manifest.json`、`sw.js` 離線快取，並獨立出選填的 `firebase-config.js`

## 如何傳給別人／部署成網頁

### GitHub Pages（推薦・免費）
1. 在 GitHub repo 進入 **Settings（設定） → Pages（網頁）**
2. Source 選擇 **Deploy from a branch**，分支選 `main`、資料夾選 `/ (root)` 後按 Save
3. 稍等 1～2 分鐘，即可取得永久公開網址：`https://<帳號>.github.io/<repo>/`

### 其他免費靜態網站工具
- **Netlify Drop**：將整個資料夾拖曳到 https://app.netlify.com/drop 即可立刻產生網址
- **Cloudflare Pages** / **Vercel**：直接連結此 GitHub repo 即可自動部署

### 選填：開啟兩支手機即時雲端同步
預設為**單機＋防偽序號／跨手機綁定碼**模式。若需要雙人手機即時同步，只要編輯 `firebase-config.js` 填入自己免費申請的 Firebase 專案設定即可。
