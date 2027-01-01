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
 * 2026-12-16 再接綠界電子發票和超商取貨（一樣先用測試帳號）：
 *   - 電子發票：線上付款成功後自動開給客人（存在客人選的載具：綠界會員載具／手機條碼／公司統編）。
 *     到店、貨到付款的訂單，店家收到錢後在試算表選那一列 →「究喝茶莊 → 幫選取的訂單開發票」。
 *     指令碼屬性 ECPAY_INVOICE_MERCHANT_ID／ECPAY_INVOICE_HASH_KEY／ECPAY_INVOICE_HASH_IV，沒填就不開發票、訂購頁不問發票。
 *   - 超商取貨（店到店 C2C）：「取貨方式」分頁加一列，「超商」欄填 7-11、全家或萊爾富。客人在綠界的門市地圖選門市，
 *     下單後自動建立寄件單（超商取貨付款是下單時建；線上付款是付完款才建），寄件代碼記在「訂單」的「物流」欄。
 *     指令碼屬性 ECPAY_LOGISTICS_MERCHANT_ID／ECPAY_LOGISTICS_HASH_KEY／ECPAY_LOGISTICS_HASH_IV、
 *     ECPAY_SENDER_NAME（寄件人真實姓名，中文 2–5 字）、ECPAY_SENDER_PHONE（寄件人手機）。沒填齊，超商取貨不會出現在訂購頁。
 *
 * 下面分兩種函式：
 *   - 純計算（buildCatalog、priceOrder…）：不碰 Google 的服務，本機用 node 跑 tests/backend.test.js 測得到。
 *     這裡面的函式名稱沒有底線，任何打得開網頁的人都叫得到（Apps Script 的 google.script.run），
 *     所以不能寫會動到試算表、寄訊息的東西；要動到的一律在名稱最後加底線。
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
// 查詢訂單（QueryTradeInfo）：綠界的付款通知沒進來時，店家可以從選單主動去問付款結果
const ECPAY_QUERY = {
  stage: 'https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5',
  prod: 'https://payment.ecpay.com.tw/Cashier/QueryTradeInfo/V5',
};
const TRADE_NO_HEADER = '綠界交易編號'; // 訂單分頁自動加的欄：送去綠界的 MerchantTradeNo，查詢要用
const ECPAY_LOG_SHEET = '綠界紀錄';
const ECPAY_LOG_MAX_ROWS = 1000; // 「綠界紀錄」超過這麼多列，就刪掉最舊的一半 // 每次收到綠界付款通知、每次主動查詢，都記一列（2026-12-31 加，查通知有沒有進來）

// 客人在綠界付完款按「返回商店」回到的地方（LINE 裡的訂購頁）。綠界不會在這裡帶付款結果，結果走伺服器通知
const SHOP_BACK_URL = 'https://liff.line.me/2013072331-6jA0VJF6';
const ATM_EXPIRE_DAYS = 3; // ATM 虛擬帳號幾天內要轉（綠界可以設 1–60 天）

// 超商取貨：「取貨方式」分頁「超商」欄的字 → 綠界店到店（C2C）的代號
const CVS_TYPES = { '7-11': 'UNIMARTC2C', '7-ELEVEN': 'UNIMARTC2C', 711: 'UNIMARTC2C', 統一超商: 'UNIMARTC2C', 全家: 'FAMIC2C', 萊爾富: 'HILIFEC2C' };
const CVS_NAMES = { UNIMARTC2C: '7-11', FAMIC2C: '全家', HILIFEC2C: '萊爾富' };
const CVS_COD = '超商取貨付款'; // 付款方式填這個字：客人到超商取貨時付錢（只有超商取貨可以選）
const ECPAY_HOSTS = {
  stage: { map: 'https://logistics-stage.ecpay.com.tw/Express/map', create: 'https://logistics-stage.ecpay.com.tw/Express/Create', invoice: 'https://einvoice-stage.ecpay.com.tw/B2CInvoice/Issue' },
  prod: { map: 'https://logistics.ecpay.com.tw/Express/map', create: 'https://logistics.ecpay.com.tw/Express/Create', invoice: 'https://einvoice.ecpay.com.tw/B2CInvoice/Issue' },
};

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
    const cvsText = text_(r['超商']).toUpperCase();
    const cvs = cvsText ? CVS_TYPES[cvsText] || CVS_TYPES[text_(r['超商'])] : '';
    if (cvsText && !cvs) { warnings.push(`取貨方式「${label}」的超商要填 7-11、全家或萊爾富，先不顯示`); return; }
    if (!cvs && payments.indexOf(CVS_COD) >= 0) { warnings.push(`取貨方式「${label}」不是超商取貨，不能選「${CVS_COD}」，先不顯示`); return; }
    pickups.push({
      id,
      label,
      cvs, // '' = 不是超商取貨；有值 = 客人要在綠界地圖選門市
      needsAddress: !cvs && truthy_(r['需要地址']),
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
  let cvs = null;
  if (pickup.cvs) {
    if (!cvsNameOk(name)) return fail('INVALID', '超商取貨要填取貨人的真實姓名（中文 2 到 5 個字，或英文 4 到 10 個字母，不要有空白），取貨時要對證件。');
    if (!/^09\d{8}$/.test(phone)) return fail('INVALID', '超商取貨要填手機號碼（09 開頭 10 碼），到貨時超商會傳簡訊。');
    const st = o.cvsStore || {};
    if (text_(st.sub) !== pickup.cvs || !/^[0-9A-Za-z]{3,9}$/.test(text_(st.id)) || !text_(st.name)) return fail('INVALID', '請選取貨門市。');
    cvs = { sub: pickup.cvs, id: text_(st.id), name: text_(st.name).slice(0, 20), address: text_(st.address).slice(0, 60) };
  }
  const address = cvs ? `${CVS_NAMES[cvs.sub]} ${cvs.name}門市（${cvs.id}）${cvs.address}` : pickup.needsAddress ? text_(o.address) : '';
  if (pickup.needsAddress && (address.length < 6 || address.length > 100)) return fail('INVALID', '宅配要填完整的寄送地址。');
  const note = text_(o.note).slice(0, 200);

  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const addonTotal = addonLines.reduce((s, l) => s + l.amount, 0);
  let shipping = null; // null = 運費另計
  if (pickup.fee !== null) shipping = pickup.freeOver !== null && subtotal + addonTotal >= pickup.freeOver ? 0 : pickup.fee;
  const total = subtotal + addonTotal + (shipping || 0);
  if (cvs && total > 20000) return fail('INVALID', '超商取貨一張單最多 20,000 元，請分成兩張訂單。');
  if (cvs && shipping === null) return fail('INVALID', '超商取貨的運費還沒設定，請選其他取貨方式。');
  let invoice = null;
  if (catalog.invoice) {
    invoice = invoiceChoice(o.invoice);
    if (!invoice.ok) return fail('INVALID', invoice.message);
  }
  return {
    ok: true,
    lines,
    addonLines,
    subtotal,
    addonTotal,
    shipping,
    total,
    pickup: pickup.label,
    cvs,
    invoice: invoice ? invoice.text : '',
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
  // 全形的 ＝＋－＠ 和前面夾空白、看不見的字也一起擋（2026-12-24）
  return /^[\s\u200b-\u200d\u2060\ufeff]*[=+\-@＝＋－＠]/.test(v) || /^0\d/.test(v) ? `'${v}` : v;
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

/**
 * 送去問 LINE 之前先自己看一眼 ID token：格式、是不是發給我們的 channel、過期了沒。
 * 這裡沒有驗簽章（那是 LINE 的 verify 在做），只是先擋掉亂送的東西，免得有人狂送假的把每天連外次數用完。
 */
function tokenLooksOk(idToken, channelId, nowSec) {
  const parts = text_(idToken).split('.');
  if (parts.length !== 3 || text_(idToken).length > 4000) return false;
  try {
    const bytes = b64Decode_(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const p = JSON.parse(decodeURIComponent(bytes.map((b) => `%${(b & 255).toString(16).padStart(2, '0')}`).join('')));
    return p.aud === channelId && Number(p.exp) > nowSec - 300;
  } catch (ex) {
    return false;
  }
}

// 同一個 LINE 帳號短時間內下太多張 → 先擋下來（避免有人灌假訂單）。rows 是「訂單」最近的列
const ORDER_LIMIT = { count: 5, minutes: 10 };
function tooManyOrders(rows, userId, nowMs) {
  const since = nowMs - ORDER_LIMIT.minutes * 60 * 1000;
  return rows.filter((r) => r[17] === userId && new Date(r[1]).getTime() >= since).length >= ORDER_LIMIT.count;
}

// 同一次送出被重送：同一個人、同一個 requestId、同一個金額才算。少比一樣，就可能拿別張訂單的編號來付款
function findDuplicate(rows, requestId, userId, total) {
  if (!requestId) return null;
  return rows.find((r) => r[18] === requestId && r[17] === userId && Number(r[14]) === Number(total)) || null;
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
 * env: 'prod' 才是真的收錢；其他（測試環境）一律寫「測試」，不會寫成「已付款」。
 *   2026-12-24 資安檢查：測試環境的 HashKey／HashIV 是綠界公開在文件上的，誰都能算出正確的檢查碼、假裝付款成功，
 *   測試卡刷過也會回「成功」。所以測試環境的付款狀態不能跟真的收到錢長得一樣，也不能讓它改掉別人的訂單狀態。
 * 回傳 { ok, status?（要寫進去的字，沒有就不改）, reason?, write?（false = 對不上時只記 log，不寫進試算表） }
 */
function ecpayNotifyStatus(p, row, env) {
  const real = env === 'prod';
  const test = real ? '' : '【測試】';
  if (!row) return { ok: false, reason: '找不到這張訂單', write: false };
  const current = text_(row.status);
  if (/^已付款/.test(current)) return { ok: true }; // 已經記過（綠界會重送通知），不要蓋掉。要放在比金額前面，金額不符的通知才蓋不掉已付款
  if (Number(p.TradeAmt) !== Number(row.total)) return { ok: false, reason: `金額不符：綠界 ${p.TradeAmt}，訂單 ${row.total}`, write: real };
  if (!real && /^測試付款/.test(current)) return { ok: true };
  const code = String(p.RtnCode);
  const tradeNo = text_(p.TradeNo);
  const type = /^Credit/.test(p.PaymentType) ? '信用卡' : /^ATM/.test(p.PaymentType) ? 'ATM' : text_(p.PaymentType);
  if (code === '1') {
    if (String(p.SimulatePaid) === '1') return { ok: true, status: `模擬付款（測試，沒有真的收到錢）綠界 ${tradeNo}` };
    if (!real) return { ok: true, status: `測試付款（沒有真的收到錢，不要出貨）｜${type}｜${text_(p.PaymentDate)}｜綠界 ${tradeNo}` };
    return { ok: true, status: `已付款｜${type}｜${text_(p.PaymentDate)}｜綠界 ${tradeNo}` };
  }
  if (code === '2' && p.vAccount) {
    if (/^(【測試】)?等待轉帳/.test(current)) return { ok: true };
    return { ok: true, status: `${test}等待轉帳｜ATM ${text_(p.BankCode)}-${text_(p.vAccount)}｜期限 ${text_(p.ExpireDate)}｜綠界 ${tradeNo}` };
  }
  return { ok: true, status: `${test}付款沒成功（${code} ${text_(p.RtnMsg)}）` };
}

// 查詢訂單要送的欄位（還沒算檢查碼）。tsSec：現在的 Unix 秒數，綠界只收 3 分鐘內的
function ecpayQueryFields(merchantId, tradeNo, tsSec) {
  return { MerchantID: text_(merchantId), MerchantTradeNo: text_(tradeNo), TimeStamp: String(Math.floor(tsSec)) };
}
// 綠界回的 a=1&b=2 → 物件（+ 是空白）
function parseQueryString(t) {
  const out = {};
  text_(t).split('&').forEach((kv) => {
    if (!kv) return;
    const i = kv.indexOf('=');
    const dec = (x) => { try { return decodeURIComponent(x.replace(/\+/g, ' ')); } catch (ex) { return x; } };
    out[dec(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '' : dec(kv.slice(i + 1));
  });
  return out;
}
// 查詢結果 → 跟付款通知一樣的欄位，給 ecpayNotifyStatus 用。TradeStatus 1 = 已付款；其他回傳 null（還沒付）
function queryToPayment(q) {
  if (String(q.TradeStatus) !== '1') return null;
  return {
    MerchantID: q.MerchantID, MerchantTradeNo: q.MerchantTradeNo, CustomField1: q.CustomField1, TradeNo: q.TradeNo,
    TradeAmt: q.TradeAmt, PaymentDate: q.PaymentDate, PaymentType: q.PaymentType, RtnCode: '1', SimulatePaid: '0',
  };
}

/* ---------- 綠界電子發票、超商取貨：純計算 ---------- */

// 超商取貨的收件人姓名，綠界規定：中文 2–5 字或英文 4–10 個字母，不能有數字、符號、空白
const cvsNameOk = (n) => /^[㐀-鿿]{2,5}$/.test(n) || /^[A-Za-z]{4,10}$/.test(n);

// 統一編號檢查（財政部 2023 年起的規則：加權總和能被 5 整除；第 7 碼是 7 時有兩種算法）
function taxIdOk(id) {
  if (!/^\d{8}$/.test(id)) return false;
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const p = Number(id[i]) * w[i];
    sum += Math.floor(p / 10) + (p % 10);
  }
  return sum % 5 === 0 || (id[6] === '7' && (sum + 1) % 5 === 0);
}

/**
 * 客人選的發票 → { ok, text }。text 寫進訂單的「發票」欄（開立前是「待開｜…」），開發票時再讀回來。
 * choice: { type: 'member'（綠界會員載具，用手機號碼）| 'mobile'（手機條碼）| 'company'（統編）, carrier, taxId, title }
 */
function invoiceChoice(choice) {
  const c = choice || {};
  const type = text_(c.type) || 'member';
  if (type === 'member') return { ok: true, text: '待開｜會員載具' };
  if (type === 'mobile') {
    const code = text_(c.carrier).toUpperCase();
    if (!/^\/[0-9A-Z+\-.]{7}$/.test(code)) return { ok: false, message: '手機條碼是 / 開頭加 7 個英數字，例如 /ABC1234。' };
    return { ok: true, text: `待開｜手機條碼｜${code}` };
  }
  if (type === 'company') {
    const taxId = text_(c.taxId);
    const title = text_(c.title).replace(/[｜|]/g, ' ').slice(0, 60);
    if (!taxIdOk(taxId)) return { ok: false, message: '統一編號不對，請再確認 8 碼數字。' };
    if (!title) return { ok: false, message: '要打統編的話，請填公司抬頭。' };
    return { ok: true, text: `待開｜統編｜${taxId}｜${title}` };
  }
  return { ok: false, message: '請選發票要怎麼開。' };
}

// 「品項」「加價購」欄的文字（orderRow_ 寫的，一行一項「名稱 ×數量 $金額」）→ 發票品項
function invoiceItemsFromText(itemsText, addonsText, shipping) {
  const items = [];
  [itemsText, addonsText].forEach((t) => text_(t).split('\n').forEach((line) => {
    const m = line.trim().match(/^(.+) ×(\d+) \$(\d+)$/);
    if (!m) return;
    const qty = Number(m[2]);
    const amount = Number(m[3]);
    items.push({ name: m[1], qty, amount });
  }));
  const fee = Number(shipping);
  if (fee > 0) items.push({ name: '運費', qty: 1, amount: fee });
  return items;
}

/**
 * 開立 B2C 電子發票要送的 Data（還沒加密）。o: { merchantId, relateNumber, row: { name, phone, invoice, items, total } }
 * 單價用「金額 ÷ 數量」：整除才用單價 × 數量，不整除就整筆數量記 1（發票規定單價 × 數量要等於金額）
 */
function buildInvoiceData(o) {
  const r = o.row;
  const parts = text_(r.invoice).split('｜');
  const kind = parts[1];
  const items = r.items.map((it, i) => {
    const even = it.amount % it.qty === 0;
    return {
      ItemSeq: i + 1,
      ItemName: ecpayText_(it.name, 100) || '茶葉',
      ItemCount: even ? it.qty : 1,
      ItemWord: it.name === '運費' ? '式' : even ? '份' : '批',
      ItemPrice: even ? it.amount / it.qty : it.amount,
      ItemTaxType: '1',
      ItemAmount: it.amount,
    };
  });
  const sum = items.reduce((s, it) => s + it.ItemAmount, 0);
  if (sum !== Number(r.total)) return { error: `品項加起來 ${sum} 跟總金額 ${r.total} 對不上` };
  const data = {
    MerchantID: o.merchantId,
    RelateNumber: o.relateNumber,
    CustomerName: ecpayText_(r.name, 30),
    CustomerPhone: text_(r.phone).replace(/\D/g, ''),
    Print: '0',
    Donation: '0',
    TaxType: '1',
    SalesAmount: Number(r.total),
    InvType: '07',
    vat: '1',
    Items: items,
  };
  if (kind === '手機條碼') {
    data.CarrierType = '3';
    data.CarrierNum = parts[2];
  } else if (kind === '統編') {
    data.CustomerIdentifier = parts[2];
    data.CustomerName = ecpayText_(parts[3], 60);
    data.CarrierType = '1';
  } else {
    data.CarrierType = '1'; // 綠界會員載具：綠界用手機號碼通知客人，可以到綠界查
  }
  data.CarrierNum = data.CarrierNum || '';
  return { data };
}

// 超商寄件單（Express/Create）要送的欄位，還沒算檢查碼。o: { merchantId, tradeNo, now, row, cvs, sender, returnUrl }
function buildShipmentFields(o) {
  const pad = (n) => String(n).padStart(2, '0');
  const d = o.now;
  const f = {
    MerchantID: o.merchantId,
    MerchantTradeNo: o.tradeNo,
    MerchantTradeDate: `${d.y}/${pad(d.M)}/${pad(d.d)} ${pad(d.h)}:${pad(d.m)}:${pad(d.s)}`,
    LogisticsType: 'CVS',
    LogisticsSubType: o.cvs.sub,
    GoodsAmount: String(o.row.total),
    IsCollection: o.collect ? 'Y' : 'N',
    GoodsName: '茶葉',
    SenderName: o.sender.name,
    SenderCellPhone: o.sender.phone,
    ReceiverName: o.row.name,
    ReceiverCellPhone: o.row.phone,
    ServerReplyURL: o.returnUrl,
    ReceiverStoreID: o.cvs.id,
    TradeDesc: `究喝茶莊訂單 ${o.row.orderNo}`,
  };
  if (o.collect) f.CollectionAmount = String(o.row.total);
  return f;
}

// 寄件單回應「1|MerchantID=…&…」→ 物件；失敗（0|錯誤訊息）→ null
function parseShipmentReply(t) {
  const s = text_(t);
  if (s.indexOf('1|') !== 0) return null;
  const out = {};
  s.slice(2).split('&').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
  });
  return out;
}

// 綠界的物流狀態通知 → 「物流」欄要寫什麼（只認常見的幾個，其他照綠界的訊息寫）
function shipmentStatusText(p, env) {
  const code = String(p.RtnCode);
  const known = {
    300: '寄件單已建立，等店家寄件', 2067: '客人已取貨', 3022: '客人已取貨', 2073: '已到取貨門市', 3018: '已到取貨門市',
    2074: '客人 7 天沒取貨，會退回', 3020: '客人 7 天沒取貨，會退回', 2030: '已到物流中心', 3024: '已到物流中心',
  }[code] || text_(p.RtnMsg) || `狀態 ${code}`;
  const no = text_(p.CVSPaymentNo) + (p.CVSValidationNo ? ` ${text_(p.CVSValidationNo)}` : '');
  return `${env === 'stage' ? '【測試】' : ''}${CVS_NAMES[p.LogisticsSubType] || '超商'}｜${known}｜寄件代碼 ${no}｜綠界物流 ${text_(p.AllPayLogisticsID)}`;
}

/* AES-128-CBC（PKCS7）。Apps Script 沒有內建 AES，電子發票的 Data 要用它加密，所以自己寫一份。bytes 都是 0–255 的陣列 */
const AES_ = (() => {
  const sbox = [];
  const inv = [];
  let p = 1;
  let q = 1;
  do {
    p = p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0);
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff; if (q & 0x80) q ^= 0x09;
    const x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
    sbox[p] = (x ^ 0x63) & 0xff;
  } while (p !== 1);
  sbox[0] = 0x63;
  sbox.forEach((v, i) => { inv[v] = i; });
  const xt = (a) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
  const mul = (a, b) => { let r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; };
  function expand(key) {
    const w = key.slice();
    let rcon = 1;
    for (let i = 16; i < 176; i += 4) {
      let t = w.slice(i - 4, i);
      if (i % 16 === 0) { t = [sbox[t[1]] ^ rcon, sbox[t[2]], sbox[t[3]], sbox[t[0]]]; rcon = xt(rcon); }
      for (let j = 0; j < 4; j++) w[i + j] = w[i - 16 + j] ^ t[j];
    }
    return w;
  }
  function encBlock(b, w) {
    let s = b.map((v, i) => v ^ w[i]);
    for (let r = 1; r <= 10; r++) {
      s = s.map((v) => sbox[v]);
      s = [0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12, 1, 6, 11].map((i) => s[i]);
      if (r < 10) {
        const m = [];
        for (let c = 0; c < 16; c += 4) {
          const [a0, a1, a2, a3] = s.slice(c, c + 4);
          m.push(xt(a0) ^ xt(a1) ^ a1 ^ a2 ^ a3, a0 ^ xt(a1) ^ xt(a2) ^ a2 ^ a3, a0 ^ a1 ^ xt(a2) ^ xt(a3) ^ a3, xt(a0) ^ a0 ^ a1 ^ a2 ^ xt(a3));
        }
        s = m;
      }
      s = s.map((v, i) => v ^ w[r * 16 + i]);
    }
    return s;
  }
  function decBlock(b, w) {
    let s = b.map((v, i) => v ^ w[160 + i]);
    for (let r = 9; r >= 0; r--) {
      s = [0, 13, 10, 7, 4, 1, 14, 11, 8, 5, 2, 15, 12, 9, 6, 3].map((i) => s[i]);
      s = s.map((v) => inv[v]);
      s = s.map((v, i) => v ^ w[r * 16 + i]);
      if (r > 0) {
        const m = [];
        for (let c = 0; c < 16; c += 4) {
          const [a0, a1, a2, a3] = s.slice(c, c + 4);
          m.push(mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9), mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13),
            mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11), mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14));
        }
        s = m;
      }
    }
    return s;
  }
  return {
    encrypt(data, key, iv) {
      const w = expand(key);
      const pad = 16 - (data.length % 16);
      const d = data.concat(new Array(pad).fill(pad));
      let prev = iv;
      const out = [];
      for (let i = 0; i < d.length; i += 16) {
        prev = encBlock(d.slice(i, i + 16).map((v, j) => v ^ prev[j]), w);
        out.push(...prev);
      }
      return out;
    },
    decrypt(data, key, iv) {
      const w = expand(key);
      let prev = iv;
      const out = [];
      for (let i = 0; i < data.length; i += 16) {
        const blk = data.slice(i, i + 16);
        out.push(...decBlock(blk, w).map((v, j) => v ^ prev[j]));
        prev = blk;
      }
      const pad = out[out.length - 1];
      if (!(pad >= 1 && pad <= 16)) throw new Error('解密失敗');
      return out.slice(0, out.length - pad);
    },
  };
})();
const B64_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64Encode_(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    s += B64_[(n >> 18) & 63] + B64_[(n >> 12) & 63] + (i + 1 < bytes.length ? B64_[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64_[n & 63] : '=');
  }
  return s;
}
function b64Decode_(s) {
  const clean = text_(s).replace(/[^A-Za-z0-9+/]/g, '');
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64_.indexOf(clean[i]) << 18) | (B64_.indexOf(clean[i + 1]) << 12) | ((B64_.indexOf(clean[i + 2]) & 63) << 6) | (B64_.indexOf(clean[i + 3]) & 63);
    out.push((n >> 16) & 255);
    if (clean[i + 2]) out.push((n >> 8) & 255);
    if (clean[i + 3]) out.push(n & 255);
  }
  return out;
}
const ascii_ = (s) => Array.from(s, (c) => c.charCodeAt(0) & 255);
// 綠界電子發票的加密：JSON → 網址編碼 → AES → base64；解密反過來
function ecpayAesEncrypt(str, hashKey, hashIV) {
  return b64Encode_(AES_.encrypt(ascii_(encodeURIComponent(str)), ascii_(hashKey), ascii_(hashIV)));
}
function ecpayAesDecrypt(b64, hashKey, hashIV) {
  const bytes = AES_.decrypt(b64Decode_(b64), ascii_(hashKey), ascii_(hashIV));
  return decodeURIComponent(String.fromCharCode.apply(null, bytes).replace(/\+/g, ' '));
}

/* ======================== 只能在 Apps Script 上跑 ======================== */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'catalog';
    if (action === 'catalog') return json_(getCatalogCached_());
    if (action === 'cvsmap') return cvsMapPage_(e.parameter);
    if (action === 'cvsStore') return json_(cvsStoreLookup_(e.parameter.token));
    return json_({ ok: false, code: 'BAD_ACTION', message: '不認得的請求' });
  } catch (ex) {
    console.error(ex);
    return json_({ ok: false, code: 'SERVER', message: '後台出錯了' });
  }
}

// 訂購頁用 text/plain 送 JSON（不會觸發瀏覽器的 CORS 預檢，Apps Script 不處理預檢）
function doPost(e) {
  // 綠界送來的都是一般表單（不是 JSON）：付款結果／取號、物流狀態有 CheckMacValue；門市地圖選好門市的沒有，但有 CVSStoreID
  const prm = (e && e.parameter) || {};
  if (prm.CheckMacValue && prm.AllPayLogisticsID) return ContentService.createTextOutput(handleShipmentNotify_(prm));
  if (prm.CheckMacValue) return ContentService.createTextOutput(handleEcpayNotify_(prm));
  if (prm.CVSStoreID) return cvsMapReply_(prm);
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    if (raw.length > 30000) return json_({ ok: false, code: 'BAD_ACTION', message: '資料太長' });
    const body = JSON.parse(raw);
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
  const c = buildCatalog({
    products: readTable_(SHEETS.products),
    addons: readTable_(SHEETS.addons),
    pickups: readTable_(SHEETS.pickups),
    settings: readTable_(SHEETS.settings),
  });
  // 綠界物流沒設定好 → 超商取貨先不顯示；綠界電子發票有設定 → 訂購頁問發票要怎麼開
  if (!logisticsConfig_()) {
    const before = c.pickups.length;
    c.pickups = c.pickups.filter((k) => !k.cvs);
    if (c.pickups.length < before) c.warnings.push('超商取貨還沒設定綠界物流（指令碼屬性），先不顯示');
  }
  c.invoice = !!invoiceConfig_();
  return c;
}

function getCatalogCached_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(CATALOG_CACHE_KEY);
  if (hit) return JSON.parse(hit);
  const catalog = getCatalog_();
  catalog.warnings = []; // 給店家看的提醒（哪一列填錯），不要公開給所有人；店家從選單「立刻更新訂購頁」看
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
    .addItem('查選取訂單的綠界付款結果', 'menuCheckPayment')
    .addItem('幫選取的訂單開發票', 'menuIssueInvoice')
    .addItem('幫選取的訂單建立超商寄件單', 'menuCreateShipment')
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
  if (!tokenLooksOk(idToken, LINE_LOGIN_CHANNEL_ID, Date.now() / 1000)) return null;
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
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.orders);
  let rowNum = 0;
  let result;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // 同時兩張訂單時，訂單編號才不會重複
  try {
    const recent = recentRows_(sheet, 300);
    // 同一次送出被重送（網路重試）→ 回傳原本那張，不要記兩次
    const dup = findDuplicate(recent, requestId, who.userId, priced.total);
    if (dup) return Object.assign({}, priced, { orderNo: dup[0], duplicate: true }, online ? { ecpay: ecpayForm_(dup[0], priced) } : {});
    if (tooManyOrders(recent, who.userId, Date.now())) {
      return { ok: false, code: 'RATE', message: '你剛剛已經送出好幾張訂單了，請等 10 分鐘，或直接在聊天室跟店家說。' };
    }
    const today = Utilities.formatDate(new Date(), TIME_ZONE, 'yyMMdd');
    const orderNo = nextOrderNo(today, recent.map((r) => r[0]));
    const row = orderRow_(orderNo, new Date(), priced, who.name, who.userId, requestId);
    if (online) row[3] = '等待線上付款';
    sheet.appendRow(row);
    rowNum = sheet.getLastRow();
    if (priced.invoice) sheet.getRange(rowNum, colOf_(sheet, '發票')).setValue(priced.invoice);
    if (priced.cvs) sheet.getRange(rowNum, colOf_(sheet, '物流')).setValue(`待建立｜${priced.cvs.sub}｜${priced.cvs.id}`);
    result = Object.assign({}, priced, { orderNo }, online ? { ecpay: ecpayForm_(orderNo, priced) } : {});
    if (online) sheet.getRange(rowNum, colOf_(sheet, TRADE_NO_HEADER)).setValue(result.ecpay.fields.MerchantTradeNo);
  } finally {
    lock.releaseLock();
  }
  // 超商取貨付款：下單就建寄件單（線上付款的等付完款才建）。建不成不影響訂單，店家可以從選單再建
  if (priced.cvs && priced.payment === CVS_COD) {
    try { createShipment_(sheet, rowNum); } catch (ex) { console.error(ex); }
  }
  return result;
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
  let out;
  try {
    const cfg = ecpayConfig_();
    if (!cfg) out = '0|ECPay not configured';
    else if (p.MerchantID !== cfg.merchantId) out = '0|MerchantID mismatch';
    else if (ecpayCheckMac(p, cfg.hashKey, cfg.hashIV, sha256Hex_) !== text_(p.CheckMacValue).toUpperCase()) {
      console.warn('綠界通知的檢查碼不對', p.MerchantTradeNo);
      out = '0|CheckMacValue Error';
    } else out = recordPayment_(p, cfg).reply;
  } catch (ex) {
    console.error(ex);
    out = '0|error';
  }
  logEcpay_('付款通知', p, out);
  return out;
}

// 檢查碼驗過之後：找訂單那一列 → 驗金額 → 改付款狀態。付款通知和主動查詢都走這裡。回傳 { reply（給綠界的字）, note（給店家看的） }
function recordPayment_(p, cfg) {
  const orderNo = text_(p.CustomField1);
  if (!/^\d{6}-\d+$/.test(orderNo) || text_(p.MerchantTradeNo).indexOf(`JH${orderNo.replace(/\D/g, '')}`) !== 0) {
    console.warn('綠界通知對不上訂單編號', p.MerchantTradeNo, orderNo);
    return { reply: '1|OK', note: '對不上訂單編號，沒記' }; // 不是我們的單，回 OK 讓它別再重送
  }
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.orders);
  let paidRow = 0;
  let note = '';
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const last = sheet.getLastRow();
    const nos = last < 2 ? [] : sheet.getRange(2, 1, last - 1, 1).getValues().map((r) => String(r[0]));
    const idx = nos.lastIndexOf(orderNo);
    const rowNum = idx + 2;
    const row = idx < 0 ? null : (() => {
      const v = sheet.getRange(rowNum, 1, 1, 15).getValues()[0];
      return { status: v[3], total: v[14] };
    })();
    const r = ecpayNotifyStatus(p, row, cfg.env);
    if (!r.ok) {
      console.warn('綠界通知沒記：', r.reason, p.MerchantTradeNo);
      if (row && r.write) sheet.getRange(rowNum, 4).setValue(`要確認：${r.reason}（綠界 ${text_(p.TradeNo)}）`);
      return { reply: '1|OK', note: `沒記：${r.reason}` };
    }
    if (r.status) {
      sheet.getRange(rowNum, 4).setValue(safeCell_(r.status));
      note = `訂單 ${orderNo} 付款狀態改成「${r.status}」`;
      // 付款成功 → 開發票、建超商寄件單。測試環境的模擬付款也做，才測得到
      if (/^已付款/.test(r.status) || (cfg.env === 'stage' && /^(模擬付款|測試付款)/.test(r.status))) paidRow = rowNum;
    } else note = `訂單 ${orderNo} 已經記過，不用改`;
  } finally {
    lock.releaseLock();
  }
  if (paidRow) afterPaid_(sheet, paidRow);
  return { reply: '1|OK', note };
}

// 記一列到「綠界紀錄」分頁：什麼時候、哪一張、綠界說什麼、我們怎麼處理。記失敗不影響付款
function logEcpay_(kind, p, result) {
  try {
    const ss = SpreadsheetApp.getActive();
    let sh = ss.getSheetByName(ECPAY_LOG_SHEET);
    if (!sh) {
      sh = ss.insertSheet(ECPAY_LOG_SHEET);
      sh.appendRow(['時間', '種類', '訂單編號', '綠界交易編號', '結果代碼', '金額', '處理結果']);
    }
    // 誰都能送假通知進來，所以每格最多留 200 個字、整頁只留最近 500 到 1000 列，免得有人把試算表塞爆
    if (sh.getLastRow() > ECPAY_LOG_MAX_ROWS) sh.deleteRows(2, ECPAY_LOG_MAX_ROWS / 2);
    sh.appendRow([
      Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy/MM/dd HH:mm:ss'), kind, text_(p.CustomField1), text_(p.MerchantTradeNo),
      text_(p.RtnCode || p.TradeStatus), text_(p.TradeAmt), text_(result),
    ].map((v) => safeCell_(text_(v).slice(0, 200))));
  } catch (ex) {
    console.error(ex);
  }
}

// 主動去綠界查一張單的付款結果（付款通知沒進來時用）。回傳給店家看的一句話
function checkPayment_(sheet, rowNum, tradeNoIn) {
  const cfg = ecpayConfig_();
  if (!cfg) return '線上付款還沒設定（指令碼屬性）。';
  const col = colOf_(sheet, TRADE_NO_HEADER);
  const tradeNo = text_(tradeNoIn) || text_(sheet.getRange(rowNum, col).getValue());
  if (!/^JH[0-9A-Z]{6,18}$/.test(tradeNo)) return '這張訂單沒有綠界交易編號。';
  const fields = ecpayQueryFields(cfg.merchantId, tradeNo, Date.now() / 1000);
  fields.CheckMacValue = ecpayCheckMac(fields, cfg.hashKey, cfg.hashIV, sha256Hex_);
  const res = UrlFetchApp.fetch(ECPAY_QUERY[cfg.env], { method: 'post', payload: fields, muteHttpExceptions: true });
  const q = parseQueryString(res.getContentText());
  let msg;
  if (res.getResponseCode() !== 200 || !q.CheckMacValue) msg = `綠界查詢失敗（${res.getResponseCode()}）`;
  else if (ecpayCheckMac(q, cfg.hashKey, cfg.hashIV, sha256Hex_) !== text_(q.CheckMacValue).toUpperCase()) msg = '綠界回的檢查碼不對，沒記';
  else if (q.MerchantID !== cfg.merchantId || q.MerchantTradeNo !== tradeNo) msg = '綠界回的不是這張單，沒記';
  else {
    const pay = queryToPayment(q);
    if (!pay) msg = `綠界說還沒付款（狀態 ${text_(q.TradeStatus)}）`;
    else {
      if (!text_(sheet.getRange(rowNum, col).getValue())) sheet.getRange(rowNum, col).setValue(tradeNo);
      msg = recordPayment_(pay, cfg).note;
    }
  }
  logEcpay_('主動查詢', Object.assign({ MerchantTradeNo: tradeNo }, q), msg);
  return msg;
}

/* ---------- 綠界電子發票、超商取貨：要用到 Apps Script 的部分 ---------- */

// 指令碼屬性裡的綠界電子發票設定。三個值沒填齊 → null（訂購頁不問發票、付款後也不開）
function invoiceConfig_() {
  const p = PropertiesService.getScriptProperties();
  const merchantId = p.getProperty('ECPAY_INVOICE_MERCHANT_ID');
  const hashKey = p.getProperty('ECPAY_INVOICE_HASH_KEY');
  const hashIV = p.getProperty('ECPAY_INVOICE_HASH_IV');
  if (!merchantId || !hashKey || !hashIV) return null;
  return { merchantId, hashKey, hashIV, env: p.getProperty('ECPAY_ENV') === 'prod' ? 'prod' : 'stage' };
}

// 綠界物流設定，連寄件人姓名、手機都要有（超商寄件單一定要填）。沒填齊 → null（訂購頁不顯示超商取貨）
function logisticsConfig_() {
  const p = PropertiesService.getScriptProperties();
  const merchantId = p.getProperty('ECPAY_LOGISTICS_MERCHANT_ID');
  const hashKey = p.getProperty('ECPAY_LOGISTICS_HASH_KEY');
  const hashIV = p.getProperty('ECPAY_LOGISTICS_HASH_IV');
  const sender = { name: text_(p.getProperty('ECPAY_SENDER_NAME')), phone: text_(p.getProperty('ECPAY_SENDER_PHONE')) };
  if (!merchantId || !hashKey || !hashIV || !cvsNameOk(sender.name) || !/^09\d{8}$/.test(sender.phone)) return null;
  const returnUrl = p.getProperty('ECPAY_RETURN_URL') || ScriptApp.getService().getUrl();
  return { merchantId, hashKey, hashIV, sender, returnUrl, env: p.getProperty('ECPAY_ENV') === 'prod' ? 'prod' : 'stage' };
}

function md5Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8)
    .map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}
function twNow_() {
  const now = new Date();
  const f = (fmt) => Number(Utilities.formatDate(now, TIME_ZONE, fmt));
  return { y: f('yyyy'), M: f('MM'), d: f('dd'), h: f('HH'), m: f('mm'), s: f('ss') };
}
const rand4_ = () => Utilities.getUuid().replace(/-/g, '').slice(0, 4).toUpperCase();

// 「訂單」分頁某個表頭在第幾欄；沒有這欄就加在最後面（之後別的功能加欄位，也不會寫錯欄）
function colOf_(sheet, header) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const heads = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map((h) => text_(h).split('（')[0].trim());
  const i = heads.indexOf(header);
  if (i >= 0) return i + 1;
  sheet.getRange(1, lastCol + 1).setValue(header);
  return lastCol + 1;
}

function orderAt_(sheet, rowNum) {
  const v = sheet.getRange(rowNum, 1, 1, 15).getValues()[0];
  return {
    orderNo: text_(v[0]), name: text_(v[4]), phone: text_(v[5]), payment: text_(v[8]),
    itemsText: v[9], addonsText: v[10], shipping: v[13], total: Number(v[14]),
    invoice: text_(sheet.getRange(rowNum, colOf_(sheet, '發票')).getValue()),
    shipment: text_(sheet.getRange(rowNum, colOf_(sheet, '物流')).getValue()),
  };
}

// 線上付款成功之後：開發票、建超商寄件單（兩個都會先看欄位，已經做過就不會重做）
function afterPaid_(sheet, rowNum) {
  try { issueInvoice_(sheet, rowNum); } catch (ex) { console.error(ex); }
  try { createShipment_(sheet, rowNum); } catch (ex) { console.error(ex); }
}

// 開發票。「發票」欄是「待開｜…」或「開立失敗…｜…」才開，開好改成「已開立｜發票號碼｜…」。回傳一句給店家看的話
function issueInvoice_(sheet, rowNum) {
  const cfg = invoiceConfig_();
  if (!cfg) return '還沒設定綠界電子發票（指令碼屬性）。';
  const r = orderAt_(sheet, rowNum);
  if (!/^(待開|開立失敗)/.test(r.invoice)) {
    return r.invoice ? `這張訂單的發票是「${r.invoice}」，不用再開。` : '這張訂單沒有發票資料（下單時還沒開電子發票功能）。';
  }
  const choice = r.invoice.split('｜').slice(1).join('｜');
  const col = colOf_(sheet, '發票');
  const fail = (msg) => {
    sheet.getRange(rowNum, col).setValue(safeCell_(`開立失敗（${text_(msg).slice(0, 60)}）｜${choice}`));
    return `發票沒開成：${msg}`;
  };
  const built = buildInvoiceData({
    merchantId: cfg.merchantId,
    relateNumber: `JH${r.orderNo.replace(/\D/g, '')}${rand4_()}`,
    row: { name: r.name, phone: r.phone, invoice: `待開｜${choice}`, total: r.total, items: invoiceItemsFromText(r.itemsText, r.addonsText, r.shipping) },
  });
  if (built.error) return fail(built.error);
  const res = UrlFetchApp.fetch(ECPAY_HOSTS[cfg.env].invoice, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      MerchantID: cfg.merchantId,
      RqHeader: { Timestamp: Math.floor(Date.now() / 1000) },
      Data: ecpayAesEncrypt(JSON.stringify(built.data), cfg.hashKey, cfg.hashIV),
    }),
    muteHttpExceptions: true,
  });
  let body;
  try { body = JSON.parse(res.getContentText()); } catch (ex) { return fail(`綠界回應看不懂（HTTP ${res.getResponseCode()}）`); }
  if (String(body.TransCode) !== '1') return fail(text_(body.TransMsg) || `TransCode ${body.TransCode}`);
  const d = JSON.parse(ecpayAesDecrypt(body.Data, cfg.hashKey, cfg.hashIV));
  if (String(d.RtnCode) !== '1') return fail(text_(d.RtnMsg) || `RtnCode ${d.RtnCode}`);
  sheet.getRange(rowNum, col).setValue(safeCell_(`已開立｜${text_(d.InvoiceNo)}｜隨機碼 ${text_(d.RandomNumber)}｜${text_(d.InvoiceDate)}｜${choice.split('｜')[0]}`));
  return `發票開好了：${text_(d.InvoiceNo)}`;
}

// 建超商寄件單。「物流」欄是「待建立｜代號｜門市代號」或「建立失敗…｜…」才建
function createShipment_(sheet, rowNum) {
  const cfg = logisticsConfig_();
  if (!cfg) return '還沒設定綠界物流（指令碼屬性）。';
  const r = orderAt_(sheet, rowNum);
  const m = r.shipment.match(/^(待建立|建立失敗[^｜]*)｜(UNIMARTC2C|FAMIC2C|HILIFEC2C)｜([0-9A-Za-z]+)$/);
  if (!m) return r.shipment ? `這張訂單的物流是「${r.shipment}」，不用再建。` : '這張訂單不是超商取貨。';
  const cvs = { sub: m[2], id: m[3] };
  const col = colOf_(sheet, '物流');
  const fail = (msg) => {
    sheet.getRange(rowNum, col).setValue(safeCell_(`建立失敗（${text_(msg).slice(0, 60)}）｜${cvs.sub}｜${cvs.id}`));
    return `寄件單沒建成：${msg}`;
  };
  const fields = buildShipmentFields({
    merchantId: cfg.merchantId,
    tradeNo: `JL${r.orderNo.replace(/\D/g, '')}${rand4_()}`,
    now: twNow_(),
    row: r,
    cvs,
    collect: r.payment === CVS_COD,
    sender: cfg.sender,
    returnUrl: cfg.returnUrl,
  });
  fields.CheckMacValue = ecpayCheckMac(fields, cfg.hashKey, cfg.hashIV, md5Hex_);
  const res = UrlFetchApp.fetch(ECPAY_HOSTS[cfg.env].create, { method: 'post', payload: fields, muteHttpExceptions: true });
  const text = res.getContentText();
  const reply = parseShipmentReply(text);
  if (!reply) return fail(text_(text).replace(/^0\|/, '') || `HTTP ${res.getResponseCode()}`);
  sheet.getRange(rowNum, col).setValue(safeCell_(shipmentStatusText(Object.assign({ RtnCode: 300 }, reply, { LogisticsSubType: cvs.sub }), cfg.env)));
  return `寄件單建好了，寄件代碼 ${text_(reply.CVSPaymentNo)} ${text_(reply.CVSValidationNo)}`.trim();
}

// 綠界的物流狀態通知：找「物流」欄有這個綠界物流編號的那一列，改成新狀態
function handleShipmentNotify_(p) {
  try {
    const cfg = logisticsConfig_();
    if (!cfg) return '0|not configured';
    if (ecpayCheckMac(p, cfg.hashKey, cfg.hashIV, md5Hex_) !== text_(p.CheckMacValue).toUpperCase()) return '0|CheckMacValue Error';
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.orders);
      const col = colOf_(sheet, '物流');
      const last = sheet.getLastRow();
      if (last < 2) return '1|OK';
      const vals = sheet.getRange(2, col, last - 1, 1).getValues();
      const key = `綠界物流 ${text_(p.AllPayLogisticsID)}`;
      for (let i = vals.length - 1; i >= 0; i--) {
        if (text_(vals[i][0]).endsWith(key)) {
          sheet.getRange(i + 2, col).setValue(safeCell_(shipmentStatusText(p, cfg.env)));
          break;
        }
      }
      return '1|OK';
    } finally {
      lock.releaseLock();
    }
  } catch (ex) {
    console.error(ex);
    return '0|error';
  }
}

// 試算表選單：對「訂單」分頁目前點選的那一列做事
function menuOnSelectedOrder_(fn) {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  const rowNum = sheet.getActiveRange() ? sheet.getActiveRange().getRow() : 0;
  if (sheet.getName() !== SHEETS.orders || rowNum < 2) {
    ui.alert('請先到「訂單」分頁，點一下要處理的那張訂單（那一列的任一格都可以）。');
    return;
  }
  ui.alert(fn(sheet, rowNum));
}
function menuIssueInvoice() { menuOnSelectedOrder_(issueInvoice_); }
// 沒有記到綠界交易編號的舊單（2026-12-31 以前下的），可以貼綠界付款通知信裡的「訂單編號」（JH 開頭）
function menuCheckPayment() {
  menuOnSelectedOrder_((sheet, rowNum) => {
    const has = text_(sheet.getRange(rowNum, colOf_(sheet, TRADE_NO_HEADER)).getValue());
    if (has) return checkPayment_(sheet, rowNum);
    const ui = SpreadsheetApp.getUi();
    const a = ui.prompt('這張單沒記到綠界交易編號', '請貼上綠界付款通知信裡的訂單編號（JH 開頭）：', ui.ButtonSet.OK_CANCEL);
    if (a.getSelectedButton() !== ui.Button.OK) return '沒有查。';
    return checkPayment_(sheet, rowNum, text_(a.getResponseText()).toUpperCase());
  });
}
function menuCreateShipment() { menuOnSelectedOrder_(createShipment_); }

/* 超商門市地圖。綠界的地圖要用 POST 打開，LINE 裡沒辦法直接 POST 出去，所以：
 * 訂購頁開新視窗到這支程式（GET ?action=cvsmap）→ 這頁一個按鈕把客人送去綠界地圖 →
 * 客人選好門市，綠界把門市資料送回 doPost（cvsMapReply_），先放在快取 →
 * 訂購頁每幾秒問一次（?action=cvsStore）把門市拿回去。 */
const cvsToken_ = (t) => (/^[A-Za-z0-9]{12,19}$/.test(text_(t)) ? text_(t) : '');
const htmlEsc_ = (s) => text_(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function simplePage_(title, bodyHtml) {
  return HtmlService.createHtmlOutput(
    `<div style="font:17px/1.6 sans-serif;padding:24px;max-width:480px;margin:auto;color:#1f3b2c"><h2 style="font-size:20px">${htmlEsc_(title)}</h2>${bodyHtml}</div>`
  ).setTitle(title).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function cvsMapPage_(prm) {
  const cfg = logisticsConfig_();
  const token = cvsToken_(prm.token);
  const sub = text_(prm.sub);
  if (!cfg || !token || !CVS_NAMES[sub]) return simplePage_('沒辦法打開門市地圖', '<p>請關掉這個視窗，回到訂購頁再試一次。</p>');
  const fields = {
    MerchantID: cfg.merchantId,
    MerchantTradeNo: `M${token}`,
    LogisticsType: 'CVS',
    LogisticsSubType: sub,
    IsCollection: prm.cod === 'Y' ? 'Y' : 'N',
    ServerReplyURL: cfg.returnUrl,
    ExtraData: token,
    Device: '1',
  };
  const inputs = Object.keys(fields).map((k) => `<input type="hidden" name="${k}" value="${htmlEsc_(fields[k])}">`).join('');
  return simplePage_(`選擇${CVS_NAMES[sub]}取貨門市`,
    `<form method="post" action="${ECPAY_HOSTS[cfg.env].map}" target="_top">${inputs}` +
    '<button style="font-size:18px;padding:12px 22px;border-radius:10px;border:0;background:#2f5d46;color:#fff">打開門市地圖</button></form>' +
    '<p style="color:#666;font-size:15px">選好門市後，關掉這個視窗回到訂購頁，門市會自動帶入。</p>' +
    (cfg.env === 'stage' ? '<p style="color:#a05a00;font-size:14px">目前是綠界測試環境，地圖上的門市是測試用的。</p>' : ''));
}

function cvsMapReply_(prm) {
  const token = cvsToken_(prm.ExtraData);
  const store = { sub: text_(prm.LogisticsSubType), id: text_(prm.CVSStoreID), name: text_(prm.CVSStoreName).slice(0, 30), address: text_(prm.CVSAddress).slice(0, 80) };
  if (!token || !CVS_NAMES[store.sub] || !/^[0-9A-Za-z]{3,9}$/.test(store.id)) {
    return simplePage_('沒有拿到門市', '<p>請關掉這個視窗，回到訂購頁再選一次。</p>');
  }
  CacheService.getScriptCache().put(`cvs-${token}`, JSON.stringify(store), 1800);
  return simplePage_('門市選好了',
    `<p><b>${htmlEsc_(CVS_NAMES[store.sub])} ${htmlEsc_(store.name)}門市</b><br>${htmlEsc_(store.address)}</p>` +
    '<p>請關掉這個視窗，回到訂購頁，門市會自動帶入。</p>');
}

function cvsStoreLookup_(t) {
  const token = cvsToken_(t);
  const hit = token ? CacheService.getScriptCache().get(`cvs-${token}`) : null;
  return hit ? { ok: true, store: JSON.parse(hit) } : { ok: false };
}
