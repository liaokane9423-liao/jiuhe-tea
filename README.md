# 究喝茶莊 LINE 訂購頁

客人在 LINE 官方帳號點圖文選單 → 打開這個網頁（LIFF）→ 挑茶葉、填取貨資料 → 按「用 LINE 傳送訂單」，
訂單會以**客人自己的名義**傳到官方帳號聊天室（一則文字、一張訂單卡片），店家在「LINE 官方帳號」App 裡就看得到，再回覆確認金額和取貨時間。

線上預覽：https://liaokane9423-liao.github.io/jiuhe-tea/ （商品是 2026-12-09 店裡的茶單。用一般瀏覽器打開時，按送出會改成複製訂單內容，不會真的下單）

- 不用後端、不用資料庫，純 HTML/CSS/JS，放 GitHub Pages 就能跑。
- 訂單是客人傳給店家的訊息，**應該不會**佔到官方帳號的免費訊息額度（額度只算店家主動發出的推播；上線後可以在官方帳號後台的用量頁面確認一次）。
- 文字那則是訂單正本，卡片只是讓訂單好看：卡片送不出去也算下單成功。文字不能拿掉，因為官方文件寫 `liff.sendMessages()` 送卡片（Flex Message）時 LINE 不會發 webhook（文字會），店家後台怎麼顯示客人傳來的卡片，文件也沒寫（2026-12-09 查）。

## 檔案

| 檔案 | 用途 | 上線前要改嗎 |
|---|---|---|
| `js/config.js` | LIFF ID、官方帳號 ID、店家資訊、取貨／付款方式 | **要**（LIFF ID、官方帳號 ID） |
| `js/products.js` | 茶葉、茶包的品項、價格、茶湯顏色 | 茶單有變才改（2026-12-09 照店裡茶單填好） |
| `js/app.js` | 主程式 | 不用 |
| `css/style.css` | 樣式 | 不用 |
| `tests/` | 用假 LINE 環境測送出流程 | 不用（不會影響正式網頁） |
| `backend/` | 後台（Google 試算表＋Apps Script），部署步驟在 `backend/README.md` | 改了要重新部署 |

## 本機預覽

```bash
cd ~/Projects/jiuhe-tea && python3 -m http.server 8766 --bind 127.0.0.1
```

打開 http://127.0.0.1:8766/ 。在電腦瀏覽器打開不是 LINE 的 LIFF 瀏覽器，所以不會要求登入，按送出會改成「複製訂單內容」。
（`LIFF_ID` 空著時是「預覽模式」：按送出只會顯示訂單文字，不會送出。）

## 測試送出流程（不用真的接 LINE）

同樣開著上面的伺服器，打開：

- http://127.0.0.1:8766/tests/liff-mock.html：模擬從聊天室打開、送出成功（先文字、再卡片），訂單清空，出現「回到聊天室」
- http://127.0.0.1:8766/tests/liff-mock.html?cardfail=1：模擬只有卡片被 LINE 退件，文字照常送出，一樣算成功、訂單清空
- http://127.0.0.1:8766/tests/liff-mock.html?backend=ok：加上假後台（用真的 `backend/Code.gs` 算），茶單從後台讀、訂單有編號、金額照後台算。
  其他情況：`?backend=soldout`、`?backend=down`、`?backend=auth`、`?notoken=1`，說明在 `tests/backend-mock.js` 開頭
- 後台的計算：`node tests/backend.test.js`
- 重按送出不會重複記單：`node tests/request-id.test.js`
- http://127.0.0.1:8766/tests/liff-mock.html?fail=1：模擬 LINE 回傳錯誤，訂單要保留，給「複製／開啟聊天室」
- http://127.0.0.1:8766/tests/liff-mock.html?ctx=external：模擬在 LINE 裡打開、但不是從聊天室打開，改用複製
- http://127.0.0.1:8766/tests/liff-mock.html?browser=1：模擬一般瀏覽器或 LINE 內建瀏覽器，不初始化 LIFF、不登入，改用複製

2026-12-08 測過前三種情況，也測了連點三下只會送出一次。
2026-12-09 改成「LINE 外不登入」後四種都重測過（每種都連點三下，最多只送出一次），
也用真的 LINE SDK（2.32.1）確認電腦瀏覽器打開不會被帶去登入。
2026-12-09 加了訂單卡片後重測：成功、只有卡片被退件、整個失敗（文字送失敗就不送卡片，訂單保留）、LINE 外打開，都照預期。
卡片的 JSON 貼到 LINE 官方的 Flex Message Simulator（developers.line.biz/flex-simulator）檢查過，格式正確、畫得出來。
2026-12-10 加了後台後重測：有後台（正常、送出時剛好售完、後台連不上、拿不到 LINE 身分）、LINE 外打開、沒有後台，都照預期；後台計算 9 項測試通過。
2026-12-09 換成店裡茶單（21 款茶＋3 款茶包）後重測下單：代號有寫進訂單文字和卡片；也測了手機拿到快取的舊 index.html、配新 app.js 時頁面不會壞。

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
2026-12-09 LINE Developers Console 的 LIFF 分頁公告也寫：台灣要經 LINE 台灣核准才能建 MINI App，其他人繼續用 LIFF，現有和之後新建的 LIFF 都能繼續用。
這裡用 LINE Login channel，因為送出訂單用的 `liff.sendMessages()` 在 LIFF 裡的使用條件，官方文件有寫清楚。

1. 到 developers.line.biz，用 LINE 帳號登入。
2. 建一個 Provider（名稱填「究喝茶莊」）。
3. 在 Provider 底下建 **LINE Login** channel（LIFF 不能加在 Messaging API channel），App types 勾 Web app。
4. 在 channel 的「LIFF」分頁按 Add：
   - LIFF app name：例如「究喝茶莊訂購」（名稱不能有「LINE」字樣）
   - Size：**Full**
   - Endpoint URL：第 1 步拿到的 GitHub Pages 網址（要 https）
   - Scopes：勾 **profile** 和 **chat_message.write**（openid 用不到）。chat_message.write 有時要按 **View all** 才會出現；
     勾的時候會跳視窗說會關掉「縮小視窗」功能，按 Enable。沒勾就沒辦法送出訂單
   - Add friend option：**Off**（客人本來就是從官方帳號點進來的，不需要）
5. 複製 LIFF ID，填進 `js/config.js` 的 `LIFF_ID`。

channel 剛建好是 **Developing**，只有管理員和測試人員打得開。先不要改，等第 4 步測過再公開。

### 4. 測試、接回官方帳號、公開
1. 推上 GitHub。channel 還是 Developing 時，只有管理員和測試人員打得開 LIFF；其他人用一般方式打開網址不受影響（不會要求登入）。
2. 管理員用手機把 `https://liff.line.me/<LIFF ID>` 貼到自己跟家人的一對一聊天室，點開下一張測試訂單，訂單會傳到那個聊天室。
3. 沒問題再貼到跟官方帳號的聊天室測一次，確認店家 App 收得到文字訂單，也看看卡片在店家那邊顯示成什麼樣子。先跟顧聊天室的人說這是測試。
4. 把官方帳號的 Basic ID（@ 開頭）填進 `js/config.js` 的 `OA_BASIC_ID`：客人不是從聊天室打開時，可以一鍵開啟聊天室並帶入訂單。（2026-12-10 已填新開的線上訂購帳號）
5. 都沒問題後，把 LINE Login channel 從 **Developing 改成 Published**，一般客人才打得開。**改成 Published 就不能改回 Developing。**
6. 問過店家，再到官方帳號後台的「圖文選單」新增按鈕，連結設成 `https://liff.line.me/<LIFF ID>`。圖文選單所有好友都看得到，要在 Published 之後才加。

## 上線前檢查

- [x] `products.js` 換成店裡真的茶，`SAMPLE_DATA` 改成 `false`（2026-12-09）
- [ ] 茶單上的加價購（禮盒）還沒放上網站，要先問家裡怎麼搭配
- [ ] 取貨／付款方式跟家裡確認過（`config.js` 的 `pickupOptions`）
- [x] `LIFF_ID`、`OA_BASIC_ID` 都填了（2026-12-10 `OA_BASIC_ID` 換成 Kane 新開的線上訂購官方帳號，不是店裡原本那個）
- [ ] LINE Login channel 已經是 Published
- [ ] 用手機從聊天室實際送出一張，店家 App 收得到
- [ ] 茶葉是食品，網路販售要有食品業者登錄。店裡應該已經有了，上線前再確認一次
- [ ] 決定要不要拿掉 `index.html` 的 `noindex`（範例資料期間先擋搜尋引擎收錄）
