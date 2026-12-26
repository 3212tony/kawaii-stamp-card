# 🔐 Firebase 安全設定 5 分鐘手動檢查清單

> 適用 Firebase 專案：`project-27132180100845041`  
> 共用應用程式：`kawaii-stamp-card`（`appId = 'default-app-id'`）與 `couple-shift-calendar`（`appId = 'couple-shift-calendar'`）  
> **重要**：兩個 repo 內的 `firestore.rules` 內容必須保持一致，避免從單一 repo 部署時覆蓋並阻斷另一個 App。

---

## 0. Git 歷史機密稽核結果（唯讀掃描）

已對兩個 repo 執行 `git log -p --all` 模式稽核（**未輸出任何金鑰值**）：

| Repo | Commit 數 | 私鑰 / Service Account / OAuth Secret / PAT / Gemini Key | `firebase-config.js` Web `apiKey` | `pin` 欄位紀錄 |
| --- | :---: | :---: | :---: | :---: |
| `kawaii-stamp-card` | 6 | **0（無私密憑證）** | `hasWebApiKey=true`（2 次：`260d2a9` `sha8=350F622D`、`a17cf8b` `sha8=B3942E0D`） | 6（`c4cd826:index.html`） |
| `couple-shift-calendar` | 1 | **0（無私密憑證）** | `hasWebApiKey=true`（1 次，`sha8=B3942E0D`） | 0 |

> [!NOTE]
> Firebase Web `apiKey` 屬於**公開的前端專案識別碼**，設計上會隨網頁下發，並不是私密金鑰；但仍必須搭配下方 **HTTP Referrer 白名單 + API 限制 + Firestore Security Rules** 鎖定存取範圍。

> [!WARNING]
> **歷史與現行 `pin` 風險提示**：`kawaii-stamp-card` 的 `c4cd826:index.html` 曾將 `pin`（4 位數管理碼，預設 `'0000'`）明文儲存在 Firestore `stamp_cards/{cardId}` 文件 payload 內（並包含於 `#init=` 分享連結 `p: card.pin`）。新版已導入 `pinHash` 並在雲端寫入時移除明文 `pin`（Rules 亦同時相容舊版 `pin` 格式與新版 `pinHash`），但仍建議將 `secretSalt` 與驗證機制視為前端 UX 層防護；若未來需更強權限控管，建議移至可信任後端驗證。

---

## 1. 設定 HTTP Referrer 白名單（約 1 分鐘）

1. 前往 [Google Cloud Console](https://console.cloud.google.com/)，確認已選取專案 **`project-27132180100845041`**。
2. 開啟 **`APIs & Services（API 與服務）` > `Credentials（憑證）`**。
3. 在 **`API Keys（API 金鑰）`** 清單中，點擊兩個 App 使用的 Web API Key（對應 `firebase-config.js` 的現行金鑰）。
4. 在 **`Application restrictions（應用程式限制）`** 選擇 **`Websites（網站）`**。
5. 點擊 **`Add（新增）`**，依序加入以下來源白名單：
   - `https://3212tony.github.io/*`
   - `http://localhost:*`
   - `http://127.0.0.1:*`
6. 如另有自訂網域，請一併加入 `https://<你的網域>/*`。

---

## 2. 限制 API 使用範圍（約 1 分鐘）

仍在同一把 Web API Key 的設定頁面中：

1. 在 **`API restrictions（API 限制）`** 選擇 **`Restrict key（限制金鑰）`**。
2. **僅勾選**以下 3 個必要 API：
   - **`Identity Toolkit API`**（Firebase Authentication 匿名登入 / 驗證）
   - **`Token Service API`**（權杖簽發與更新）
   - **`Cloud Firestore API`**（Firestore 讀寫與即時監聽）
3. 點擊 **`Save（儲存）`**（設定生效通常需 1～5 分鐘）。

---

## 3. 部署 Firestore Security Rules（約 1 分鐘，**需手動執行**）

> [!IMPORTANT]
> 為確保安全，自動化流程**不會**自動執行 `firebase deploy`。請確認內容後由你本人手動執行。

本 repo 已提供嚴格版 [firestore.rules](file:///C:/Users/tony/.gemini/antigravity/scratch/kawaii-stamp-card/firestore.rules)：
- 強制要求 `request.auth != null`。
- 明確禁止集合列舉（`stamp_cards` 與 `couple_rooms` 皆設為 `allow list: if false;`）。
- 僅允許以符合格式的精確 doc ID 執行 `get` / `create` / `update`（`cardId`: `^[A-Z0-9]{4,16}$`；`pairCode`: `^[A-Z0-9]{6,12}$`），並禁止 `delete`。
- `/artifacts/{appId}/users/{uid}/device_binding/{docId}` 嚴格限定 `request.auth.uid == uid`，且 `allow list: if false;`。
- 加入欄位數量與字串/陣列長度檢查：
  - `stamp_cards` top-level `<= 60`（註：現行 `normalizeCard()` 已含 **46** 個欄位，若硬限 `<= 40` 會導致無法寫入，因此保留至 60 並逐欄限制長度與型別；`pin` 僅允許 `^[0-9]{4}$`）。
  - `couple_rooms` top-level `<= 40`。
  - `device_binding` top-level `<= 16`。
- 末尾為預設全拒（`allow read, write: if false;`）。

手動部署指令：

```powershell
# 1. 若尚未安裝或登入 Firebase CLI：
#    npm install -g firebase-tools
#    firebase login

# 2. 若目錄內尚無 firebase.json，可先建立最小設定：
#    { "firestore": { "rules": "firestore.rules" } }

# 3. 確認目標專案並僅部署 Firestore Rules（不會動到 Hosting 或其他服務）：
firebase use project-27132180100845041
firebase deploy --only firestore:rules
```

> [!TIP]
> 部署前亦可直接將 [firestore.rules](file:///C:/Users/tony/.gemini/antigravity/scratch/kawaii-stamp-card/firestore.rules) 內容貼進 **Firebase Console > `Firestore Database` > `Rules（規則）`**，使用 **`Rules Playground（規則模擬器）`** 測試後再點擊 **`Publish（發布）`**。

---

## 4. 金鑰輪替（Key Rotation）決策與步驟（約 1 分鐘）

- **選配（Optional）**：若確認無異常流量、已套用第 1～3 項（HTTP Referrer 白名單 + API 限制 + 嚴格 `firestore.rules`），且 git 歷史無私密憑證外洩（本次稽核確認為 **0**），可暫不輪替。
- **必做（Mandatory）**：若在 GCP Console 的 **`APIs & Services` > `Dashboard（資訊主頁）`** 或配額/帳單報表中觀察到異常請求或疑似濫用：
  1. 在 **`Credentials（憑證）`** 建立新 Web API Key，並立即套用第 1、2 項的 Referrer 與 API 限制。
  2. 同步更新兩個 repo 的 `firebase-config.js`，並提高 Service Worker `CACHE_NAME` 版本號，避免 iOS PWA 繼續使用舊快取設定。
  3. 確認新部署正常連線同步後，回到 GCP Console 停用／刪除舊 API Key。

---

## 5. 進階建議：啟用 Firebase App Check（約 1 分鐘規劃）

為進一步阻擋非官方客戶端或自動化腳本直接呼叫 Firestore：

1. 開啟 **Firebase Console > `Build（建置）` > `App Check`**。
2. 為 Web App 註冊 **`reCAPTCHA v3`**（或 reCAPTCHA Enterprise）金鑰，限制允許網域 `3212tony.github.io`。
3. 先於兩個 App 的 `firebase-app-check` 初始化完成後，以 **`Monitoring（監控）`** 模式觀察 24～48 小時，確認 iOS PWA 與桌機瀏覽器皆驗證通過。
4. 確認無誤後再對 **`Cloud Firestore`** 切換為 **`Enforce（強制執行）`**。
