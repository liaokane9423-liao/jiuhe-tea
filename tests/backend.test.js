/* 後台（backend/Code.gs）的純計算測試，不用連 Google。
 * 跑法：node tests/backend.test.js
 * Code.gs 是 Apps Script，這裡用 node 的 vm 把它載進來，只測不碰 Google 服務的函式。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(root, 'backend/Code.gs'), 'utf8'), ctx);
const run = (expr) => vm.runInContext(expr, ctx);
const buildCatalog = run('buildCatalog');
const priceOrder = run('priceOrder');
const nextOrderNo = run('nextOrderNo');
const safeCell = run('safeCell_');
const orderRow = run('orderRow_');
const autoId = run('autoId_');

// 照試算表的樣子做測試資料：用網站內建的 products.js（跟 2026-12-10 填進試算表的內容一樣）
const win = {};
new Function('window', fs.readFileSync(path.join(root, 'js/products.js'), 'utf8'))(win);
const COLOR_NAME = { '#D9DB8C': '金黃透綠', '#DDBF55': '金黃', '#C9952F': '琥黃', '#A9651F': '琥珀', '#A33A22': '胭脂透亮' };
const productRows = win.PRODUCTS.map((p) => ({
  上架: true, 售完: false, 區塊: p.group === 'bag' ? '茶包' : '茶葉', 代號: p.code || '', 品名: p.name,
  規格: p.variants[0].label, 價格: p.variants[0].price, '推薦★': !!p.star, 產地: p.origin || '', 發酵: p.ferment || '',
  烘焙: p.roast || '', 茶湯: COLOR_NAME[p.liquor], 風味: p.desc || '', 系統代號: p.id,
}));
const tables = () => ({
  products: productRows.map((r) => Object.assign({}, r)),
  addons: [
    { 上架: true, 名稱: '極品精選茶葉禮盒（黑）', 加價: 50, 說明: '裝一包 4 兩茶', 系統代號: 'gift-black' },
    { 上架: true, 名稱: '高級茶葉禮盒（紅）', 加價: 200, 說明: '半斤', 系統代號: 'gift-red' },
    { 上架: false, 名稱: '下架的禮盒', 加價: 10, 系統代號: 'gift-off' },
  ],
  pickups: [
    { 上架: true, 名稱: '到店自取', 需要地址: false, 付款方式: '到店付款、銀行轉帳', 運費: 0, 滿多少免運: '', 說明: '', 系統代號: 'store' },
    { 上架: true, 名稱: '宅配到府', 需要地址: true, 付款方式: '銀行轉帳、貨到付款', 運費: '', 滿多少免運: '', 說明: '運費另計', 系統代號: 'delivery' },
  ],
  settings: [{ 項目: '公告', 內容: '春茶上市' }],
});

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

test('試算表的茶單轉成訂購頁的格式', () => {
  const c = buildCatalog(tables());
  assert.strictEqual(c.products.length, 24);
  assert.strictEqual(c.warnings.length, 0, c.warnings.join('\n')); // vm 裡的陣列跟這邊不是同一個 Array，不能直接 deepStrictEqual
  const a = c.products.find((p) => p.id === 'a-fushou-lishan');
  assert.strictEqual(a.code, 'A');
  assert.strictEqual(a.liquor, '#DDBF55');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a.variants)), [{ label: '4兩', price: 750 }]);
  assert.strictEqual(c.products.find((p) => p.id === 'bag-jasmine').group, 'bag');
  assert.strictEqual(c.products.filter((p) => p.star).length, 6);
  assert.strictEqual(c.addons.length, 2, '下架的加價購不出現');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.pickups[0].payments)), ['到店付款', '銀行轉帳']);
  assert.strictEqual(c.pickups[0].fee, 0);
  assert.strictEqual(c.pickups[1].fee, null, '運費空白 = 另計');
  assert.strictEqual(c.announcement, '春茶上市');
});

test('有問題的列跳過、寫進 warnings，不讓整份茶單壞掉', () => {
  const t = tables();
  t.products[0]['價格'] = '';
  t.products[1]['上架'] = false;
  t.products.push(Object.assign({}, productRows[2])); // 重複的系統代號
  t.pickups[1]['運費'] = '一百';
  const c = buildCatalog(t);
  assert.strictEqual(c.products.length, 22);
  assert.strictEqual(c.pickups.length, 1);
  assert.strictEqual(c.warnings.length, 3);
});

test('家人新增的列沒填系統代號：自動給一個固定的代號', () => {
  const t = tables();
  t.products.push({ 上架: true, 品名: '新茶', 規格: '4兩', 價格: '$1,200', 系統代號: '' });
  const c1 = buildCatalog(t);
  const c2 = buildCatalog(t);
  const p = c1.products.find((x) => x.name === '新茶');
  assert.ok(/^p-/.test(p.id));
  assert.strictEqual(p.id, c2.products.find((x) => x.name === '新茶').id);
  assert.strictEqual(p.variants[0].price, 1200, '價格寫成 $1,200 也看得懂');
  assert.strictEqual(p.liquor, '#DDBF55', '沒選茶湯就用金黃');
  assert.notStrictEqual(autoId('p', ['', '新茶', '4兩']), autoId('p', ['', '新茶', '半斤']));
});

const catalog = buildCatalog(tables());
const baseOrder = () => ({
  items: [{ id: 'a-fushou-lishan', v: 0, qty: 2, price: 1 }, { id: 'bag-jasmine', v: 0, qty: 1 }],
  addons: [{ id: 'gift-black', qty: 1 }],
  pickup: 'delivery', payment: '銀行轉帳', name: '王小明', phone: '0912-345-678', address: '高雄市小港區漢民路 1 號', note: '謝謝',
});

test('用試算表的價格重算，客人傳來的價格不看', () => {
  const r = priceOrder(catalog, baseOrder());
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.subtotal, 750 * 2 + 400);
  assert.strictEqual(r.addonTotal, 50);
  assert.strictEqual(r.shipping, null);
  assert.strictEqual(r.total, 1950);
  assert.strictEqual(r.lines[0].name, 'A 福壽梨山茶');
  assert.strictEqual(r.phone, '0912345678');
});

test('運費：有填運費就算、滿額免運', () => {
  const c = buildCatalog(Object.assign(tables(), {
    pickups: [{ 上架: true, 名稱: '宅配到府', 需要地址: true, 付款方式: '貨到付款', 運費: 120, 滿多少免運: 2000, 系統代號: 'delivery' }],
  }));
  const o = Object.assign(baseOrder(), { payment: '貨到付款' });
  assert.strictEqual(priceOrder(c, o).shipping, 120);
  assert.strictEqual(priceOrder(c, o).total, 1950 + 120);
  o.items[0].qty = 3; // 2250 + 400 + 50 ≥ 2000
  assert.strictEqual(priceOrder(c, o).shipping, 0);
});

test('庫存填 0 就售完，空白照舊、填數字照賣', () => {
  const t = tables();
  const row = t.products.find((r) => r['系統代號'] === 'a-fushou-lishan');
  assert.strictEqual(buildCatalog(t).products.find((p) => p.id === 'a-fushou-lishan').soldOut, false, '沒有庫存欄 = 照舊');
  row['庫存'] = '';
  assert.strictEqual(buildCatalog(t).products.find((p) => p.id === 'a-fushou-lishan').soldOut, false, '空白 = 不限量');
  row['庫存'] = 5;
  assert.strictEqual(buildCatalog(t).products.find((p) => p.id === 'a-fushou-lishan').soldOut, false);
  row['庫存'] = 0;
  const c = buildCatalog(t);
  assert.strictEqual(c.products.find((p) => p.id === 'a-fushou-lishan').soldOut, true, '0 = 售完');
  assert.strictEqual(priceOrder(c, baseOrder()).code, 'SOLD_OUT', '庫存 0 不能下單');
  row['庫存'] = '0';
  assert.strictEqual(buildCatalog(t).products.find((p) => p.id === 'a-fushou-lishan').soldOut, true, '文字的 0 也算');
});

test('售完、下架、亂填的訂單會被擋下來', () => {
  const t = tables();
  t.products.find((r) => r['系統代號'] === 'a-fushou-lishan')['售完'] = true;
  assert.strictEqual(priceOrder(buildCatalog(t), baseOrder()).code, 'SOLD_OUT');
  const bad = (patch) => priceOrder(catalog, Object.assign(baseOrder(), patch));
  assert.strictEqual(bad({ items: [{ id: 'nope', qty: 1 }] }).code, 'NOT_FOUND');
  assert.strictEqual(bad({ items: [] }).code, 'INVALID');
  assert.strictEqual(bad({ items: [{ id: 'a-fushou-lishan', qty: 21 }] }).code, 'INVALID');
  assert.strictEqual(bad({ items: [{ id: 'a-fushou-lishan', qty: 1.5 }] }).code, 'INVALID');
  assert.strictEqual(bad({ addons: [{ id: 'gift-off', qty: 1 }] }).code, 'NOT_FOUND', '下架的加價購不能買');
  assert.strictEqual(bad({ payment: '線上刷卡' }).code, 'INVALID', '這種取貨方式沒開放的付款方式');
  assert.strictEqual(bad({ pickup: 'nope' }).code, 'INVALID');
  assert.strictEqual(bad({ phone: '12345' }).code, 'INVALID');
  assert.strictEqual(bad({ address: '短' }).code, 'INVALID');
  assert.strictEqual(bad({ name: '' }).code, 'INVALID');
  assert.strictEqual(priceOrder(catalog, null).code, 'INVALID');
});

test('到店自取不需要地址，地址不會寫進訂單', () => {
  const r = priceOrder(catalog, Object.assign(baseOrder(), { pickup: 'store', payment: '到店付款', address: '' }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.address, '');
  assert.strictEqual(r.shipping, 0);
});

test('訂單編號：今天最大的流水號 +1（刪掉舊訂單也不會重複）', () => {
  assert.strictEqual(nextOrderNo('261210', []), '261210-001');
  assert.strictEqual(nextOrderNo('261210', ['261209-007', '261210-001', '261210-003', '', '訂單編號']), '261210-004');
});

test('寫進試算表前擋掉公式、保住電話開頭的 0', () => {
  assert.strictEqual(safeCell('=IMPORTXML("http://x")'), `'=IMPORTXML("http://x")`);
  assert.strictEqual(safeCell('+886'), `'+886`);
  assert.strictEqual(safeCell('0912345678'), `'0912345678`);
  assert.strictEqual(safeCell('王小明'), '王小明');
  assert.strictEqual(safeCell(750), 750);
  const row = orderRow('261210-001', 'now', priceOrder(catalog, Object.assign(baseOrder(), { name: '=1+1' })), 'LINE名', 'U123', 'req-1');
  assert.strictEqual(row.length, 19, '要跟試算表「訂單」的 19 個欄位一樣');
  assert.strictEqual(row[4], `'=1+1`);
  assert.strictEqual(row[13], '另計');
  assert.strictEqual(row[18], 'req-1');
});

/* ---------- 綠界 ---------- */
const crypto = require('crypto');
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const ecpayCheckMac = run('ecpayCheckMac');
const buildEcpayFields = run('buildEcpayFields');
const ecpayNotifyStatus = run('ecpayNotifyStatus');
// 綠界公開的測試帳號（官方文件「測試介接資訊」，誰都可以用，不會真的扣款）
const TEST_KEY = 'pwFHCqoQZGmho4w6';
const TEST_IV = 'EkRm7iFT261dpevs';

test('綠界檢查碼：跟官方文件「檢查碼機制」的範例算出一樣的值', () => {
  const params = {
    TradeDesc: '促銷方案', PaymentType: 'aio', MerchantTradeDate: '2023/03/12 15:30:23', MerchantTradeNo: 'ecpay20230312153023',
    MerchantID: '3002607', ReturnURL: 'https://www.ecpay.com.tw/receive.php', ItemName: 'Apple iphone 15',
    TotalAmount: '30000', ChoosePayment: 'ALL', EncryptType: '1',
  };
  assert.strictEqual(ecpayCheckMac(params, TEST_KEY, TEST_IV, sha256), '6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840');
  // CheckMacValue 自己不算進去
  assert.strictEqual(ecpayCheckMac(Object.assign({ CheckMacValue: 'X' }, params), TEST_KEY, TEST_IV, sha256), '6C51C9E6888DE861FD62FB1DD17029FC742634498FD813DC43D4243B5685B840');
});

const onlineCatalog = () => buildCatalog(Object.assign(tables(), {
  pickups: [{ 上架: true, 名稱: '到店自取', 需要地址: false, 付款方式: '到店付款、線上刷卡、ATM轉帳', 運費: 0, 滿多少免運: '', 系統代號: 'store' }],
}));
const now = { y: 2026, M: 12, d: 16, h: 9, m: 5, s: 7 };

test('綠界付款表單：金額用後台算的、訂單編號放在 CustomField1、ATM 多帶期限和取號通知', () => {
  const c = onlineCatalog();
  const priced = priceOrder(c, Object.assign(baseOrder(), { pickup: 'store', payment: '線上刷卡' }));
  assert.ok(priced.ok, priced.message);
  const f = buildEcpayFields({ orderNo: '261216-003', priced, merchantId: '3002607', returnUrl: 'https://example.com/exec', now, rand: 'AB12' });
  assert.strictEqual(f.MerchantTradeNo, 'JH261216003AB12');
  assert.ok(f.MerchantTradeNo.length <= 20 && /^[0-9A-Za-z]+$/.test(f.MerchantTradeNo));
  assert.strictEqual(f.MerchantTradeDate, '2026/12/16 09:05:07');
  assert.strictEqual(f.TotalAmount, String(priced.total));
  assert.strictEqual(f.ChoosePayment, 'Credit');
  assert.strictEqual(f.CustomField1, '261216-003');
  assert.ok(f.ItemName.length <= 400 && f.ItemName.indexOf('#') > 0 === (priced.lines.length + priced.addonLines.length > 1));
  assert.strictEqual(f.ExpireDate, undefined);
  const atm = buildEcpayFields({ orderNo: '261216-003', priced: Object.assign({}, priced, { payment: 'ATM轉帳' }), merchantId: '3002607', returnUrl: 'https://example.com/exec', now, rand: 'AB12' });
  assert.strictEqual(atm.ChoosePayment, 'ATM');
  assert.strictEqual(atm.ExpireDate, '3');
  assert.strictEqual(atm.PaymentInfoURL, 'https://example.com/exec');
  assert.strictEqual(buildEcpayFields({ orderNo: '261216-003', priced: Object.assign({}, priced, { payment: '到店付款' }), merchantId: '3002607', returnUrl: 'x', now, rand: 'AB12' }), null);
});

test('綠界通知：付款成功、模擬付款、ATM 取號、金額不符、重送', () => {
  const ok = { RtnCode: '1', RtnMsg: '交易成功', TradeNo: '2612160905071234', TradeAmt: '750', PaymentDate: '2026/12/16 09:06:00', PaymentType: 'Credit_CreditCard', SimulatePaid: '0' };
  assert.strictEqual(ecpayNotifyStatus(ok, { total: 750, status: '等待線上付款' }, 'prod').status, '已付款｜信用卡｜2026/12/16 09:06:00｜綠界 2612160905071234');
  assert.ok(/^模擬付款/.test(ecpayNotifyStatus(Object.assign({}, ok, { SimulatePaid: '1' }), { total: 750, status: '等待線上付款' }, 'prod').status));
  // 已經記成已付款：綠界重送通知，不要再改
  assert.strictEqual(ecpayNotifyStatus(ok, { total: 750, status: '已付款｜信用卡｜…' }, 'prod').status, undefined);
  // 金額對不上：不記成已付款
  assert.strictEqual(ecpayNotifyStatus(Object.assign({}, ok, { TradeAmt: '1' }), { total: 750, status: '等待線上付款' }, 'prod').ok, false);
  assert.strictEqual(ecpayNotifyStatus(ok, null, 'prod').ok, false);
  const atm = { RtnCode: '2', TradeNo: '2612160905079999', TradeAmt: '750', PaymentType: 'ATM_TAISHIN', BankCode: '812', vAccount: '9103522175887271', ExpireDate: '2026/12/19' };
  assert.strictEqual(ecpayNotifyStatus(atm, { total: 750, status: '等待線上付款' }, 'prod').status, '等待轉帳｜ATM 812-9103522175887271｜期限 2026/12/19｜綠界 2612160905079999');
  assert.ok(/^付款沒成功/.test(ecpayNotifyStatus(Object.assign({}, ok, { RtnCode: '10100058', RtnMsg: '付款失敗' }), { total: 750, status: '等待線上付款' }, 'prod').status));
});

/* ---------- 電子發票、超商取貨 ---------- */
const invoiceChoice = run('invoiceChoice');
const taxIdOk = run('taxIdOk');
const invoiceItemsFromText = run('invoiceItemsFromText');
const buildInvoiceData = run('buildInvoiceData');
const buildShipmentFields = run('buildShipmentFields');
const parseShipmentReply = run('parseShipmentReply');
const shipmentStatusText = run('shipmentStatusText');
const aesEnc = run('ecpayAesEncrypt');
const aesDec = run('ecpayAesDecrypt');
const plain = (o) => JSON.parse(JSON.stringify(o));

test('電子發票加密：跟官方文件「加解密機制」的範例一樣，解得回來', () => {
  const enc = aesEnc('{"Name":"Test","ID":"A123456789"}', 'ejCk326UnaZWKisg', 'q9jcZX8Ib9LM8wYk'); // 函式自己會先 URL encode
  assert.strictEqual(enc, 'uvI4yrErM37XNQkXGAgRgJAgHn2t72jahaMZzYhWL1HmvH4WV18VJDP2i9pTbC+tby5nxVExLLFyAkbjbS2Dvg==');
  assert.strictEqual(aesDec(enc, 'ejCk326UnaZWKisg', 'q9jcZX8Ib9LM8wYk'), '{"Name":"Test","ID":"A123456789"}');
  // 中文、長字串也要跟 node 的 AES 一樣
  const str = JSON.stringify({ ItemName: '福壽梨山茶 四兩', n: 'x'.repeat(100) });
  const c = crypto.createCipheriv('aes-128-cbc', 'ejCk326UnaZWKisg', 'q9jcZX8Ib9LM8wYk');
  const enc2 = aesEnc(str, 'ejCk326UnaZWKisg', 'q9jcZX8Ib9LM8wYk');
  assert.strictEqual(enc2, c.update(encodeURIComponent(str), 'utf8', 'base64') + c.final('base64'));
  assert.strictEqual(aesDec(enc2, 'ejCk326UnaZWKisg', 'q9jcZX8Ib9LM8wYk'), str);
});

test('發票選項：會員載具、手機條碼、統編（含檢查碼）', () => {
  assert.strictEqual(invoiceChoice({}).text, '待開｜會員載具');
  assert.strictEqual(invoiceChoice({ type: 'mobile', carrier: '/abc1234' }).text, '待開｜手機條碼｜/ABC1234');
  assert.strictEqual(invoiceChoice({ type: 'mobile', carrier: 'ABC1234' }).ok, false);
  assert.strictEqual(invoiceChoice({ type: 'company', taxId: '04595257', title: '測試有限公司' }).text, '待開｜統編｜04595257｜測試有限公司');
  assert.strictEqual(invoiceChoice({ type: 'company', taxId: '12345678', title: '測試' }).ok, false);
  assert.strictEqual(invoiceChoice({ type: 'company', taxId: '04595257', title: '' }).ok, false);
  assert.strictEqual(taxIdOk('10458575'), true); // 第 7 碼是 7 的特例
});

test('發票內容：從訂單的品項文字算，單價 × 數量要等於金額，加總等於訂單總額', () => {
  const items = plain(invoiceItemsFromText('A 福壽梨山茶 四兩 ×2 $1500\nB 杉林溪 四兩 ×1 $400', '禮盒（黑） ×1 $50', 60));
  assert.deepStrictEqual(items.map((i) => i.name), ['A 福壽梨山茶 四兩', 'B 杉林溪 四兩', '禮盒（黑）', '運費']);
  const r = plain(buildInvoiceData({ merchantId: '2000132', relateNumber: 'JH2612160011A2B', row: { name: '王小明', phone: '0912345678', invoice: '待開｜會員載具', items, total: 2010 } }));
  assert.ok(r.data, r.error);
  assert.strictEqual(r.data.SalesAmount, 2010);
  r.data.Items.forEach((it) => assert.strictEqual(it.ItemPrice * it.ItemCount, it.ItemAmount));
  assert.strictEqual(r.data.Items.reduce((s, it) => s + it.ItemAmount, 0), 2010);
  assert.strictEqual(String(r.data.CarrierType), '1');
  const m = plain(buildInvoiceData({ merchantId: '2000132', relateNumber: 'X', row: { name: '王小明', phone: '0912345678', invoice: '待開｜手機條碼｜/ABC1234', items, total: 2010 } }));
  assert.strictEqual(String(m.data.CarrierType), '3');
  assert.strictEqual(m.data.CarrierNum, '/ABC1234');
  const c = plain(buildInvoiceData({ merchantId: '2000132', relateNumber: 'X', row: { name: '王小明', phone: '0912345678', invoice: '待開｜統編｜04595257｜測試有限公司', items, total: 2010 } }));
  assert.strictEqual(c.data.CustomerIdentifier, '04595257');
  assert.strictEqual(c.data.CustomerName, '測試有限公司');
  // 金額對不上（品項被改過）→ 不開
  assert.ok(buildInvoiceData({ merchantId: '2000132', relateNumber: 'X', row: { name: '王小明', phone: '0912345678', invoice: '待開｜會員載具', items, total: 9999 } }).error);
});

const cvsCatalog = (invoice) => {
  const c = buildCatalog(Object.assign(tables(), {
    pickups: [
      { 上架: true, 名稱: '7-11 取貨', 需要地址: false, 付款方式: '超商取貨付款、線上刷卡', 運費: 60, 滿多少免運: '', 超商: '7-11', 系統代號: 'cvs711' },
      { 上架: true, 名稱: '到店自取', 需要地址: false, 付款方式: '到店付款、超商取貨付款', 運費: 0, 滿多少免運: '', 系統代號: 'store' },
      { 上架: true, 名稱: '奇怪超商', 需要地址: false, 付款方式: '到店付款', 運費: 0, 超商: 'OK', 系統代號: 'okmart' },
    ],
  }));
  c.invoice = !!invoice;
  return c;
};
const cvsOrder = (o) => Object.assign(baseOrder(), { pickup: 'cvs711', payment: '超商取貨付款', name: '王小明', cvsStore: { sub: 'UNIMARTC2C', id: '131386', name: '建盛', address: '台北市南港區三重路 23 號' } }, o || {});

test('超商取貨：試算表填「超商」才算、超商取貨付款只能配超商、不認得的超商先不顯示', () => {
  const c = cvsCatalog();
  assert.deepStrictEqual(plain(c.pickups.map((k) => k.id)), ['cvs711']);
  assert.strictEqual(c.pickups[0].cvs, 'UNIMARTC2C');
  assert.strictEqual(c.pickups[0].needsAddress, false);
  assert.strictEqual(c.warnings.length, 2);
});

test('超商取貨下單：要真實姓名、手機、門市；門市寫進地址；發票選項有開才檢查', () => {
  const ok = priceOrder(cvsCatalog(), cvsOrder());
  assert.strictEqual(ok.ok, true, ok.message);
  assert.strictEqual(ok.address, '7-11 建盛門市（131386）台北市南港區三重路 23 號');
  assert.strictEqual(ok.shipping, 60);
  assert.strictEqual(ok.invoice, '');
  assert.strictEqual(priceOrder(cvsCatalog(), cvsOrder({ name: '王 小明' })).ok, false);
  assert.strictEqual(priceOrder(cvsCatalog(), cvsOrder({ phone: '073456789' })).ok, false);
  assert.strictEqual(priceOrder(cvsCatalog(), cvsOrder({ cvsStore: null })).ok, false);
  assert.strictEqual(priceOrder(cvsCatalog(), cvsOrder({ cvsStore: { sub: 'FAMIC2C', id: '006598', name: '全家' } })).ok, false);
  assert.strictEqual(priceOrder(cvsCatalog(true), cvsOrder()).invoice, '待開｜會員載具');
  assert.strictEqual(priceOrder(cvsCatalog(true), cvsOrder({ invoice: { type: 'mobile', carrier: 'bad' } })).ok, false);
});

test('超商寄件單：代收貨款金額、寄件人、門市代號；回應和狀態通知看得懂', () => {
  const f = plain(buildShipmentFields({
    merchantId: '2000933', tradeNo: 'JL2612160011A2B', now, row: { orderNo: '261216-001', total: 1960, name: '王小明', phone: '0912345678' },
    cvs: { sub: 'UNIMARTC2C', id: '131386' }, sender: { name: '廖測試', phone: '0911222333' }, returnUrl: 'https://example.com/exec', collect: true,
  }));
  assert.strictEqual(f.MerchantTradeDate, '2026/12/16 09:05:07');
  assert.strictEqual(f.GoodsAmount, '1960');
  assert.strictEqual(f.CollectionAmount, '1960');
  assert.strictEqual(f.IsCollection, 'Y');
  assert.strictEqual(f.ReceiverStoreID, '131386');
  const md5 = (x) => crypto.createHash('md5').update(x, 'utf8').digest('hex');
  assert.match(ecpayCheckMac(f, 'XBERn1YOvpM9nfZc', 'h1ONHk4P4yqbl5LK', md5), /^[0-9A-F]{32}$/);
  const r = plain(parseShipmentReply('1|MerchantID=2000933&AllPayLogisticsID=1718546&CVSPaymentNo=C9876543&CVSValidationNo=1234&RtnCode=300&RtnMsg=%E8%A8%82%E5%96%AE%E8%99%95%E7%90%86%E4%B8%AD'));
  assert.strictEqual(r.AllPayLogisticsID, '1718546');
  assert.strictEqual(parseShipmentReply('0|ReceiverName 格式錯誤'), null);
  assert.strictEqual(shipmentStatusText(Object.assign({ LogisticsSubType: 'UNIMARTC2C' }, r)), '7-11｜寄件單已建立，等店家寄件｜寄件代碼 C9876543 1234｜綠界物流 1718546');
  assert.ok(/客人已取貨/.test(shipmentStatusText({ RtnCode: '2067', LogisticsSubType: 'UNIMARTC2C', AllPayLogisticsID: '1718546' })));
});

test('綠界主動查詢：查詢欄位、解析回覆、已付款才記', () => {
  const ecpayQueryFields = run('ecpayQueryFields');
  const parseQueryString = run('parseQueryString');
  const queryToPayment = run('queryToPayment');
  const f = plain(ecpayQueryFields('3002607', 'JH261230001DC51', 1798632400.7));
  assert.deepStrictEqual(f, { MerchantID: '3002607', MerchantTradeNo: 'JH261230001DC51', TimeStamp: '1798632400' });
  assert.match(ecpayCheckMac(f, TEST_KEY, TEST_IV, sha256), /^[0-9A-F]{64}$/);
  // 綠界回的格式：a=1&b=2，空白是 +，中文會編碼。檢查碼用同一套算
  const reply = { MerchantID: '3002607', MerchantTradeNo: 'JH261230001DC51', StoreID: '', TradeNo: '2612302004051234', TradeAmt: '2410',
    PaymentDate: '2026/12/30 20:06:20', PaymentType: 'Credit_CreditCard', HandlingCharge: '0', PaymentTypeChargeFee: '0',
    TradeDate: '2026/12/30 20:04:05', TradeStatus: '1', ItemName: '杉林溪金萱 4兩 x2', CustomField1: '261230-001',
    CustomField2: '', CustomField3: '', CustomField4: '' };
  reply.CheckMacValue = ecpayCheckMac(reply, TEST_KEY, TEST_IV, sha256);
  const text = Object.keys(reply).map((k) => `${k}=${encodeURIComponent(reply[k]).replace(/%20/g, '+')}`).join('&');
  const q = plain(parseQueryString(text));
  assert.strictEqual(q.PaymentDate, '2026/12/30 20:06:20');
  assert.strictEqual(q.ItemName, '杉林溪金萱 4兩 x2');
  assert.strictEqual(ecpayCheckMac(q, TEST_KEY, TEST_IV, sha256), q.CheckMacValue);
  const pay = plain(queryToPayment(q));
  assert.strictEqual(pay.RtnCode, '1');
  assert.strictEqual(pay.CustomField1, '261230-001');
  // 測試環境：記成「測試付款」，不是「已付款」
  assert.ok(/^測試付款/.test(ecpayNotifyStatus(pay, { total: 2410, status: '等待線上付款' }, 'stage').status));
  assert.ok(/^已付款｜信用卡/.test(ecpayNotifyStatus(pay, { total: 2410, status: '等待線上付款' }, 'prod').status));
  // 還沒付（0）或查不到（10200095）→ 不記
  assert.strictEqual(queryToPayment(Object.assign({}, q, { TradeStatus: '0' })), null);
  assert.strictEqual(queryToPayment(Object.assign({}, q, { TradeStatus: '10200095' })), null);
});

console.log(`\n${passed} 項都通過`);
