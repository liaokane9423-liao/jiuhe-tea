/* 測試用的假後台（不連 Google）。只在 tests/liff-mock.html 裡用，正式網頁不會載入。
 * 直接載入真正的 backend/Code.gs，用裡面的 buildCatalog／priceOrder／nextOrderNo 算，測到的就是後台真正的算法。
 * 網址參數 ?backend=（沒加就是沒有後台，跟以前一樣）：
 *   ok        正常：讀得到試算表的茶單，訂單記得起來、有編號
 *   soldout   打開時茶單正常，送出那一刻第一款茶剛好售完（模擬家人剛在試算表打勾）→ 不送出、從訂單拿掉
 *   down      後台整個連不上 → 茶單改用網站內建的；訂單照樣傳到聊天室，註明沒有編號
 *   auth      後台驗證不了 LINE 身分 → 同上，訂單照樣傳
 *   cvs       正常＋有「7-11 取貨」和電子發票（假裝綠界物流、發票都設定好了）；按「選擇取貨門市」後，下一次問門市就拿到測試門市
 * 檢查用：window.__backendCalls 是每次呼叫，window.__orders 是記進「試算表」的訂單。
 */
(function () {
  const mode = new URLSearchParams(location.search).get('backend');
  if (!mode) return;
  const BASE = window.SHOP_CONFIG.BACKEND_URL; // mock-config.js 設的假網址
  const calls = (window.__backendCalls = []);
  const orders = (window.__orders = []);
  const realFetch = window.fetch.bind(window);
  let gs = null;
  const loadGs = () => gs || (gs = realFetch(`../backend/Code.gs?t=${Date.now()}`)
    .then((r) => r.text())
    .then((src) => new Function(`${src}\nreturn { buildCatalog, priceOrder, nextOrderNo };`)()));

  // 照試算表的樣子做資料（跟 2026-12-10 填進試算表的一樣：茶單來自 products.js）
  const COLOR_NAME = { '#D9DB8C': '金黃透綠', '#DDBF55': '金黃', '#C9952F': '琥黃', '#A9651F': '琥珀', '#A33A22': '胭脂透亮' };
  const soldOut = new Set();
  let tables = () => ({
    products: window.PRODUCTS.map((p) => ({
      上架: true, 售完: soldOut.has(p.id), 區塊: p.group === 'bag' ? '茶包' : '茶葉', 代號: p.code || '', 品名: p.name,
      規格: p.variants[0].label, 價格: p.variants[0].price, '推薦★': !!p.star, 產地: p.origin || '', 發酵: p.ferment || '',
      烘焙: p.roast || '', 茶湯: COLOR_NAME[p.liquor] || '', 風味: p.desc || '', 系統代號: p.id,
    })),
    addons: [
      { 上架: true, 名稱: '極品精選茶葉禮盒（黑）', 加價: 50, 說明: '裝一包 4 兩茶', 系統代號: 'gift-black' },
      { 上架: true, 名稱: '高級茶葉禮盒（紅）', 加價: 200, 說明: '半斤，裝兩包 4 兩茶', 系統代號: 'gift-red' },
    ],
    pickups: [
      { 上架: true, 名稱: '到店自取', 需要地址: false, 付款方式: '到店付款、銀行轉帳', 運費: 0, 滿多少免運: '', 說明: '', 系統代號: 'store' },
      { 上架: true, 名稱: '宅配到府', 需要地址: true, 付款方式: '銀行轉帳、貨到付款', 運費: 100, 滿多少免運: 3000, 說明: '（測試）滿 3000 免運', 系統代號: 'delivery' },
    ],
    settings: [{ 項目: '公告', 內容: '（測試公告）春茶上市' }],
  });
  if (mode === 'cvs') {
    const t0 = tables;
    tables = () => Object.assign(t0(), {
      pickups: t0().pickups.concat([{ 上架: true, 名稱: '7-11 取貨', 需要地址: false, 付款方式: '超商取貨付款、線上刷卡', 運費: 60, 滿多少免運: '', 超商: '7-11', 系統代號: 'cvs711' }]),
    });
  }
  const catalogOf = (g) => Object.assign(g.buildCatalog(tables()), mode === 'cvs' ? { invoice: true } : {});
  const reply = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } });

  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const method = (init && init.method) || 'GET';
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    await new Promise((r) => setTimeout(r, 200)); // 模擬 Apps Script 的延遲
    if (mode === 'down') throw new TypeError('Failed to fetch');
    const g = await loadGs();
    if (method === 'GET' && url.indexOf('action=cvsStore') >= 0) {
      return reply({ ok: true, store: { sub: 'UNIMARTC2C', id: '131386', name: '建盛', address: '台北市南港區三重路 23 號' } });
    }
    if (method === 'GET') return reply(catalogOf(g));
    if (mode === 'auth' || !body.idToken) return reply({ ok: false, code: 'AUTH', message: '沒辦法確認 LINE 身分' });
    if (mode === 'soldout' && body.items[0]) soldOut.add(body.items[0].id);
    const dup = orders.find((o) => o.requestId === body.requestId);
    if (dup) return reply(Object.assign({}, dup.priced, { orderNo: dup.orderNo, duplicate: true }));
    const priced = g.priceOrder(catalogOf(g), body);
    if (!priced.ok) return reply(priced);
    const orderNo = g.nextOrderNo('261210', orders.map((o) => o.orderNo));
    orders.push({ orderNo, requestId: body.requestId, priced });
    return reply(Object.assign({}, priced, { orderNo }));
  };
})();
