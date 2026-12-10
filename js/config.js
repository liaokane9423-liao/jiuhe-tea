/* 店家設定：上線前要改的東西都在這個檔案和 products.js，app.js 不用動。 */
window.SHOP_CONFIG = {
  // LINE Developers → LINE Login channel → LIFF 分頁拿到的 LIFF ID（長得像 2001234567-AbCdEfGh）。
  // 留空 = 預覽模式：網頁照常操作，但按送出只會顯示訊息內容，不會真的傳出去。
  // 填了之後：從 LINE 聊天室打開 https://liff.line.me/<LIFF ID> 才能直接送出；
  // 在 LINE 以外打開（一般瀏覽器、LINE 內建瀏覽器）不會要求登入，送出時改用複製／開啟聊天室。
  // 2026-12-09 建好：Provider「究喝茶莊」→ LINE Login channel「究喝茶莊」→ LIFF「究喝茶莊訂購」。
  LIFF_ID: '2013072331-6jA0VJF6',

  // 官方帳號的 Basic ID（@ 開頭，例如 @123abcde），在 LINE 官方帳號管理後台的帳號設定裡。
  // 用途：客人不是在 LINE 聊天室裡打開網頁、沒辦法直接送出時，改成「開啟聊天室並帶入訂單文字」。
  // 留空的話，那種情況就只提供「複製訂單內容」。
  // 2026-12-10 換成 Kane 新開的「線上訂購」官方帳號（Kane 給的 ID），訂購頁不放在店裡原本的帳號。
  // 店裡原本的帳號是 @080qkuqv（茶單上 QR code 連的那個），2026-12-09 曾經填過。
  OA_BASIC_ID: '@304nqwem',

  // 後台（Google 試算表＋Apps Script）部署後拿到的「網頁應用程式」網址，長得像 https://script.google.com/macros/s/…/exec
  // 填了：茶單、加價購、取貨方式、公告從試算表讀；在 LINE 裡送出的訂單會記到試算表、有訂單編號。
  // 留空或讀不到：用下面和 products.js 的內建資料，跟沒有後台時一樣。部署步驟見 backend/README.md。
  // 2026-12-10 部署（試算表「究喝茶莊 訂購後台」上的 Apps Script，Kane 的 Google 帳號）。改程式後要「管理部署作業 → 新版本」，網址才不變。
  BACKEND_URL: 'https://script.google.com/macros/s/AKfycbw-uVDlDIAFrhHw6v-zbtaTL3xWmXqaBjLjn0J7AIGrN8amzmkBFFw8S1zPhPyuhQsF/exec',

  shopName: '究喝茶莊',
  tagline: '小港漢民路 · 台灣茶葉專賣',
  address: '高雄市小港區漢民路 120-1 號',
  phone: '07-803-2018',

  // 取貨方式。payments 是這種取貨方式可以選的付款方式（對應下面 paymentOptions 的 key）。
  // needsAddress: true 會多出「寄送地址」欄位。note 會顯示在選項下面。
  pickupOptions: [
    { id: 'store', label: '到店自取', payments: ['cash', 'transfer'] },
    {
      id: 'delivery',
      label: '宅配到府',
      needsAddress: true,
      payments: ['transfer', 'cod'],
      note: '運費由店家在 LINE 回覆確認。',
    },
  ],

  paymentOptions: {
    cash: '到店付款',
    transfer: '銀行轉帳',
    cod: '貨到付款',
  },

  // 合理性上限：避免手滑按出 999 份，也讓 LINE 訊息不會超過 5000 字上限。
  limits: { maxQty: 20, noteMax: 200, addressMax: 100 },
};
