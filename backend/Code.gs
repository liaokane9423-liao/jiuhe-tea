/**
 * 究喝茶莊 訂購後台（Google Apps Script）
 *
 * 綁在 Google 試算表「究喝茶莊 訂購後台」上（試算表 → 擴充功能 → Apps Script），部署成「網頁應用程式」。
 *   - 訂購頁打開時，GET ?action=catalog 讀茶單、加價購、取貨方式、公告（家人改試算表，網站就跟著變）。
 *   - 客人在 LINE 裡送出訂單時，POST action=order：驗證是不是真的 LINE 使用者，用「試算表裡的價格」重算金額，
 *     記到「訂單」分頁、給訂單編號。客人在聊天室訊息裡改金額也沒用，店家照試算表收錢。
 *
 * 2026-12-10 建立。部署設定：執行身分「我」、誰可以存取「所有人」（訂購頁沒有登入 Google，要讓它讀得到）。
 * 這個檔案也放在公開的 GitHub repo（backend/Code.gs），所以裡面不能放任何密鑰。
 * 之後接線上付款的金鑰，一律放在 Apps Script「專案設定 → 指令碼屬性」，不要寫進程式。
 *
 * 2026-12-16 接綠界（ECPay）線上付款，先用綠界公開的測試帳號（測試環境，不會真的扣款）：
 *   - 客人選「線上刷卡」或「ATM轉帳」→ 下單時後台用 HashKey/HashIV 算好檢查碼，回傳綠界付款表單，訂購頁把客人送到綠界付款頁。
 *   - 綠界付款後從伺服器打回這支程式（doPost 收到有 CheckMacValue 的表單），驗過檢查碼和金額，把「訂單」分頁的付款狀態改成已付款。
 *   - 特店編號、HashKey、HashIV 放在指令碼屬性（ECPAY_MERCHANT_ID／ECPAY_HASH_KEY／ECPAY_HASH_IV／ECPAY_ENV）。
 *     沒設定就不開線上付款。正式帳號下來後只要換這四個值（ECPAY_ENV 改成 prod），程式不用改。
 *
 * 下面分兩種函式：
 *   - 純計算（buildCatalog、priceOrder…）：不碰 Google 的服務，本機用 node 跑 tests/backend.test.js 測得到。
 *   - 結尾有底線的（doGet、placeOrder_…）：要用到試算表、網路，只能在 Apps Script 上跑。
 */

const LINE_LOGIN_CHANNEL_ID = '2013072331'; // 驗證客人 LINE 身分（ID token）用。這是公開的 channel ID，不是密鑰
const SHEETS = { products: '商品', addons: '加價購', pickups: '取貨方式', settings: '設定', orders: '訂單' };
// 試算表「茶湯」欄的下拉選項 → 訂購頁白瓷碗裡的顏色（跟 js/products.js 開頭的對照表一樣）
const LIQUOR_HEX = { 金黃透綠: '#D9DB8C', 金黃: '#DDBF55', 琥黃: '#C9952F', 琥珀: '#A9651F', 胭脂透亮: '#A33A22' };
const DEFAULT_LIQUOR = '#DDBF55';
const MAX_QTY = 20; // 跟網站 config.js 的 limits.maxQty 一樣
const CATALOG_CACHE_SECONDS = 60; // 家人改完試算表，最多一分鐘訂購頁就會看到
const CATALOG_CACHE_KEY = 'catalog-v1';
const TIME_ZONE = 'Asia/Taipei';

// 線上付款：試算表「取貨方式」的付款方式填這幾個字，就會走綠界（字裡不能有空白，那一欄用頓號、逗號、空白分開）
const ONLINE_PAYMENTS = { 線上刷卡: 'Credit', ATM轉帳: 'ATM' };
const ECPAY_ENDPOINTS = {
  stage: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5', // 測試環境，不會真的扣款
  prod: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
};
// 客人在綠界付完款按「返回商店」回到的地方（LINE 裡的訂購頁）。綠界不會在這裡帶付款結果，結果走伺服器通知
const SHOP_BACK_URL = 'https://liff.line.me/2013072331-6jA0VJF6';
const ATM_EXPIRE_DAYS = 3; // ATM 虛擬帳號幾天內要轉（綠界可以設 1–60 天）

/* ======================== 純計算（本機測得到） ======================== */

const text_ = (v) => (v === null || v === undefined ? '' : String(v).trim());
// 勾選框是 true/false；家人手打「是」「v」也當作有勾
const truthy_ = (v) => v === true || /^(true|是|v|y|yes|1)$/i.test(text_(v));
// 空白 → null（例如運費空白 = 另計）；不是數字 → NaN，讓呼叫的人決定怎麼處理
const num_ = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(text_(v).replace(/[$,，\s元]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
// 家人新增的列「系統代號」會是空的：用內容算一個固定的代號（內容沒改，代號就不會變）
function autoId_(prefix, parts) {
  let h = 0x811c9dc5;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${prefix}-${h.toString(36)}`;
}
const displayName_ = (p) => (p.code ? `${p.code} ${p.name}` : p.name);

/**
 * 試算表的列 → 訂購頁要的茶單。
 * tables 的每一列是「表頭 → 值」的物件，表頭已經去掉括號說明（例如「系統代號（請勿修改）」→「系統代號」）。
 * 有問題的列不會讓整份茶單壞掉：跳過那一列，寫進 warnings。
 */
function buildCatalog(tables) {
  const warnings = [];

  const products = [];
  const seen = {};
  (tables.products || []).forEach((r, i) => {
    const name = text_(r['品名']);
    if (!name || !truthy_(r['上架'])) return;
    const price = num_(r['價格']);
    if (!(price > 0)) { warnings.push(`商品第 ${i + 2} 列「${name}」的價格不對，先不顯示`); return; }
    const code = text_(r['代號']);
    const label = text_(r['規格']);
    const id = text_(r['系統代號']) || autoId_('p', [code, name, label]);
    if (seen[id]) { warnings.push(`商品第 ${i + 2} 列「${name}」跟前面重複了，先不顯示`); return; }
    seen[id] = true;
    const liquor = text_(r['茶湯']);
    products.push({
      id,
      code,
      name,
      group: text_(r['區塊']) === '茶包' ? 'bag' : 'tea',
      star: truthy_(r['推薦★'] !== undefined ? r['推薦★'] : r['推薦']),
      soldOut: truthy_(r['售完']) || (num_(r['庫存']) !== null && num_(r['庫存']) <= 0), // 庫存空白 = 不限量；填 0 = 售完
      origin: text_(r['產地']),
      ferment: text_(r['發酵']),
      roast: text_(r['烘焙']),
      liquor: LIQUOR_HEX[liquor] || (/^#[0-9a-f]{6}$/i.test(liquor) ? liquor : DEFAULT_LIQUOR),
      desc: text_(r['風味']),
      variants: [{ label, price }],
    });
  });

  const addons = [];
  (tables.addons || []).forEach((r, i) => {
    const name = text_(r['名稱']);
    if (!name || !truthy_(r['上架'])) return;
    const price = num_(r['加價']);
    if (price === null || !(price >= 0)) { warnings.push(`加價購第 ${i + 2} 列「${name}」的金額不對，先不顯示`); return; }
    const id = text_(r['系統代號']) || autoId_('a', [name]);
    if (seen[id]) { warnings.push(`加價購第 ${i + 2} 列「${name}」跟前面重複了，先不顯示`); return; }
    seen[id] = true;
    addons.push({ id, name, price, desc: text_(r['說明']) });
  });

  const pickups = [];
  (tables.pickups || []).forEach((r, i) => {
    const label = text_(r['名稱']);
    if (!label || !truthy_(r['上架'])) return;
    const payments = text_(r['付款方式']).split(/[、,，;；\s]+/).filter(Boolean);
    if (!payments.length) { warnings.push(`取貨方式「${label}」沒有填付款方式，先不顯示`); return; }
    const fee = num_(r['運費']);
    const freeOver = num_(r['滿多少免運']);
    if (Number.isNaN(fee) || Number.isNaN(freeOver)) { warnings.push(`取貨方式「${label}」的運費寫錯了（要填數字或留空），先不顯示`); return; }
    const id = text_(r['系統代號']) || autoId_('k', [label]);
    pickups.push({
      id,
      label,
      needsAddress: truthy_(r['需要地址']),
      payments,
      fee, // null = 運費另計（店家在聊天室回覆）
      freeOver, // null = 沒有滿額免運
      note: text_(r['說明']),
    });
  });
  if (!pickups.length) warnings.push('「取貨方式」分頁沒有上架的項目，訂購頁會改用網站內建的取貨方式');

  let announcement = '';
  (tables.settings || []).forEach((r) => {
    if (text_(r['項目']) === '公告') announcement = text_(r['內容']);
  });

  return { ok: true, version: 1, products, addons, pickups, announcement, warnings };
}

/**
 * 用茶單（試算表的價格）重算一張訂單。客人傳來的金額一律不看，只看「代號 + 數量」。
 * 回傳 ok:false 時，code 是給程式看的、message 是給客人看的。
 */
function priceOrder(catalog, order) {
  const fail = (code, message) => ({ ok: false, code, message });
  const o = order || {};
  const productById = {};
  catalog.products.forEach((p) => { productById[p.id] = p; });
  const addonById = {};
  catalog.addons.forEach((a) => { addonById[a.id] = a; });

  const items = Array.isArray(o.items) ? o.items : [];
  if (!items.length) return fail('INVALID', '訂單裡還沒有茶葉。');
  if (items.length > 50) return fail('INVALID', '品項太多了，請分兩張訂單。');
  const lines = [];
  for (const it of items) {
    const p = it && productById[it.id];
    if (!p) return fail('NOT_FOUND', '有品項剛下架了，請重新整理後再挑一次。');
    // 附上 id：網站靠它把這款從購物車拿掉（網站讀的茶單有快取，不一定已經看到「售完」）
    if (p.soldOut) return Object.assign(fail('SOLD_OUT', `「${displayName_(p)}」剛售完，已經從訂單拿掉，請確認後再送出。`), { id: p.id });
    const v = p.variants[Number(it.v) || 0];
    const qty = Number(it.qty);
    if (!v || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return fail('INVALID', '數量不對，請重新整理後再試一次。');
    lines.push({ id: p.id, name: displayName_(p), label: v.label, qty, price: v.price, amount: v.price * qty });
  }

  const addonLines = [];
  for (const it of Array.isArray(o.addons) ? o.addons : []) {
    const a = it && addonById[it.id];
    const qty = Number(it && it.qty);
    if (!a) return fail('NOT_FOUND', '有加價購項目剛下架了，請重新整理後再試一次。');
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) return fail('INVALID', '加價購數量不對。');
    if (qty > 0) addonLines.push({ id: a.id, name: a.name, qty, price: a.price, amount: a.price * qty });
  }

  const pickup = catalog.pickups.find((k) => k.id === o.pickup);
  if (!pickup) return fail('INVALID', '取貨方式有變動，請重新選一次。');
  const payment = text_(o.payment);
  if (pickup.payments.indexOf(payment) < 0) return fail('INVALID', '付款方式有變動，請重新選一次。');
  const name = text_(o.name);
  if (!name || name.length > 20) return fail('INVALID', '請填姓名（20 個字以內）。');
  const phone = text_(o.phone).replace(/[\s()-]/g, '');
  if (!/^0\d{8,9}$/.test(phone)) return fail('INVALID', '電話格式不對，請填含區碼的數字，例如 0912345678。');
  const address = pickup.needsAddress ? text_(o.address) : '';
  if (pickup.needsAddress && (address.length < 6 || address.length > 100)) return fail('INVALID', '宅配要填完整的寄送地址。');
  const note = text_(o.note).slice(0, 200);

  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const addonTotal = addonLines.reduce((s, l) => s + l.amount, 0);
  let shipping = null; // null = 運費另計
  if (pickup.fee !== null) shipping = pickup.freeOver !== null && subtotal + addonTotal >= pickup.freeOver ? 0 : pickup.fee;
  return {
    ok: true,
    lines,
    addonLines,
    subtotal,
    addonTotal,
    shipping,
    total: subtotal + addonTotal + (shipping || 0),
    pickup: pickup.label,
    needsAddress: pickup.needsAddress,
    payment,
    name,
    phone,
    address,
    note,
  };
}

// 訂單編號「日期-流水號」，例如 261210-003。取今天最大的流水號 +1，不是用「今天有幾筆」：
// 家人刪掉一筆舊訂單時，用筆數算會發出重複的編號。
function nextOrderNo(today, existingNos) {
  let max = 0;
  existingNos.forEach((no) => {
    const m = String(no).match(/^(\d{6})-(\d+)$/);
    if (m && m[1] === today) max = Math.max(max, Number(m[2]));
  });
  return `${today}-${String(max + 1).padStart(3, '0')}`;
}

// 寫進試算表的字：開頭是 = + - @ 會被當成公式（客人可以藉此塞公式進店家的試算表），
// 電話開頭的 0 會被試算表吃掉。這兩種前面都加 ' 讓它保持文字。
function safeCell_(v) {
  if (typeof v !== 'string') return v;
  return /^[=+\-@]/.test(v) || /^0\d/.test(v) ? `'${v}` : v;
}

// 訂單分頁的一列，順序要跟試算表「訂單」的表頭一樣
function orderRow_(orderNo, now, priced, lineName, userId, requestId) {
  const money = (n) => `$${n}`;
  return [
    orderNo,
    now,
    '新訂單',
    '未付款',
    priced.name,
    priced.phone,
    priced.pickup,
    priced.address,
    priced.payment,
    priced.lines.map((l) => `${l.name} ${l.label} ×${l.qty} ${money(l.amount)}`).join('\n'),
    priced.addonLines.map((l) => `${l.name} ×${l.qty} ${money(l.amount)}`).join('\n'),
    priced.subtotal,
    priced.addonTotal,
    priced.shipping === null ? '另計' : priced.shipping,
    priced.total,
    priced.note,
    lineName,
    userId,
    requestId,
  ].map(safeCell_);
}

/* ---------- 綠界（ECPay）：純計算 ---------- */

// 綠界檢查碼用 .NET 的網址編碼：空白 → +，- _ . ! * ( ) 不編碼，其他照編，最後全部轉小寫
function ecpayUrlEncode_(s) {
  return encodeURIComponent(s).replace(/%20/g, '+').replace(/~/g, '%7E').replace(/'/g, '%27').toLowerCase();
}
// 檢查碼要拿去 SHA256 的字串（官方文件「檢查碼機制」的步驟 1–5）。sha256Hex 由呼叫的人給：Apps Script 和 node 算法不同
function ecpayMacSource(params, hashKey, hashIV) {
  const keys = Object.keys(params).filter((k) => k !== 'CheckMacValue')
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  const raw = `HashKey=${hashKey}&${keys.map((k) => `${k}=${params[k]}`).join('&')}&HashIV=${hashIV}`;
  return ecpayUrlEncode_(raw);
}
function ecpayCheckMac(params, hashKey, hashIV, sha256Hex) {
  return sha256Hex(ecpayMacSource(params, hashKey, hashIV)).toUpperCase();
}

// 綠界的品名、說明不要特殊字元；# 是綠界的分行符號，品名本身的 # 拿掉
const ecpayText_ = (s, max) => text_(s).replace(/[#&<>"'\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * 一張訂單 → 送到綠界的付款表單欄位（還沒算檢查碼）。
 * o: { orderNo, priced, merchantId, returnUrl, now(Date), rand(4 碼英數) }
 * MerchantTradeNo 綠界要全站不重複（測試帳號是大家共用的），所以訂單編號後面加 4 碼亂數；CustomField1 放訂單編號，通知回來靠它找那一列。
 */
function buildEcpayFields(o) {
  const pr = o.priced;
  const method = ONLINE_PAYMENTS[pr.payment];
  if (!method) return null;
  const items = pr.lines.map((l) => `${l.name} ${l.label} x${l.qty}`)
    .concat(pr.addonLines.map((l) => `${l.name} x${l.qty}`));
  if (pr.shipping) items.push(`運費 ${pr.shipping}`);
  const pad = (n) => String(n).padStart(2, '0');
  const d = o.now; // 已經是台灣時間的各欄位（呼叫的人轉好）
  const fields = {
    MerchantID: o.merchantId,
    MerchantTradeNo: `JH${o.orderNo.replace(/\D/g, '')}${o.rand}`.slice(0, 20),
    MerchantTradeDate: `${d.y}/${pad(d.M)}/${pad(d.d)} ${pad(d.h)}:${pad(d.m)}:${pad(d.s)}`,
    PaymentType: 'aio',
    TotalAmount: String(pr.total),
    TradeDesc: ecpayText_(`究喝茶莊訂單 ${o.orderNo}`, 200),
    ItemName: ecpayText_(items.join('@@'), 380).replace(/@@/g, '#') || '茶葉',
    ReturnURL: o.returnUrl,
    ChoosePayment: method,
    EncryptType: '1',
    ClientBackURL: SHOP_BACK_URL,
    CustomField1: o.orderNo,
    NeedExtraPaidInfo: 'N',
  };
  if (method === 'ATM') {
    fields.ExpireDate = String(ATM_EXPIRE_DAYS);
    fields.PaymentInfoURL = o.returnUrl; // 取到虛擬帳號也通知同一支程式，記到付款狀態
  }
  return fields;
}

/**
 * 綠界打回來的通知 → 「付款狀態」要寫什麼。檢查碼要先驗過再呼叫這個。
 * row: { total, status }（訂單分頁那一列的總金額、目前的付款狀態）
 * 回傳 { ok, status?（要寫進去的字，沒有就不改）, reason? }
 */
function ecpayNotifyStatus(p, row) {
  if (!row) return { ok: false, reason: '找不到這張訂單' };
  if (Number(p.TradeAmt) !== Number(row.total)) return { ok: false, reason: `金額不符：綠界 ${p.TradeAmt}，訂單 ${row.total}` };
  const current = text_(row.status);
  if (/^已付款/.test(current)) return { ok: true }; // 已經記過（綠界會重送通知），不要蓋掉
  const code = String(p.RtnCode);
  const tradeNo = text_(p.TradeNo);
  const type = /^Credit/.test(p.PaymentType) ? '信用卡' : /^ATM/.test(p.PaymentType) ? 'ATM' : text_(p.PaymentType);
  if (code === '1') {
    if (String(p.SimulatePaid) === '1') return { ok: true, status: `模擬付款（測試，沒有真的收到錢）綠界 ${tradeNo}` };
    return { ok: true, status: `已付款｜${type}｜${text_(p.PaymentDate)}｜綠界 ${tradeNo}` };
  }
  if (code === '2' && p.vAccount) {
    if (/^等待轉帳/.test(current)) return { ok: true };
    return { ok: true, status: `等待轉帳｜ATM ${text_(p.BankCode)}-${text_(p.vAccount)}｜期限 ${text_(p.ExpireDate)}｜綠界 ${tradeNo}` };
  }
  return { ok: true, status: `付款沒成功（${code} ${text_(p.RtnMsg)}）` };
}

/* ---------- 庫存、出貨通知、每日摘要：純計算（2026-12-16 加） ---------- */

const SHIPPED_STATUS = '已出貨'; // 「訂單」分頁處理狀態選這個，就通知客人
const LOW_STOCK = 3; // 每日摘要裡，庫存剩這麼少就提醒

// 商品分頁的一列 → 系統代號（跟 buildCatalog 同一個算法，扣庫存才找得到同一款）
function productId_(r) {
  return text_(r['系統代號']) || autoId_('p', [text_(r['代號']), text_(r['品名']), text_(r['規格'])]);
}
const money_ = (n) => `$${String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

/**
 * 下單時扣庫存。rows：商品分頁每一列（表頭→值），lines：priceOrder 算好的品項。
 * 庫存空白（或不是數字）= 不限量，不扣。
 * 回傳 { ok: true, updates: [{ index（rows 的第幾個）, stock（扣完剩多少）}] }。
 * 庫存不夠就 ok: false，一款都不扣、整張訂單不收（code/message 跟 priceOrder 一樣，網站看得懂）。
 */
function reserveStock(rows, lines) {
  const need = {};
  const label = {};
  lines.forEach((l) => { need[l.id] = (need[l.id] || 0) + l.qty; label[l.id] = l.name; });
  const updates = [];
  for (const id of Object.keys(need)) {
    const index = rows.findIndex((r) => text_(r['品名']) && productId_(r) === id);
    if (index < 0) continue; // 這一列剛被刪掉：價格已經照茶單算過了，不擋
    const stock = num_(rows[index]['庫存']);
    if (stock === null || Number.isNaN(stock)) continue;
    if (stock <= 0) return { ok: false, code: 'SOLD_OUT', id, message: `「${label[id]}」剛售完，已經從訂單拿掉，請確認後再送出。` };
    if (stock < need[id]) return { ok: false, code: 'INVALID', message: `「${label[id]}」只剩 ${stock} 份，請把數量改少一點再送出。` };
    updates.push({ index, stock: stock - need[id] });
  }
  return { ok: true, updates };
}

// 品項欄是「A 福壽梨山茶 4兩 ×2 $1500」一行一款；給客人看的通知把金額拿掉
const itemsWithoutPrice_ = (s) => text_(s).split('\n').map((l) => l.replace(/\s*\$[\d,]+\s*$/, '').trim()).filter(Boolean);

/**
 * 訂單分頁的一列（表頭→值）要怎麼處理出貨通知：
 *   'send'   處理狀態是已出貨、填了物流單號、還沒通知 → 傳 LINE 給客人
 *   'wait'   已出貨但還沒填物流單號 → 先不傳，在「出貨通知」欄提醒
 *   'nouser' 沒有客人的 LINE 使用者 ID（例如店家自己補登的單）→ 沒辦法傳
 *   null     不用管（不是已出貨，或已經通知過、通知失敗、店家填了「不通知」）
 * 「出貨通知」欄清空，就會再試一次。
 */
function shipmentAction(r) {
  if (text_(r['處理狀態']) !== SHIPPED_STATUS) return null;
  const done = text_(r['出貨通知']);
  if (done && !/^等/.test(done)) return null;
  if (!text_(r['物流單號'])) return 'wait';
  if (!/^U[0-9a-f]{32}$/.test(text_(r['LINE 使用者 ID']))) return 'nouser';
  return 'send';
}

function shipNoticeText(r) {
  const items = itemsWithoutPrice_(r['品項']).concat(itemsWithoutPrice_(r['加價購']));
  return [
    `${text_(r['姓名'])} 您好，您在究喝茶莊訂的茶已經寄出了！`,
    '',
    `訂單編號：${text_(r['訂單編號'])}`,
    `物流單號：${text_(r['物流單號'])}`,
    items.length ? `品項：\n${items.join('\n')}` : '',
    '',
    '收到前有任何問題，直接在這裡留言給我們就可以。謝謝您！',
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 每天傳給店家的訂單摘要。
 * orders：訂單分頁每一列（表頭→值），today：'261216'（訂單編號的日期部分），title：'12/16（三）'
 * products：商品分頁每一列，用來提醒快賣完的茶
 */
function dailySummaryText(orders, today, title, products) {
  const todays = orders.filter((r) => text_(r['訂單編號']).indexOf(`${today}-`) === 0);
  const live = todays.filter((r) => text_(r['處理狀態']) !== '已取消');
  const paid = live.filter((r) => /^已付款/.test(text_(r['付款狀態'])));
  const sum = (rs) => rs.reduce((s, r) => s + (Number(r['總金額']) || 0), 0);
  const out = [`究喝茶莊 ${title} 訂單摘要`, ''];
  if (!todays.length) {
    out.push('今天沒有新訂單。');
  } else {
    out.push(`今天 ${live.length} 筆，共 ${money_(sum(live))}`);
    out.push(`・已付款 ${paid.length} 筆 ${money_(sum(paid))}`);
    out.push(`・還沒付款 ${live.length - paid.length} 筆 ${money_(sum(live) - sum(paid))}`);
    const cancelled = todays.length - live.length;
    if (cancelled) out.push(`・取消 ${cancelled} 筆`);
    out.push('');
    const MAX = 15;
    todays.slice(0, MAX).forEach((r) => {
      const pay = /^已付款/.test(text_(r['付款狀態'])) ? '已付款' : text_(r['付款狀態']).split('｜')[0] || '未付款';
      out.push(`${text_(r['訂單編號'])} ${text_(r['姓名'])} ${money_(r['總金額'])} ${text_(r['取貨方式'])}｜${text_(r['處理狀態'])}｜${pay}`);
    });
    if (todays.length > MAX) out.push(`…還有 ${todays.length - MAX} 筆，請看試算表`);
  }
  const open = orders.filter((r) => /^(新訂單|已確認)$/.test(text_(r['處理狀態'])) && text_(r['訂單編號']));
  out.push('', `還沒出貨或完成的訂單（含之前的）：${open.length} 筆`);
  const low = (products || []).filter((r) => text_(r['品名']) && truthy_(r['上架']) && !truthy_(r['售完']))
    .map((r) => ({ name: text_(r['代號']) ? `${text_(r['代號'])} ${text_(r['品名'])}` : text_(r['品名']), stock: num_(r['庫存']) }))
    .filter((p) => p.stock !== null && !Number.isNaN(p.stock) && p.stock <= LOW_STOCK);
  if (low.length) out.push(`庫存快沒了：${low.map((p) => `${p.name} ${p.stock <= 0 ? '賣完了' : `剩 ${p.stock}`}`).join('、')}`);
  return out.join('\n');
}

/* ======================== 只能在 Apps Script 上跑 ======================== */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'catalog';
    if (action === 'catalog') return json_(getCatalogCached_());
    return json_({ ok: false, code: 'BAD_ACTION', message: '不認得的請求' });
  } catch (ex) {
    console.error(ex);
    return json_({ ok: false, code: 'SERVER', message: '後台出錯了' });
  }
}

// 訂購頁用 text/plain 送 JSON（不會觸發瀏覽器的 CORS 預檢，Apps Script 不處理預檢）
function doPost(e) {
  // 綠界的付款結果／取號通知：一般表單（不是 JSON），一定有 CheckMacValue
  if (e && e.parameter && e.parameter.CheckMacValue) return ContentService.createTextOutput(handleEcpayNotify_(e.parameter));
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.action === 'order') return json_(placeOrder_(body));
    return json_({ ok: false, code: 'BAD_ACTION', message: '不認得的請求' });
  } catch (ex) {
    console.error(ex);
    return json_({ ok: false, code: 'SERVER', message: '後台出錯了' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 讀一個分頁：第一列是表頭，表頭的括號說明去掉（「系統代號（請勿修改）」→「系統代號」）
function readTable_(sheetName) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(sheetName);
  if (!sheet) return [];
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map((h) => text_(h).split('（')[0].split('(')[0].trim());
  return values.slice(1).map((row) => {
    const obj = {};
    headers.forEach((h, i) => { if (h) obj[h] = row[i]; });
    return obj;
  });
}

function getCatalog_() {
  return buildCatalog({
    products: readTable_(SHEETS.products),
    addons: readTable_(SHEETS.addons),
    pickups: readTable_(SHEETS.pickups),
    settings: readTable_(SHEETS.settings),
  });
}

function getCatalogCached_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(CATALOG_CACHE_KEY);
  if (hit) return JSON.parse(hit);
  const catalog = getCatalog_();
  cache.put(CATALOG_CACHE_KEY, JSON.stringify(catalog), CATALOG_CACHE_SECONDS);
  return catalog;
}

// 家人一改試算表就把快取清掉，訂購頁下次打開就是新的（清不掉也沒關係，最多等一分鐘）
function onEdit() {
  try { CacheService.getScriptCache().remove(CATALOG_CACHE_KEY); } catch (ex) { /* 簡單觸發條件可能沒權限，不影響 */ }
}

// 試算表上方多一個選單，手動清快取用
function onOpen() {
  SpreadsheetApp.getUi().createMenu('究喝茶莊')
    .addItem('立刻更新訂購頁', 'refreshCatalog')
    .addItem('開啟自動通知（出貨、每日摘要）', 'setupAutomation')
    .addItem('現在傳一次今天的訂單摘要', 'sendSummaryNow')
    .addToUi();
}
function refreshCatalog() {
  CacheService.getScriptCache().remove(CATALOG_CACHE_KEY);
  const c = getCatalog_();
  const msg = `訂購頁會顯示 ${c.products.length} 項商品、${c.addons.length} 項加價購、${c.pickups.length} 種取貨方式。` +
    (c.warnings.length ? `\n\n要注意：\n${c.warnings.join('\n')}` : '');
  SpreadsheetApp.getUi().alert(msg);
}

// 問 LINE 這個 ID token 是不是真的、是不是我們的 channel 發的。成功回傳 { userId, name }，失敗回傳 null
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  const res = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: { id_token: idToken, client_id: LINE_LOGIN_CHANNEL_ID },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    console.warn('ID token 驗證失敗', res.getResponseCode(), res.getContentText());
    return null;
  }
  const p = JSON.parse(res.getContentText());
  return p && p.sub ? { userId: p.sub, name: text_(p.name) } : null;
}

function placeOrder_(body) {
  const who = verifyIdToken_(body.idToken);
  if (!who) return { ok: false, code: 'AUTH', message: '沒辦法確認 LINE 身分' };

  const priced = priceOrder(getCatalog_(), body); // 下單一律讀最新的試算表，不用快取（售完、改價要馬上生效）
  if (!priced.ok) return priced;
  const online = !!ONLINE_PAYMENTS[priced.payment];
  if (online) {
    if (!ecpayConfig_()) return { ok: false, code: 'INVALID', message: '線上付款還沒開通，請選其他付款方式。' };
    if (priced.shipping === null) return { ok: false, code: 'INVALID', message: '這個取貨方式運費要店家另外報價，請選其他付款方式。' };
  }

  const requestId = text_(body.requestId).slice(0, 64);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // 同時兩張訂單時，訂單編號才不會重複
  try {
    const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.orders);
    const recent = recentRows_(sheet, 300);
    if (requestId) {
      // 同一次送出被重送（網路重試）→ 回傳原本那張，不要記兩次
      const dup = recent.find((r) => r[18] === requestId);
      if (dup) return Object.assign({}, priced, { orderNo: dup[0], duplicate: true }, online ? { ecpay: ecpayForm_(dup[0], priced) } : {});
    }
    // 扣庫存：在鎖裡讀最新的庫存，兩個人同時買最後一包，只有一個人買得到
    const stock = planStock_(priced.lines);
    if (!stock.ok) return stock;
    const today = Utilities.formatDate(new Date(), TIME_ZONE, 'yyMMdd');
    const orderNo = nextOrderNo(today, recent.map((r) => r[0]));
    const row = orderRow_(orderNo, new Date(), priced, who.name, who.userId, requestId);
    if (online) row[3] = '等待線上付款';
    sheet.appendRow(row);
    applyStock_(stock);
    return Object.assign({}, priced, { orderNo }, online ? { ecpay: ecpayForm_(orderNo, priced) } : {});
  } finally {
    lock.releaseLock();
  }
}

function recentRows_(sheet, n) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const start = Math.max(2, last - n + 1);
  return sheet.getRange(start, 1, last - start + 1, 19).getValues();
}

/* ---------- 綠界（ECPay）：要用到 Apps Script 的部分 ---------- */

// 指令碼屬性裡的綠界設定。四個值沒填齊 → null（不開線上付款）
function ecpayConfig_() {
  const p = PropertiesService.getScriptProperties();
  const merchantId = p.getProperty('ECPAY_MERCHANT_ID');
  const hashKey = p.getProperty('ECPAY_HASH_KEY');
  const hashIV = p.getProperty('ECPAY_HASH_IV');
  const env = p.getProperty('ECPAY_ENV') === 'prod' ? 'prod' : 'stage';
  if (!merchantId || !hashKey || !hashIV) return null;
  // 付款結果通知打回這支程式。ScriptApp 給的是部署網址；要指定別的可以填 ECPAY_RETURN_URL
  const returnUrl = p.getProperty('ECPAY_RETURN_URL') || ScriptApp.getService().getUrl();
  return { merchantId, hashKey, hashIV, env, returnUrl };
}

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}

// 給訂購頁的付款表單：{ action（綠界網址）, fields（含檢查碼）}。HashKey/HashIV 不會出現在裡面
function ecpayForm_(orderNo, priced) {
  const cfg = ecpayConfig_();
  const now = new Date();
  const f = (fmt) => Number(Utilities.formatDate(now, TIME_ZONE, fmt));
  const rand = Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();
  const fields = buildEcpayFields({
    orderNo, priced, merchantId: cfg.merchantId, returnUrl: cfg.returnUrl, rand,
    now: { y: f('yyyy'), M: f('MM'), d: f('dd'), h: f('HH'), m: f('mm'), s: f('ss') },
  });
  fields.CheckMacValue = ecpayCheckMac(fields, cfg.hashKey, cfg.hashIV, sha256Hex_);
  return { action: ECPAY_ENDPOINTS[cfg.env], fields };
}

// 綠界的通知：驗檢查碼 → 找訂單那一列 → 驗金額 → 改付款狀態。回 1|OK 綠界就不會再重送
function handleEcpayNotify_(p) {
  try {
    const cfg = ecpayConfig_();
    if (!cfg) return '0|ECPay not configured';
    if (p.MerchantID !== cfg.merchantId) return '0|MerchantID mismatch';
    if (ecpayCheckMac(p, cfg.hashKey, cfg.hashIV, sha256Hex_) !== text_(p.CheckMacValue).toUpperCase()) {
      console.warn('綠界通知的檢查碼不對', p.MerchantTradeNo);
      return '0|CheckMacValue Error';
    }
    const orderNo = text_(p.CustomField1);
    if (!/^\d{6}-\d+$/.test(orderNo) || text_(p.MerchantTradeNo).indexOf(`JH${orderNo.replace(/\D/g, '')}`) !== 0) {
      console.warn('綠界通知對不上訂單編號', p.MerchantTradeNo, orderNo);
      return '1|OK'; // 不是我們的單，回 OK 讓它別再重送
    }
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.orders);
      const last = sheet.getLastRow();
      const nos = last < 2 ? [] : sheet.getRange(2, 1, last - 1, 1).getValues().map((r) => String(r[0]));
      const idx = nos.lastIndexOf(orderNo);
      const rowNum = idx + 2;
      const row = idx < 0 ? null : (() => {
        const v = sheet.getRange(rowNum, 1, 1, 15).getValues()[0];
        return { status: v[3], total: v[14] };
      })();
      const r = ecpayNotifyStatus(p, row);
      if (!r.ok) {
        console.warn('綠界通知沒記：', r.reason, p.MerchantTradeNo);
        if (row) sheet.getRange(rowNum, 4).setValue(`要確認：${r.reason}（綠界 ${text_(p.TradeNo)}）`);
        return '1|OK';
      }
      if (r.status) sheet.getRange(rowNum, 4).setValue(safeCell_(r.status));
      return '1|OK';
    } finally {
      lock.releaseLock();
    }
  } catch (ex) {
    console.error(ex);
    return '0|error';
  }
}

/* ---------- 庫存、出貨通知、每日摘要：要用到 Apps Script 的部分 ---------- */

// 讀一個分頁，同時記下每個表頭在第幾欄（1 起算），寫回去時用
function readSheet_(sheetName) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(sheetName);
  if (!sheet) return null;
  const values = sheet.getDataRange().getValues();
  const headers = (values[0] || []).map((h) => text_(h).split('（')[0].split('(')[0].trim());
  const col = {};
  headers.forEach((h, i) => { if (h && !col[h]) col[h] = i + 1; });
  const rows = values.slice(1).map((row) => {
    const obj = {};
    headers.forEach((h, i) => { if (h) obj[h] = row[i]; });
    return obj;
  });
  return { sheet, headers, col, rows };
}

// 下單前算好要扣哪些（placeOrder_ 在鎖裡呼叫）。沒有「庫存」欄就什麼都不扣
function planStock_(lines) {
  const t = readSheet_(SHEETS.products);
  if (!t || !t.col['庫存']) return { ok: true, updates: [] };
  const r = reserveStock(t.rows, lines);
  return r.ok ? Object.assign(r, { sheet: t.sheet, column: t.col['庫存'] }) : r;
}

function applyStock_(plan) {
  if (!plan.updates.length) return;
  plan.updates.forEach((u) => plan.sheet.getRange(u.index + 2, plan.column).setValue(u.stock));
  CacheService.getScriptCache().remove(CATALOG_CACHE_KEY); // 扣到 0 的茶，訂購頁下次打開就顯示售完
}

// 用官方帳號（Messaging API）傳一則文字。token 放在指令碼屬性 LINE_CHANNEL_ACCESS_TOKEN
function linePush_(to, text) {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) return { ok: false, error: '還沒設定 LINE_CHANNEL_ACCESS_TOKEN' };
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: `Bearer ${token}`, 'X-Line-Retry-Key': Utilities.getUuid() },
    payload: JSON.stringify({ to, messages: [{ type: 'text', text: text.slice(0, 5000) }] }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 200) return { ok: true };
  console.warn('LINE 推播失敗', code, res.getContentText());
  return { ok: false, error: `LINE 回 ${code}` };
}

/**
 * 每 5 分鐘跑一次（setupAutomation 設的）：處理狀態改成「已出貨」、填了物流單號的訂單，傳 LINE 通知客人。
 * 指令碼屬性 SHIP_NOTICE_TEST_TO 有填（店家自己的 LINE 使用者 ID）時是測試模式：通知全部傳給店家，不會傳給客人。
 */
function checkShipments() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return; // 上一次還沒跑完
  try {
    const props = PropertiesService.getScriptProperties();
    if (!props.getProperty('LINE_CHANNEL_ACCESS_TOKEN')) return;
    const testTo = text_(props.getProperty('SHIP_NOTICE_TEST_TO'));
    const t = readSheet_(SHEETS.orders);
    if (!t || !t.col['出貨通知'] || !t.col['物流單號']) return;
    const stamp = () => Utilities.formatDate(new Date(), TIME_ZONE, 'MM/dd HH:mm');
    t.rows.forEach((r, i) => {
      const action = shipmentAction(r);
      if (!action) return;
      const cell = t.sheet.getRange(i + 2, t.col['出貨通知']);
      if (action === 'wait') {
        if (!text_(r['出貨通知'])) cell.setValue('等填物流單號，填了就會自動通知客人');
        return;
      }
      if (action === 'nouser') { cell.setValue('沒有客人的 LINE 使用者 ID，沒辦法自動通知'); return; }
      const res = linePush_(testTo || text_(r['LINE 使用者 ID']), shipNoticeText(r));
      cell.setValue(res.ok ? `已通知 ${stamp()}${testTo ? '（測試：只傳給店家）' : ''}` : `通知失敗：${res.error}（清空這格會再試一次）`);
    });
  } finally {
    lock.releaseLock();
  }
}

// 每天傍晚跑一次（setupAutomation 設的時間）：今天的訂單摘要傳給指令碼屬性 SUMMARY_TO 裡的人（LINE 使用者 ID，多個用逗號分開）
function sendDailySummary() {
  const to = text_(PropertiesService.getScriptProperties().getProperty('SUMMARY_TO')).split(/[,，\s]+/).filter(Boolean);
  if (!to.length) return { ok: false, error: '還沒設定 SUMMARY_TO' };
  const now = new Date();
  const week = '日一二三四五六'[Number(Utilities.formatDate(now, TIME_ZONE, 'u')) % 7];
  const title = `${Utilities.formatDate(now, TIME_ZONE, 'M/d')}（${week}）`;
  const orders = readSheet_(SHEETS.orders);
  const products = readSheet_(SHEETS.products);
  const text = dailySummaryText(orders ? orders.rows : [], Utilities.formatDate(now, TIME_ZONE, 'yyMMdd'), title, products ? products.rows : []);
  const results = to.map((id) => linePush_(id, text));
  const bad = results.filter((r) => !r.ok);
  return bad.length ? { ok: false, error: bad[0].error } : { ok: true };
}

// 試算表選單「現在傳一次今天的摘要」：測試用
function sendSummaryNow() {
  const r = sendDailySummary();
  SpreadsheetApp.getUi().alert(r.ok ? '已經傳出去了，請看 LINE。' : `沒有傳出去：${r.error}`);
}

/**
 * 第一次開自動通知時跑一次（試算表選單「究喝茶莊 → 開啟自動通知」）：
 *   - 「訂單」分頁最右邊加「物流單號」「出貨通知（系統用）」兩欄（已經有就不加）
 *   - 處理狀態的下拉選單加「已出貨」
 *   - 設定兩個定時觸發：每 5 分鐘檢查出貨、每天 SUMMARY_HOUR 點（沒填就 18 點）傳摘要
 * 再跑一次也沒關係，舊的觸發會先刪掉再設，不會重複。
 */
function setupAutomation() {
  const t = readSheet_(SHEETS.orders);
  if (!t) throw new Error('找不到「訂單」分頁');
  const sheet = t.sheet;
  let last = sheet.getLastColumn();
  [['物流單號', '物流單號'], ['出貨通知', '出貨通知（系統用）']].forEach(([key, title]) => {
    if (t.col[key]) return;
    last += 1;
    if (last > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
    sheet.getRange(1, last).setValue(title);
  });
  const statusCol = t.col['處理狀態'];
  const rule = statusCol && sheet.getRange(2, statusCol).getDataValidation();
  if (rule) {
    const list = rule.getCriteriaValues()[0].slice();
    if (list.indexOf(SHIPPED_STATUS) < 0) {
      const at = list.indexOf('已完成');
      list.splice(at < 0 ? list.length : at, 0, SHIPPED_STATUS);
      sheet.getRange(2, statusCol, sheet.getMaxRows() - 1, 1).setDataValidation(rule.copy().requireValueInList(list, true).build());
    }
  }
  ScriptApp.getProjectTriggers()
    .filter((tr) => ['checkShipments', 'sendDailySummary'].indexOf(tr.getHandlerFunction()) >= 0)
    .forEach((tr) => ScriptApp.deleteTrigger(tr));
  ScriptApp.newTrigger('checkShipments').timeBased().everyMinutes(5).create();
  const hour = Number(PropertiesService.getScriptProperties().getProperty('SUMMARY_HOUR')) || 18;
  ScriptApp.newTrigger('sendDailySummary').timeBased().everyDays(1).atHour(hour).inTimezone(TIME_ZONE).create();
  try {
    SpreadsheetApp.getUi().alert(`設定好了：每 5 分鐘檢查一次「已出貨」的訂單，每天 ${hour} 點左右傳訂單摘要。`);
  } catch (ex) { /* 從編輯器跑的時候沒有試算表畫面 */ }
}
