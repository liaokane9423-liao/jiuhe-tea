/* 測試用的假 LIFF（不連 LINE）。只在 tests/liff-mock.html 裡用，正式網頁不會載入。
 * 網址參數：
 *   （不加）        在 LIFF 瀏覽器、從一對一聊天室打開（utou）→ 可以直接送出
 *   ?fail=1         sendMessages 失敗（測：訂單要保留、給複製退路）
 *   ?cardfail=1     只有卡片（Flex）被退件，文字照常送出（測：文字送到就算成功、清空訂單，卡片失敗只記 log）
 *   ?ctx=external   在 LIFF 瀏覽器裡，但不是從聊天室打開（測：改用複製／開啟聊天室）
 *   ?browser=1      不在 LIFF 瀏覽器：一般瀏覽器或 LINE 內建瀏覽器（測：不初始化、不登入，改用複製）
 *   ?notoken=1      拿不到 ID token（LIFF 沒開 openid 權限時就是這樣）→ 後台記不到，訂單照樣傳
 *   ?backend=…      加上假後台，見 backend-mock.js
 * 檢查用：window.__calls 記呼叫順序（例如 ['init', 'getProfile', 'sendMessages', 'sendMessages']），
 *         window.__initOpts 是 init 收到的參數，window.__sent 是每次 sendMessages 成功送出的訊息陣列。
 * 跟真的 SDK 一樣，只有 isInClient() 可以在 init 之前呼叫（2026-12-09 對過官方文件），
 * 其他方法在 init 之前被呼叫會直接丟錯，讓測試抓得到。
 */
(function () {
  const q = new URLSearchParams(location.search);
  const inClient = q.get('browser') !== '1';
  const ctxType = q.get('ctx') || 'utou';
  const calls = (window.__calls = []);
  window.__sent = [];
  let ready = false;
  const needInit = (name) => {
    if (!ready) throw new Error(`mock: ${name}() 在 init 之前被呼叫`);
  };
  const fail = (code, msg) => {
    const e = new Error(msg);
    e.code = code;
    throw e;
  };
  window.liff = {
    isInClient: () => inClient,
    openWindow: (opts) => {
      needInit('openWindow');
      calls.push('openWindow');
      (window.__opened = window.__opened || []).push(opts);
    },
    init: async (opts) => {
      calls.push('init');
      window.__initOpts = opts;
      ready = true;
    },
    getContext: () => {
      needInit('getContext');
      return inClient ? { type: ctxType } : null;
    },
    isLoggedIn: () => {
      needInit('isLoggedIn');
      return inClient; // LIFF 瀏覽器裡 init 會自動登入
    },
    login: () => {
      calls.push('login'); // 正式程式不該呼叫；出現在 __calls 裡就是錯
    },
    getProfile: async () => {
      needInit('getProfile');
      calls.push('getProfile');
      return { displayName: '測試客人' };
    },
    sendMessages: async (msgs) => {
      needInit('sendMessages');
      calls.push('sendMessages');
      await new Promise((r) => setTimeout(r, 300)); // 模擬網路延遲，順便測「傳送中」防連點
      if (q.get('fail')) fail('403', 'mock failure');
      if (q.get('cardfail') && msgs.some((m) => m.type === 'flex')) fail('400', 'mock: flex rejected');
      window.__sent.push(msgs);
    },
    getIDToken: () => {
      needInit('getIDToken');
      return q.get('notoken') ? null : 'mock-id-token';
    },
    closeWindow: () => {
      window.__closed = true;
    },
  };
})();
