# 究喝茶莊 LINE 訂購頁

客人在 LINE 官方帳號點圖文選單 → 打開這個網頁（LIFF）→ 挑茶葉、填取貨資料 → 按「用 LINE 傳送訂單」，
訂單會以**客人自己的名義**傳到官方帳號聊天室，店家在「LINE 官方帳號」App 裡就看得到，再回覆確認金額和取貨時間。

線上預覽：https://liaokane9423-liao.github.io/jiuhe-tea/ （範例商品資料；還沒接 LINE，按送出只會顯示店家會收到的訊息，不會真的下單）

- 不用後端、不用資料庫，純 HTML/CSS/JS，放 GitHub Pages 就能跑。
- 訂單是客人傳給店家的訊息，**應該不會**佔到官方帳號的免費訊息額度（額度只算店家主動發出的推播；上線後可以在官方帳號後台的用量頁面確認一次）。

## 檔案

| 檔案 | 用途 | 上線前要改嗎 |
|---|---|---|
| `js/config.js` | LIFF ID、官方帳號 ID、店家資訊、取貨／付款方式 | **要**（LIFF ID、官方帳號 ID） |
| `js/products.js` | 茶葉品項、價格、茶湯顏色 | **要**（目前是範例資料） |
| `js/app.js` | 主程式 | 不用 |
| `css/style.css` | 樣式 | 不用 |
| `tests/` | 用假 LINE 環境測送出流程 | 不用（不會影響正式網頁） |

## 本機預覽

```bash
cd ~/Projects/jiuhe-tea && python3 -m http.server 8765 --bind 127.0.0.1
```

打開 http://127.0.0.1:8765/ 。`LIFF_ID` 還空著時是「預覽模式」：可以照常點，按送出只會顯示店家會收到的訊息，不會真的傳出去。

## 測試送出流程（不用真的接 LINE）

同樣開著上面的伺服器，打開：

- http://127.0.0.1:8765/tests/liff-mock.html：模擬送出成功，訂單清空，出現「回到聊天室」
- http://127.0.0.1:8765/tests/liff-mock.html?fail=1：模擬 LINE 回傳錯誤，訂單要保留，給「複製／開啟聊天室」
- http://127.0.0.1:8765/tests/liff-mock.html?ctx=external：模擬不是在聊天室裡打開，改用複製

2026-12-08 已經測過上面三種情況，也測了連點三下只會送出一次。

## 上線步驟

### 1. 放上 GitHub Pages
建一個 repo，推上去，然後到 Settings → Pages 開啟，會拿到 `https://<帳號>.github.io/<repo>/` 這個網址。
（免費帳號的 Pages 要 public repo。這裡面只有店家公開資訊，沒有密碼或金鑰，可以公開。）

### 2. LINE 官方帳號
店裡還沒有的話，到 LINE 官方帳號管理後台（manager.line.biz）或「LINE 官方帳號」App 開一個，免費方案就夠用。
建議用店家自己的 LINE 帳號開，再把幫忙維護的人加成管理員，帳號才會一直是店的。
到「設定 → 回應設定」把**聊天**打開，不然看不到客人傳來的訂單。

### 3. LINE Developers 建 LIFF
LINE 現在建議新的 LIFF 做成 LINE MINI App，但 LINE Login channel 還是可以新增 LIFF（2026-12-08 查過官方文件）。
這裡用 LINE Login channel，因為送出訂單用的 `liff.sendMessages()` 在 LIFF 裡的使用條件，官方文件有寫清楚。

1. 到 developers.line.biz，用 LINE 帳號登入。
2. 建一個 Provider（名稱填「究喝茶莊」）。
3. 在 Provider 底下建 **LINE Login** channel（LIFF 不能加在 Messaging API channel），App types 勾 Web app。
4. 在 channel 的「LIFF」分頁按 Add：
   - LIFF app name：例如「究喝茶莊訂購」（名稱不能有「LINE」字樣）
   - Size：**Full**
   - Endpoint URL：第 1 步拿到的 GitHub Pages 網址（要 https）
   - Scopes：勾 **profile** 和 **chat_message.write**。chat_message.write 有時要按 **View all** 才會出現；沒勾就沒辦法送出訂單
   - Add friend option：**Off**（客人本來就是從官方帳號點進來的，不需要）
5. 複製 LIFF ID，填進 `js/config.js` 的 `LIFF_ID`。

channel 剛建好是 **Developing**，只有管理員和測試人員打得開。先不要改，等第 4 步測過再公開。

### 4. 接回官方帳號、測試、公開
1. 把官方帳號的 Basic ID（@ 開頭）填進 `js/config.js` 的 `OA_BASIC_ID`。
2. 在官方帳號後台的「圖文選單」新增一個按鈕，連結設成 `https://liff.line.me/<LIFF ID>`。
3. 推上 GitHub，用 channel 管理員的手機從官方帳號聊天室點圖文選單，實際下一張測試訂單。
4. 店家 App 收得到之後，再把 LINE Login channel 從 **Developing 改成 Published**，一般客人才打得開。**改成 Published 就不能改回 Developing。**

## 上線前檢查

- [ ] `products.js` 換成店裡真的茶，`SAMPLE_DATA` 改成 `false`
- [ ] 取貨／付款方式跟家裡確認過（`config.js` 的 `pickupOptions`）
- [ ] `LIFF_ID`、`OA_BASIC_ID` 都填了
- [ ] LINE Login channel 已經是 Published
- [ ] 用手機從聊天室實際送出一張，店家 App 收得到
- [ ] 茶葉是食品，網路販售要有食品業者登錄。店裡應該已經有了，上線前再確認一次
- [ ] 決定要不要拿掉 `index.html` 的 `noindex`（範例資料期間先擋搜尋引擎收錄）
