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
  assert.strictEqual(ecpayNotifyStatus(ok, { total: 750, status: '等待線上付款' }).status, '已付款｜信用卡｜2026/12/16 09:06:00｜綠界 2612160905071234');
  assert.ok(/^模擬付款/.test(ecpayNotifyStatus(Object.assign({}, ok, { SimulatePaid: '1' }), { total: 750, status: '等待線上付款' }).status));
  // 已經記成已付款：綠界重送通知，不要再改
  assert.strictEqual(ecpayNotifyStatus(ok, { total: 750, status: '已付款｜信用卡｜…' }).status, undefined);
  // 金額對不上：不記成已付款
  assert.strictEqual(ecpayNotifyStatus(Object.assign({}, ok, { TradeAmt: '1' }), { total: 750, status: '等待線上付款' }).ok, false);
  assert.strictEqual(ecpayNotifyStatus(ok, null).ok, false);
  const atm = { RtnCode: '2', TradeNo: '2612160905079999', TradeAmt: '750', PaymentType: 'ATM_TAISHIN', BankCode: '812', vAccount: '9103522175887271', ExpireDate: '2026/12/19' };
  assert.strictEqual(ecpayNotifyStatus(atm, { total: 750, status: '等待線上付款' }).status, '等待轉帳｜ATM 812-9103522175887271｜期限 2026/12/19｜綠界 2612160905079999');
  assert.ok(/^付款沒成功/.test(ecpayNotifyStatus(Object.assign({}, ok, { RtnCode: '10100058', RtnMsg: '付款失敗' }), { total: 750, status: '等待線上付款' }).status));
});

/* ---------- 庫存、出貨通知、每日摘要 ---------- */
const reserveStock = run('reserveStock');
const shipmentAction = run('shipmentAction');
const shipNoticeText = run('shipNoticeText');
const dailySummaryText = run('dailySummaryText');
const plain = (x) => JSON.parse(JSON.stringify(x));

test('下單扣庫存：空白不扣、有數字就扣、同一款兩行加起來扣', () => {
  const rows = tables().products;
  rows.find((r) => r['系統代號'] === 'a-fushou-lishan')['庫存'] = 5;
  rows.find((r) => r['系統代號'] === 'bag-jasmine')['庫存'] = '';
  const lines = [{ id: 'a-fushou-lishan', name: 'A 福壽梨山茶', qty: 2 }, { id: 'bag-jasmine', name: '香片茶包', qty: 9 }, { id: 'a-fushou-lishan', name: 'A 福壽梨山茶', qty: 1 }];
  const r = reserveStock(rows, lines);
  assert.strictEqual(r.ok, true);
  const idx = rows.findIndex((x) => x['系統代號'] === 'a-fushou-lishan');
  assert.deepStrictEqual(plain(r.updates), [{ index: idx, stock: 2 }]);
});

test('庫存不夠：整張不收、一款都不扣；剛好賣完扣到 0', () => {
  const rows = tables().products;
  const a = rows.find((r) => r['系統代號'] === 'a-fushou-lishan');
  a['庫存'] = 2;
  const one = (qty) => reserveStock(rows, [{ id: 'a-fushou-lishan', name: 'A 福壽梨山茶', qty }]);
  const r = one(3);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'INVALID', '網站會擋下來讓客人改數量');
  assert.ok(/只剩 2 份/.test(r.message));
  assert.strictEqual(one(2).updates[0].stock, 0);
  a['庫存'] = 0;
  assert.strictEqual(one(1).code, 'SOLD_OUT');
  assert.strictEqual(one(1).id, 'a-fushou-lishan', '網站靠 id 把它從購物車拿掉');
  a['庫存'] = '不知道';
  assert.strictEqual(one(99).ok, true, '亂填的庫存當作不限量，不擋客人');
});

test('沒填系統代號的列也扣得到（跟茶單同一個代號）', () => {
  const rows = [{ 上架: true, 品名: '新茶', 規格: '4兩', 價格: 900, 系統代號: '', 庫存: 4 }];
  const id = buildCatalog({ products: rows }).products[0].id;
  assert.strictEqual(reserveStock(rows, [{ id, name: '新茶', qty: 1 }]).updates[0].stock, 3);
});

const orderRowObj = (patch) => Object.assign({
  訂單編號: '261216-003', 處理狀態: '已出貨', 付款狀態: '已付款｜信用卡｜…', 姓名: '王小明', 取貨方式: '宅配到府',
  品項: 'A 福壽梨山茶 4兩 ×2 $1,500\n香片茶包 30包 ×1 $400', 加價購: '高級茶葉禮盒（紅） ×1 $200', 總金額: 2100,
  'LINE 使用者 ID': 'U49af68052d136153a4fcc86813fc7bf3', 物流單號: '黑貓 9012-3456-7890', 出貨通知: '',
}, patch);

test('出貨通知：已出貨＋有物流單號才傳，傳過、失敗、不通知就不再傳', () => {
  assert.strictEqual(shipmentAction(orderRowObj({})), 'send');
  assert.strictEqual(shipmentAction(orderRowObj({ 處理狀態: '已確認' })), null);
  assert.strictEqual(shipmentAction(orderRowObj({ 物流單號: '' })), 'wait');
  assert.strictEqual(shipmentAction(orderRowObj({ 出貨通知: '等填物流單號，填了就會自動通知客人' })), 'send', '補填單號後就傳');
  assert.strictEqual(shipmentAction(orderRowObj({ 出貨通知: '已通知 12/16 10:05' })), null);
  assert.strictEqual(shipmentAction(orderRowObj({ 出貨通知: '通知失敗：LINE 回 400（清空這格會再試一次）' })), null);
  assert.strictEqual(shipmentAction(orderRowObj({ 出貨通知: '不通知' })), null);
  assert.strictEqual(shipmentAction(orderRowObj({ 'LINE 使用者 ID': '' })), 'nouser');
});

test('出貨通知的內容：有單號、品項不含金額', () => {
  const t = shipNoticeText(orderRowObj({}));
  assert.ok(t.indexOf('王小明 您好') === 0);
  assert.ok(t.indexOf('物流單號：黑貓 9012-3456-7890') > 0);
  assert.ok(t.indexOf('A 福壽梨山茶 4兩 ×2\n香片茶包 30包 ×1\n高級茶葉禮盒（紅） ×1') > 0);
  assert.ok(!/\$/.test(t), '客人的通知不放金額');
  assert.ok(!/\n\n\n/.test(shipNoticeText(orderRowObj({ 品項: '', 加價購: '' }))));
});

test('每日摘要：只算今天、取消的不算、分已付款和未付款、提醒快賣完的茶', () => {
  const orders = [
    orderRowObj({ 訂單編號: '261215-001', 處理狀態: '已確認', 總金額: 999 }),
    orderRowObj({ 訂單編號: '261216-001', 處理狀態: '新訂單', 付款狀態: '未付款', 總金額: 500 }),
    orderRowObj({ 訂單編號: '261216-002', 處理狀態: '已出貨', 總金額: 1850 }),
    orderRowObj({ 訂單編號: '261216-003', 處理狀態: '已取消', 付款狀態: '未付款', 總金額: 300 }),
  ];
  const products = tables().products;
  products.find((r) => r['系統代號'] === 'a-fushou-lishan')['庫存'] = 2;
  products.find((r) => r['系統代號'] === 'd-dayuling')['庫存'] = 10;
  const t = dailySummaryText(orders, '261216', '12/16（三）', products);
  assert.ok(t.indexOf('究喝茶莊 12/16（三） 訂單摘要') === 0);
  assert.ok(t.indexOf('今天 2 筆，共 $2,350') > 0, t);
  assert.ok(t.indexOf('・已付款 1 筆 $1,850') > 0);
  assert.ok(t.indexOf('・還沒付款 1 筆 $500') > 0);
  assert.ok(t.indexOf('・取消 1 筆') > 0);
  assert.ok(t.indexOf('261215-001') < 0, '昨天的不列');
  assert.ok(t.indexOf('（含之前的）：2 筆') > 0, '昨天已確認＋今天新訂單');
  assert.ok(t.indexOf('庫存快沒了：A 福壽梨山茶 剩 2') > 0);
  assert.ok(t.indexOf('大禹嶺 剩') < 0);
  assert.ok(dailySummaryText([], '261216', '12/16（三）', []).indexOf('今天沒有新訂單') > 0);
});

console.log(`\n${passed} 項都通過`);
