/* 送出訂單用的 requestId：重按同一張要一樣，新的一張要不一樣。執行：node tests/request-id.test.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const m = src.match(/function createRequestIds[\s\S]*?\n {2}\} \/\/ createRequestIds 結束/);
assert(m, 'app.js 裡找不到 createRequestIds');
const createRequestIds = vm.runInNewContext(`(${m[0].replace(/\/\/ createRequestIds 結束$/, '')})`);

let n = 0;
const test = (name, fn) => { fn(); n += 1; console.log(`ok - ${name}`); };
const ids = () => { let i = 0; return createRequestIds(() => `id${++i}`); };
const order = (note = '') => ({ items: [{ id: 'A', v: 0, qty: 2 }], name: '王', phone: '09', note });

test('LINE 傳送失敗後再按一次：用同一個，後台才認得出是同一張', () => {
  const r = ids();
  assert.strictEqual(r.forOrder(order()), 'id1');
  assert.strictEqual(r.forOrder(order()), 'id1');
});
test('改了內容再送：換新的', () => {
  const r = ids();
  r.forOrder(order());
  assert.strictEqual(r.forOrder(order('不要袋子')), 'id2');
});
test('傳送成功後，再下一張一樣的：換新的', () => {
  const r = ids();
  r.forOrder(order());
  r.done();
  assert.strictEqual(r.forOrder(order()), 'id2');
});
test('送出流程有接上：送後台時用 forOrder，LINE 傳送成功後才 done', () => {
  const submit = src.slice(src.indexOf("form.addEventListener('submit'"));
  assert(src.includes('requestId: requestIds.forOrder(order)'));
  assert(submit.indexOf('sendMessages') < submit.indexOf('requestIds.done()'));
  assert.strictEqual(src.split('requestIds.done()').length, 2);
});
console.log(`\n${n} 項都通過`);
