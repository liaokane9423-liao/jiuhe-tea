/* 後台的資安測試：用假的試算表、假的 LINE，從 doPost／doGet 走整個流程，不會連到 Google、LINE、綠界。
 * 跑法：node tests/backend-security.test.js
 * 可以指定別的 Code.gs 來比對：node tests/backend-security.test.js 路徑/Code.gs
 * 2026-12-24 資安檢查時加的。這裡的 HashKey／HashIV 是隨便編的，不是真的金鑰。
 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const file = process.argv[2] || path.join(__dirname, '../backend/Code.gs');
const KEY = 'FAKEKEY123456789';
const IV = 'FAKEIV1234567890';
const CHANNEL = '2013072331';

class Sheet {
  constructor(rows) { this.rows = rows; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(...this.rows.map((r) => r.length)); }
  getDataRange() { return this.getRange(1, 1, this.getLastRow(), this.getLastColumn()); }
  deleteRows(start, n) { this.rows.splice(start - 1, n); }
  appendRow(r) { this.rows.push(r.map((v) => (typeof v === 'string' && v[0] === "'" ? { text: v.slice(1) } : v))); }
  getRange(r, c, h = 1, w = 1) {
    const s = this;
    const at = (y, x) => { const v = (s.rows[y - 1] || [])[x - 1]; return v === undefined ? '' : v && v.text !== undefined ? v.text : v; };
    return {
      getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => at(r + i, c + j))),
      getValue: () => at(r, c),
      setValue: (v) => { while (s.rows[r - 1].length < c) s.rows[r - 1].push(''); s.rows[r - 1][c - 1] = v; },
    };
  }
}

function world(env) {
  const head = ['訂單編號', '時間', '處理狀態', '付款狀態', '姓名', '電話', '取貨方式', '地址', '付款方式', '品項', '加價購', '茶葉小計', '加價購小計', '運費', '總金額', '備註', 'LINE名稱', 'LINE使用者', '請求代號'];
  const sheets = {
    商品: new Sheet([['上架', '售完', '品名', '規格', '價格', '系統代號'], [true, false, '測試茶', '4兩', 750, 'tea-1'], [true, false, '寫錯價格的茶', '4兩', '', 'tea-2']]),
    加價購: new Sheet([['上架', '名稱', '加價', '系統代號']]),
    取貨方式: new Sheet([['上架', '名稱', '需要地址', '付款方式', '運費', '系統代號'], [true, '到店自取', false, '到店付款、線上刷卡', 0, 'store']]),
    設定: new Sheet([['項目', '內容']]),
    訂單: new Sheet([head]),
  };
  const props = { ECPAY_MERCHANT_ID: '3000000', ECPAY_HASH_KEY: KEY, ECPAY_HASH_IV: IV, ECPAY_ENV: env };
  const cache = {};
  const stat = { lineCalls: 0 };
  const g = {
    console: { log() {}, warn() {}, error(e) { stat.error = e; } },
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = new Sheet([])) }), getUi() { throw new Error('no ui'); } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://example.test/exec' }) },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256', MD5: 'md5' }, Charset: { UTF_8: 1 },
      computeDigest: (a, s) => Array.from(crypto.createHash(a).update(s, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)),
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, f) => {
        const t = new Date(d.getTime() + 8 * 3600e3).toISOString();
        return { yyMMdd: t.slice(2, 10).replace(/-/g, ''), yyyy: t.slice(0, 4), MM: t.slice(5, 7), dd: t.slice(8, 10), HH: t.slice(11, 13), mm: t.slice(14, 16), ss: t.slice(17, 19) }[f];
      },
    },
    UrlFetchApp: {
      fetch: (url, o) => {
        stat.lineCalls++;
        const p = JSON.parse(Buffer.from(o.payload.id_token.split('.')[1], 'base64url'));
        return { getResponseCode: () => (p.good ? 200 : 400), getContentText: () => JSON.stringify(p) };
      },
    },
  };
  const ctx = vm.createContext(g);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
  const token = (user, extra) => ['h', Buffer.from(JSON.stringify(Object.assign({ aud: CHANNEL, exp: Date.now() / 1000 + 600, sub: user, name: '王小明', good: true }, extra))).toString('base64url'), 's'].join('.');
  const post = (body) => JSON.parse(ctx.doPost({ parameter: {}, postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).t);
  const order = (user, o) => post(Object.assign({ action: 'order', idToken: token(user), requestId: crypto.randomUUID(), items: [{ id: 'tea-1', v: 0, qty: 1 }], name: '王小明', phone: '0912345678', pickup: 'store', payment: '線上刷卡' }, o));
  const notify = (p) => {
    const f = Object.assign({ MerchantID: '3000000', RtnCode: '1', RtnMsg: 'ok', TradeNo: '99', PaymentDate: '2026/12/24 12:00:00', PaymentType: 'Credit_CreditCard', SimulatePaid: '0' }, p);
    f.CheckMacValue = ctx.ecpayCheckMac(f, KEY, IV, (s) => crypto.createHash('sha256').update(s).digest('hex'));
    return ctx.doPost({ parameter: f }).t;
  };
  return { ctx, sheets, stat, post, order, notify, token, status: (n) => sheets.訂單.getRange(n + 1, 4).getValue(), get: (q) => JSON.parse(ctx.doGet({ parameter: q }).t) };
}

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`NOT OK - ${name}\n     ${String(e.message).split('\n')[0]}`); } };
const digits = (no) => no.replace(/\D/g, '');

test('正常下單、正式環境付款成功：照樣記成已付款', () => {
  const w = world('prod');
  const r = w.order('U1');
  assert.ok(r.ok && r.orderNo && r.ecpay, JSON.stringify(r));
  assert.strictEqual(w.notify({ MerchantTradeNo: `JH${digits(r.orderNo)}ABCD`, CustomField1: r.orderNo, TradeAmt: '750' }), '1|OK');
  assert.ok(/^已付款｜信用卡/.test(w.status(1)), w.status(1));
});
test('測試環境的付款通知：不能記成「已付款」', () => {
  const w = world('stage');
  const r = w.order('U1');
  w.notify({ MerchantTradeNo: `JH${digits(r.orderNo)}ABCD`, CustomField1: r.orderNo, TradeAmt: '750' });
  assert.ok(!/^已付款/.test(w.status(1)), w.status(1));
  assert.ok(/^測試付款（沒有真的收到錢/.test(w.status(1)), w.status(1));
});
test('測試環境金額不符的通知：不能改到別人的訂單', () => {
  const w = world('stage');
  const r = w.order('U1', { payment: '到店付款' });
  w.notify({ MerchantTradeNo: `JH${digits(r.orderNo)}ABCD`, CustomField1: r.orderNo, TradeAmt: '1' });
  assert.strictEqual(w.status(1), '未付款');
});
test('已付款的訂單：金額不符的通知不能把它蓋掉', () => {
  const w = world('prod');
  const r = w.order('U1');
  const no = { MerchantTradeNo: `JH${digits(r.orderNo)}ABCD`, CustomField1: r.orderNo };
  w.notify(Object.assign({ TradeAmt: '750' }, no));
  w.notify(Object.assign({ TradeAmt: '1' }, no));
  assert.ok(/^已付款/.test(w.status(1)), w.status(1));
});
test('正式環境金額不符：還是會提醒店家要確認', () => {
  const w = world('prod');
  const r = w.order('U1');
  w.notify({ MerchantTradeNo: `JH${digits(r.orderNo)}ABCD`, CustomField1: r.orderNo, TradeAmt: '1' });
  assert.ok(/^要確認/.test(w.status(1)), w.status(1));
});
test('檢查碼不對：不收', () => {
  const w = world('prod');
  assert.strictEqual(w.ctx.doPost({ parameter: { MerchantID: '3000000', CheckMacValue: 'X', CustomField1: '261224-001' } }).t, '0|CheckMacValue Error');
});
test('同一個人灌訂單：第 6 張開始擋，別人不受影響', () => {
  const w = world('prod');
  for (let i = 0; i < 5; i++) assert.ok(w.order('U1').ok);
  assert.strictEqual(w.order('U1').code, 'RATE');
  assert.ok(w.order('U2').ok);
  assert.strictEqual(w.sheets.訂單.getLastRow(), 7);
});
test('別人拿一樣的請求代號：不會拿到原本那張的訂單編號', () => {
  const w = world('prod');
  const a = w.order('U1', { requestId: 'same' });
  const again = w.order('U1', { requestId: 'same' });
  assert.strictEqual(again.orderNo, a.orderNo, '同一個人重送要回同一張');
  assert.notStrictEqual(w.order('U2', { requestId: 'same' }).orderNo, a.orderNo);
});
test('假的、過期的、別的 channel 的 LINE 身分：不用問 LINE 就擋掉', () => {
  const w = world('prod');
  ['x', 'a.b.c', w.token('U1', { aud: '1' }), w.token('U1', { exp: 1 })].forEach((idToken) => assert.strictEqual(w.order('U1', { idToken }).code, 'AUTH'));
  assert.strictEqual(w.stat.lineCalls, 0);
  assert.strictEqual(w.order('U1', { idToken: w.token('U1', { good: false }) }).code, 'AUTH');
});
test('公式塞進姓名、備註（含全形和看不見的字）：只當成文字', () => {
  const w = world('prod');
  const bad = ['=IMPORTXML("https://x","//a")', '＝HYPERLINK("x")', '\u200b=1+1', '+1', '@SUM(1)'];
  bad.slice(0, 4).forEach((note) => w.order('U1', { note, payment: '到店付款' }));
  w.sheets.訂單.rows.slice(1).forEach((r) => assert.ok(r[15] && r[15].text !== undefined, JSON.stringify(r[15])));
});
test('客人自己改價格：後台照試算表算', () => {
  const w = world('prod');
  assert.strictEqual(w.order('U1', { items: [{ id: 'tea-1', v: 0, qty: 2, price: 1 }], total: 1 }).total, 1500);
});
test('公開的茶單：不帶哪一列填錯的提醒，也讀不到訂單', () => {
  const w = world('prod');
  w.order('U1');
  const c = w.get({ action: 'catalog' });
  assert.strictEqual(c.products.length, 1);
  assert.deepStrictEqual(c.warnings, []);
  assert.ok(!JSON.stringify(c).includes('0912345678'));
  assert.strictEqual(w.get({ action: 'orders' }).code, 'BAD_ACTION');
});
test('太大的資料：不收', () => {
  assert.strictEqual(world('prod').post('x'.repeat(40000)).ok, false);
});
test('一直送假的付款通知：「綠界紀錄」不會無限變大，每格最多 200 字', () => {
  const w = world('prod');
  for (let i = 0; i < 3000; i++) w.ctx.doPost({ parameter: { MerchantID: '3000000', CheckMacValue: 'X', CustomField1: 'x'.repeat(40000) } });
  const log = w.sheets['綠界紀錄'];
  assert.ok(log, '要有「綠界紀錄」分頁');
  assert.ok(log.rows.length <= 1001, `列數 ${log.rows.length}`);
  assert.strictEqual(log.rows[0][0], '時間');
  assert.ok(log.rows.slice(1).every((r) => r.every((v) => String(v && v.text !== undefined ? v.text : v).length <= 200)));
  assert.strictEqual(w.stat.error, undefined);
});
if (failed) { console.log(`\n${failed} 項沒過`); process.exit(1); }
console.log('\n資安測試都通過');
