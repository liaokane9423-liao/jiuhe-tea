/* 測試用：假裝已經設定好 LIFF ID 和官方帳號 ID，讓 app.js 走真正的 LINE 流程（搭配 liff-mock.js）。 */
window.SHOP_CONFIG.LIFF_ID = 'mock-liff-id';
window.SHOP_CONFIG.OA_BASIC_ID = '@mocktest';
// 網址有 ?backend=… 才接假後台（backend-mock.js），沒加就跟沒有後台時一樣
if (new URLSearchParams(location.search).get('backend')) window.SHOP_CONFIG.BACKEND_URL = 'https://backend.mock/exec';
