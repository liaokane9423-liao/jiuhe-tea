/* 測試用的假 LIFF（不連 LINE）。只在 tests/liff-mock.html 裡用，正式網頁不會載入。
 * 網址參數：
 *   ?fail=1         sendMessages 失敗（測：訂單要保留、給複製退路）
 *   ?ctx=external   模擬「不是在 LINE 聊天室裡打開」（測：改用複製／開啟聊天室）
 * 送出的訊息會記在 window.__sent，方便在 console 檢查。
 */
(function () {
  const q = new URLSearchParams(location.search);
  const external = q.get('ctx') === 'external';
  window.__sent = [];
  window.liff = {
    init: async () => {},
    isInClient: () => !external,
    getContext: () => (external ? null : { type: 'utou' }),
    isLoggedIn: () => true,
    getProfile: async () => ({ displayName: '測試客人' }),
    sendMessages: async (msgs) => {
      await new Promise((r) => setTimeout(r, 300)); // 模擬網路延遲，順便測「傳送中」防連點
      if (q.get('fail')) {
        const e = new Error('mock failure');
        e.code = '403';
        throw e;
      }
      window.__sent.push(msgs);
    },
    closeWindow: () => { window.__closed = true; },
  };
})();
