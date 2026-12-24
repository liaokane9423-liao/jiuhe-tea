/* 究喝茶莊 LIFF 訂購頁
 * 流程：挑茶 → 加入訂單 → 填取貨資料 → 用 liff.sendMessages 以「客人的身分」傳到官方帳號聊天室。
 * 原則：送出沒確定成功就不清空訂單；不在 LINE 聊天室裡打開時，改給「複製／開啟聊天室」退路。
 *
 * 2026-12-10 加了後台（Google 試算表＋Apps Script，程式在 backend/Code.gs）：
 *   - 茶單、加價購、取貨方式、公告改從後台讀，家人改試算表就好，不用改程式。
 *     後台沒設定（config.js 的 BACKEND_URL 空白）或讀不到時，改用網站內建的 products.js 和 config.js，訂購頁不會停擺。
 *   - 在 LINE 裡送出時，先把訂單送到後台：後台用試算表的價格重算、記一列、給訂單編號，聊天室訊息附上編號。
 *     後台記不到（網路、後台壞掉）時照樣把訂單傳到聊天室，訊息裡註明「沒有編號」，店家手動補記。不能因為後台讓客人下不了單。
 *
 * 2026-12-16 加綠界線上付款（付款方式「線上刷卡」「ATM轉帳」）：後台記好訂單後回傳簽好的綠界付款表單，
 *   訂單照樣先傳到聊天室，再讓客人按「前往付款」到綠界付款頁。檢查碼在後台算，網頁上沒有金鑰。
 */
(function () {
  'use strict';

  const CFG = window.SHOP_CONFIG;
  const CART_KEY = 'jiuhe-cart-v1';
  const ADDON_KEY = 'jiuhe-addons-v1';
  const MAX_QTY = CFG.limits.maxQty;
  // sendMessages 只能在這些聊天室情境用；從官方帳號聊天室或圖文選單打開是 utou。
  // 2026-12-09 對過官方文件：只列一對一、群組、多人聊天（utou／group／room），沒有 square_chat（社群），照文件拿掉。
  const SEND_CONTEXTS = ['utou', 'group', 'room'];

  // 商品資料：先放網站內建的，後台讀到了再換（applyCatalog）
  let PRODUCTS = [];
  let BY_ID = new Map();
  let ADDONS = [];
  let ADDON_BY_ID = new Map();
  let PICKUPS = [];
  let ANNOUNCEMENT = '';
  let INVOICE = false; // 後台有設定綠界電子發票 → 表單多問發票要怎麼開

  // 超商取貨（綠界物流）。代號跟 backend/Code.gs 的 CVS_NAMES 一樣
  const CVS_NAMES = { UNIMARTC2C: '7-11', FAMIC2C: '全家', HILIFEC2C: '萊爾富' };
  const CVS_COD = '超商取貨付款';
  const cvsNameOk = (n) => /^[\u3400-\u9fff]{2,5}$/.test(n) || /^[A-Za-z]{4,10}$/.test(n);
  const storeText = (st) => `${CVS_NAMES[st.sub]} ${st.name}門市（${st.id}）${st.address}`;

  const state = {
    cart: [], addons: {}, mode: 'demo', canSend: false, profile: null, initError: '', sending: false, catalogSource: 'local',
    cvsStore: null, // 客人在綠界地圖選好的門市 { sub, id, name, address }（不存到手機裡）
  };

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + n.toLocaleString('zh-TW');
  const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#cccccc');
  // 茶單上的代號（A、B…）放在名字前面：店家看訂單才分得出同名的茶（2026-12-09 的茶單 A、G、V 都叫福壽梨山茶）
  const displayName = (p) => (p.code ? `${p.code} ${p.name}` : p.name);
  const nameHtml = (p) => `${p.code ? `<span class="tea-code">${esc(p.code)}</span>` : ''}${esc(p.name)}${p.star ? '<span class="star">★</span>' : ''}`;
  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('逾時')), ms))]);
  }

  /* ---------- 商品資料（後台或網站內建） ---------- */
  function setProducts(list) {
    PRODUCTS = list;
    BY_ID = new Map(list.map((p) => [p.id, p]));
  }
  function setAddons(list) {
    ADDONS = list;
    ADDON_BY_ID = new Map(list.map((a) => [a.id, a]));
  }
  // config.js 的取貨方式（付款用代號）→ 跟後台一樣的格式（付款直接是文字）
  function localPickups() {
    return CFG.pickupOptions.map((o) => ({
      id: o.id,
      label: o.label,
      needsAddress: !!o.needsAddress,
      payments: o.payments.map((id) => CFG.paymentOptions[id]).filter(Boolean),
      fee: o.needsAddress ? null : 0, // 網站內建的設定沒有運費：宅配一律「另計」
      freeOver: null,
      note: o.note || '',
    }));
  }
  const validProduct = (p) => p && typeof p.id === 'string' && p.name && Array.isArray(p.variants) && p.variants[0] && p.variants[0].price > 0;
  function applyCatalog(c) {
    const products = (c.products || []).filter(validProduct);
    if (!products.length) throw new Error('後台的茶單是空的');
    setProducts(products);
    setAddons((c.addons || []).filter((a) => a && a.id && a.name && a.price >= 0));
    const pickups = (c.pickups || []).filter((k) => k && k.id && k.label && Array.isArray(k.payments) && k.payments.length);
    PICKUPS = pickups.length ? pickups : localPickups();
    PICKUPS.forEach((k) => { if (!CVS_NAMES[k.cvs]) k.cvs = ''; });
    INVOICE = c.invoice === true;
    ANNOUNCEMENT = typeof c.announcement === 'string' ? c.announcement : '';
    if (c.warnings && c.warnings.length) console.warn('[jiuhe] 後台茶單有幾列被跳過：', c.warnings);
  }
  async function loadCatalog() {
    if (!CFG.BACKEND_URL) return;
    try {
      const res = await withTimeout(fetch(`${CFG.BACKEND_URL}?action=catalog`, { cache: 'no-store' }), 8000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const c = await res.json();
      if (!c || !c.ok) throw new Error((c && c.message) || '後台回傳錯誤');
      applyCatalog(c);
      state.catalogSource = 'backend';
    } catch (ex) {
      console.warn('[jiuhe] 讀不到後台的茶單，改用網站內建的', ex);
    }
  }

  /* ---------- 購物車（存在客人自己手機的 localStorage） ---------- */
  function loadCart() {
    let raw;
    try { raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]'); } catch (e) { return []; }
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const it of raw) {
      const p = it && BY_ID.get(it.id);
      if (!p || p.soldOut) continue; // 下架、改了代號、售完 → 拿掉，不要猜
      const v = Number(it.v);
      const qty = Number(it.qty);
      if (!Number.isInteger(v) || !p.variants[v]) continue;
      if (!Number.isInteger(qty) || qty < 1) continue;
      out.push({ id: p.id, v, qty: Math.min(qty, MAX_QTY) }); // 價格不存，一律從目前的茶單算
    }
    return out;
  }
  function saveCart() {
    try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch (e) { /* 無痕模式存不了，不影響這次下單 */ }
  }
  function loadAddons() {
    let raw;
    try { raw = JSON.parse(localStorage.getItem(ADDON_KEY) || '{}'); } catch (e) { return {}; }
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach((id) => {
      const qty = Number(raw[id]);
      if (ADDON_BY_ID.has(id) && Number.isInteger(qty) && qty > 0) out[id] = Math.min(qty, MAX_QTY);
    });
    return out;
  }
  function saveAddons() {
    try { localStorage.setItem(ADDON_KEY, JSON.stringify(state.addons)); } catch (e) { /* 同上 */ }
  }
  function addToCart(id, v, qty) {
    const hit = state.cart.find((it) => it.id === id && it.v === v);
    if (hit) hit.qty = Math.min(hit.qty + qty, MAX_QTY);
    else state.cart.push({ id, v, qty: Math.min(qty, MAX_QTY) });
    saveCart();
    renderCart();
  }
  const lineTotal = (it) => BY_ID.get(it.id).variants[it.v].price * it.qty;
  const cartTotal = () => state.cart.reduce((s, it) => s + lineTotal(it), 0);
  const cartCount = () => state.cart.reduce((s, it) => s + it.qty, 0);
  // 加價購要搭配茶葉：訂單裡沒有茶，加價購就不算
  const addonEntries = () => (state.cart.length ? Object.keys(state.addons).filter((id) => ADDON_BY_ID.has(id) && state.addons[id] > 0) : []);
  const addonTotal = () => addonEntries().reduce((s, id) => s + ADDON_BY_ID.get(id).price * state.addons[id], 0);

  /* ---------- 茶葉列表 ---------- */
  function metaHtml(p) {
    const parts = [];
    if (p.altitude) parts.push(`海拔 <span class="num">${p.altitude.toLocaleString('zh-TW')}</span> m`);
    if (p.ferment) parts.push(`發酵 ${esc(p.ferment)}`);
    if (p.roast) parts.push(esc(p.roast));
    return parts.join(' · ');
  }
  // 茶葉、茶包分兩區，各自依茶湯由淡到濃（茶單的順序就是畫面順序）
  function renderList() {
    // 找不到茶包區 = 手機拿到快取裡的舊 index.html、配上新的 app.js（GitHub Pages 快取 10 分鐘）。
    // 2026-12-09 本機測試頁就遇到過，整頁當掉、連 LIFF 都沒初始化。這時茶包跟茶葉放一起，不要讓頁面壞掉。
    const bagList = $('#bag-list');
    const bags = bagList ? PRODUCTS.filter((p) => p.group === 'bag') : [];
    fillList($('#tea-list'), PRODUCTS.filter((p) => !bags.includes(p)));
    if (bagList) {
      fillList(bagList, bags);
      $('#bag-section').hidden = bags.length === 0;
    }
  }
  function fillList(ul, items) {
    ul.innerHTML = '';
    ul.style.setProperty('--ramp', `linear-gradient(${items.map((p) => safeColor(p.liquor)).join(',')})`);
    items.forEach((p, i) => {
      const li = document.createElement('li');
      const price = p.soldOut
        ? '<span class="soldout-tag">已售完</span>'
        : `<span class="unit">${esc(p.variants[0].label)}</span><span class="num">${money(p.variants[0].price)}</span>`;
      li.innerHTML = `
        <button type="button" class="tea-row${p.soldOut ? ' is-soldout' : ''}" data-id="${esc(p.id)}">
          <span class="bowl" aria-hidden="true"><span class="liquor"></span><span class="badge" hidden></span></span>
          <span class="tea-info">
            <span class="tea-name">${nameHtml(p)}</span>
            <span class="tea-meta">${metaHtml(p)}</span>
          </span>
          <span class="tea-price">${price}</span>
        </button>`;
      const btn = li.firstElementChild;
      btn.style.setProperty('--c', safeColor(p.liquor));
      btn.style.setProperty('--i', Math.min(i, 10)); // 倒茶動畫一碗接一碗；茶有 21 款，後面的不要等太久
      btn.addEventListener('click', () => openTea(p.id));
      ul.appendChild(li);
    });
  }
  function renderNotice() {
    const el = $('#notice');
    if (!el) return; // 舊的 index.html 沒有公告區（同上，快取的關係）
    el.hidden = !ANNOUNCEMENT;
    el.textContent = ANNOUNCEMENT;
  }

  /* ---------- 單一茶葉面板 ---------- */
  function openTea(id) {
    const p = BY_ID.get(id);
    let qty = 1;
    const facts = [p.origin ? esc(p.origin) : '', metaHtml(p)].filter(Boolean).join(' · ');
    const body = $('#tea-sheet-body');
    body.innerHTML = `
      <header class="sheet-head"><span></span><button type="button" class="close" data-close>關閉</button></header>
      <div class="tea-hero">
        <span class="bowl bowl-lg" aria-hidden="true"><span class="liquor"></span></span>
        <div>
          <h2 class="tea-title" id="tea-sheet-title">${nameHtml(p)}</h2>
          ${facts ? `<p class="tea-facts">${facts}</p>` : ''}
        </div>
      </div>
      ${p.desc ? `<p class="tea-desc">${esc(p.desc)}</p>` : ''}
      <fieldset class="field">
        <legend class="field-label">規格</legend>
        <div class="chips">${p.variants.map((x, i) => `
          <label class="chip"><input type="radio" name="variant" value="${i}"${i === 0 ? ' checked' : ''}><span>${esc(x.label)}<em>${money(x.price)}</em></span></label>`).join('')}
        </div>
      </fieldset>
      <div class="add-row">
        <div class="stepper" role="group" aria-label="數量">
          <button type="button" data-step="-1" aria-label="減少一份">−</button>
          <output class="num" id="tea-qty">1</output>
          <button type="button" data-step="1" aria-label="增加一份">＋</button>
        </div>
        <button type="button" class="btn btn-dark" id="add-to-order"></button>
      </div>`;
    body.querySelector('.tea-hero').style.setProperty('--c', safeColor(p.liquor));
    const variant = () => Number(body.querySelector('input[name="variant"]:checked').value);
    const addBtn = $('#add-to-order');
    const refresh = () => {
      $('#tea-qty').textContent = qty;
      addBtn.textContent = p.soldOut ? '已售完' : `加入訂單 · ${money(p.variants[variant()].price * qty)}`;
    };
    addBtn.disabled = !!p.soldOut;
    body.querySelector('.chips').addEventListener('change', refresh);
    body.querySelector('.stepper').addEventListener('click', (e) => {
      const b = e.target.closest('[data-step]');
      if (!b) return;
      qty = Math.max(1, Math.min(MAX_QTY, qty + Number(b.dataset.step)));
      refresh();
    });
    addBtn.addEventListener('click', () => {
      if (p.soldOut) return;
      addToCart(p.id, variant(), qty);
      $('#tea-sheet').close();
    });
    refresh();
    openSheet($('#tea-sheet'));
  }

  /* ---------- 底部訂單列 + 訂單面板 ---------- */
  function renderCart() {
    const count = cartCount();
    const bar = $('#cart-bar');
    bar.classList.toggle('is-visible', count > 0);
    bar.inert = count === 0;
    $('#bar-count').textContent = count ? `${count} 件` : '';
    $('#bar-total').textContent = count ? money(cartTotal() + addonTotal()) : '';
    document.querySelectorAll('.tea-row').forEach((row) => {
      const n = state.cart.filter((it) => it.id === row.dataset.id).reduce((s, it) => s + it.qty, 0);
      const badge = row.querySelector('.badge');
      badge.hidden = n === 0;
      badge.textContent = n ? `×${n}` : '';
    });
    if ($('#order-sheet').open) renderOrderItems();
  }

  function renderOrderItems() {
    const ul = $('#order-items');
    ul.innerHTML = '';
    state.cart.forEach((it, idx) => {
      const p = BY_ID.get(it.id);
      const va = p.variants[it.v];
      const li = document.createElement('li');
      li.className = 'order-item';
      li.style.setProperty('--c', safeColor(p.liquor));
      li.innerHTML = `
        <span class="bowl bowl-sm" aria-hidden="true"><span class="liquor"></span></span>
        <span class="oi-name">${esc(displayName(p))}<small>${esc(va.label)}</small></span>
        <span class="oi-right">
          <span class="num">${money(lineTotal(it))}</span>
          <span class="stepper stepper-sm" role="group" aria-label="${esc(displayName(p))} 數量">
            <button type="button" data-idx="${idx}" data-step="-1" aria-label="減少一份">−</button>
            <output class="num">${it.qty}</output>
            <button type="button" data-idx="${idx}" data-step="1" aria-label="增加一份">＋</button>
          </span>
        </span>`;
      ul.appendChild(li);
    });
    const empty = state.cart.length === 0;
    $('#order-empty').hidden = !empty;
    $('#order-total-row').hidden = empty;
    $('#order-form').hidden = empty;
    renderAddons(empty);
    renderTotals();
  }

  // 加價購：在訂單面板裡加，不在茶葉列表裡（要先挑茶才有意義）
  function renderAddons(cartEmpty) {
    const section = $('#addon-section');
    if (!section) return; // 舊的 index.html（快取）沒有這一區
    section.hidden = cartEmpty || ADDONS.length === 0;
    $('#addon-list').innerHTML = ADDONS.map((a) => {
      const qty = state.addons[a.id] || 0;
      return `
        <li class="addon-item">
          <span class="addon-name">${esc(a.name)}${a.desc ? `<small>${esc(a.desc)}</small>` : ''}</span>
          <span class="oi-right">
            <span class="num">+${money(a.price)}</span>
            <span class="stepper stepper-sm" role="group" aria-label="${esc(a.name)} 數量">
              <button type="button" data-addon="${esc(a.id)}" data-step="-1" aria-label="減少一個"${qty ? '' : ' disabled'}>−</button>
              <output class="num">${qty}</output>
              <button type="button" data-addon="${esc(a.id)}" data-step="1" aria-label="增加一個">＋</button>
            </span>
          </span>
        </li>`;
    }).join('');
  }

  // 金額明細：茶葉、加價購、運費（宅配才有）、總計
  function totalRows(pr) {
    const rows = [['茶葉合計', money(pr.subtotal)]];
    if (pr.addonTotal) rows.push(['加價購', money(pr.addonTotal)]);
    if (pr.needsAddress || pr.cvs) rows.push(['運費', pr.shipping === null ? '另計，等店家回覆' : pr.shipping === 0 ? '免運' : money(pr.shipping)]);
    if (rows.length > 1) rows.push(['總計', money(pr.total) + (pr.needsAddress && pr.shipping === null ? '（不含運費）' : '')]);
    return rows;
  }
  function renderTotals() {
    const box = $('#order-total-row');
    if (!state.cart.length) return;
    const pr = priceLocal({ pickup: currentPickup(), payment: '', name: '', phone: '', address: '', note: '' });
    box.innerHTML = totalRows(pr).map(([k, v], i, all) =>
      `<p class="order-total${i === all.length - 1 ? ' is-final' : ''}"><span>${esc(k)}</span><span class="num">${esc(v)}</span></p>`).join('');
  }

  $('#order-items').addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const it = state.cart[Number(b.dataset.idx)];
    if (!it) return;
    it.qty = Math.min(MAX_QTY, it.qty + Number(b.dataset.step));
    if (it.qty < 1) state.cart.splice(Number(b.dataset.idx), 1); // 減到 0 就移除
    saveCart();
    renderCart();
  });
  if ($('#addon-list')) {
    $('#addon-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-addon]');
      if (!b || !ADDON_BY_ID.has(b.dataset.addon)) return;
      const id = b.dataset.addon;
      const qty = Math.max(0, Math.min(MAX_QTY, (state.addons[id] || 0) + Number(b.dataset.step)));
      if (qty) state.addons[id] = qty;
      else delete state.addons[id];
      saveAddons();
      renderCart();
    });
  }

  $('#open-order').addEventListener('click', () => {
    const nameInput = $('#order-form').elements.namedItem('name');
    if (!nameInput.value && state.profile) nameInput.value = state.profile.displayName.slice(0, 20);
    hideFormError();
    renderOrderItems();
    openSheet($('#order-sheet'));
  });

  /* ---------- 表單 ---------- */
  const form = $('#order-form');
  const currentPickup = () => {
    const v = form.elements.namedItem('pickup');
    return PICKUPS.find((o) => o.id === (v && v.value)) || PICKUPS[0];
  };
  function radios(name, items, checkedId) {
    return items.map((o) => `<label class="chip"><input type="radio" name="${name}" value="${esc(o.id)}"${o.id === checkedId ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('');
  }
  function renderPickups() {
    const prev = form.elements.namedItem('pickup');
    const keep = prev && PICKUPS.some((o) => o.id === prev.value) ? prev.value : PICKUPS[0].id;
    $('#pickup-options').innerHTML = radios('pickup', PICKUPS, keep);
    onPickupChange();
  }
  function onPickupChange() {
    const opt = currentPickup();
    $('#address-field').hidden = !opt.needsAddress;
    // 手機可能還留著舊版的 index.html（沒有這兩塊），找不到就跳過，不能讓整頁壞掉
    if ($('#cvs-field')) $('#cvs-field').hidden = !opt.cvs;
    if (state.cvsStore && state.cvsStore.sub !== opt.cvs) state.cvsStore = null;
    renderCvsStore();
    if ($('#invoice-field')) $('#invoice-field').hidden = !INVOICE;
    $('#pickup-note').hidden = !opt.note;
    $('#pickup-note').textContent = opt.note || '';
    const prev = form.elements.namedItem('payment');
    const keep = prev && opt.payments.includes(prev.value) ? prev.value : opt.payments[0];
    // 付款方式直接用文字當值（後台試算表填的就是文字）
    $('#payment-options').innerHTML = radios('payment', opt.payments.map((label) => ({ id: label, label })), keep);
    if (state.cart.length) renderTotals();
  }
  $('#pickup-options').addEventListener('change', onPickupChange);

  /* ---------- 超商門市（綠界地圖） ----------
   * 綠界的地圖要用 POST 打開，所以先開後台的一個小頁面（它再送客人去綠界地圖）。
   * 客人選好門市，綠界把門市送回後台；這裡每幾秒問後台一次，拿到就填上。 */
  let cvsPoll = null;
  function renderCvsStore() {
    const el = $('#cvs-store');
    if (!el) return;
    const st = state.cvsStore;
    el.textContent = st ? storeText(st) : '還沒選門市';
    el.classList.toggle('is-empty', !st);
    $('#cvs-pick').textContent = st ? '換一間門市' : '選擇取貨門市';
  }
  function stopCvsPoll() {
    if (cvsPoll) clearInterval(cvsPoll.timer);
    document.removeEventListener('visibilitychange', cvsPoll ? cvsPoll.check : null);
    cvsPoll = null;
  }
  if ($('#cvs-pick')) $('#cvs-pick').addEventListener('click', () => {
    const opt = currentPickup();
    if (!opt.cvs || !CFG.BACKEND_URL) return;
    stopCvsPoll();
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
    const pay = form.elements.namedItem('payment');
    const url = `${CFG.BACKEND_URL}?action=cvsmap&sub=${opt.cvs}&token=${token}&cod=${pay && pay.value === CVS_COD ? 'Y' : 'N'}`;
    if (window.liff && state.mode === 'liff' && window.liff.isInClient()) window.liff.openWindow({ url, external: false });
    else window.open(url, '_blank');
    const started = Date.now();
    const check = async () => {
      if (!cvsPoll || cvsPoll.busy) return;
      if (Date.now() - started > 15 * 60 * 1000) { stopCvsPoll(); return; }
      cvsPoll.busy = true;
      try {
        const res = await fetch(`${CFG.BACKEND_URL}?action=cvsStore&token=${token}`, { cache: 'no-store' });
        const j = await res.json();
        const st = j && j.ok && j.store;
        if (st && st.sub === currentPickup().cvs && CVS_NAMES[st.sub] && /^[0-9A-Za-z]{3,9}$/.test(st.id)) {
          state.cvsStore = { sub: st.sub, id: String(st.id), name: String(st.name || '').slice(0, 20), address: String(st.address || '').slice(0, 60) };
          stopCvsPoll();
          renderCvsStore();
          hideFormError();
          return;
        }
      } catch (ex) { /* 網路斷一下沒關係，下次再問 */ }
      if (cvsPoll) cvsPoll.busy = false;
    };
    cvsPoll = { timer: setInterval(check, 3000), check, busy: false };
    document.addEventListener('visibilitychange', check);
  });

  /* ---------- 電子發票 ---------- */
  function onInvoiceChange() {
    const t = form.elements.namedItem('invoiceType');
    const type = t ? t.value : 'member';
    $('#invoice-carrier').hidden = type !== 'mobile';
    $('#invoice-taxid').hidden = type !== 'company';
    $('#invoice-title').hidden = type !== 'company';
  }
  if ($('#invoice-options')) $('#invoice-options').addEventListener('change', onInvoiceChange);
  function readInvoice() {
    if (!INVOICE || !form.elements.namedItem('invoiceType')) return null;
    const f = form.elements;
    const type = f.namedItem('invoiceType').value || 'member';
    if (type === 'mobile') return { type, carrier: f.namedItem('carrier').value.trim().toUpperCase() };
    if (type === 'company') return { type, taxId: f.namedItem('taxId').value.trim(), title: f.namedItem('taxTitle').value.trim().slice(0, 60) };
    return { type };
  }
  // 給客人和店家看的發票文字（後台記的是「待開｜…」，前面那段拿掉）
  function invoiceText(inv) {
    if (!inv) return '';
    if (typeof inv === 'string') return inv.replace(/^待開｜/, '');
    if (inv.type === 'mobile') return `手機條碼｜${inv.carrier}`;
    if (inv.type === 'company') return `統編｜${inv.taxId}｜${inv.title}`;
    return '會員載具';
  }

  function readForm() {
    const f = form.elements;
    const pay = f.namedItem('payment');
    return {
      name: f.namedItem('name').value.trim(),
      phone: f.namedItem('phone').value.replace(/[\s()-]/g, ''),
      pickup: currentPickup(),
      address: f.namedItem('address').value.trim().slice(0, CFG.limits.addressMax),
      payment: pay ? pay.value : '',
      note: f.namedItem('note').value.trim().slice(0, CFG.limits.noteMax),
      cvsStore: currentPickup().cvs ? state.cvsStore : null,
      invoice: readInvoice(),
    };
  }
  function validate(d) {
    if (!state.cart.length) return { msg: '訂單裡還沒有茶葉。' };
    if (!d.name) return { msg: '請填姓名。', field: 'name' };
    // 手機 09xxxxxxxx（10 碼）或含區碼市話（9–10 碼）
    if (!/^0\d{8,9}$/.test(d.phone)) return { msg: '電話格式不對，請填含區碼的數字，例如 0912345678。', field: 'phone' };
    if (d.pickup.needsAddress && d.address.length < 6) return { msg: '宅配要填完整的寄送地址。', field: 'address' };
    if (!d.pickup.payments.includes(d.payment)) return { msg: '請選付款方式。' };
    if (d.pickup.cvs) {
      if (!cvsNameOk(d.name)) return { msg: '超商取貨要填取貨人的真實姓名（中文 2 到 5 個字，或英文 4 到 10 個字母，不要有空白），取貨時要對證件。', field: 'name' };
      if (!/^09\d{8}$/.test(d.phone)) return { msg: '超商取貨要填手機號碼（09 開頭 10 碼），到貨時超商會傳簡訊。', field: 'phone' };
      if (!d.cvsStore) return { msg: '請按「選擇取貨門市」選一間門市。' };
    }
    if (d.invoice && d.invoice.type === 'mobile' && !/^\/[0-9A-Z+\-.]{7}$/.test(d.invoice.carrier)) return { msg: '手機條碼是 / 開頭加 7 個英數字，例如 /ABC1234。', field: 'carrier' };
    if (d.invoice && d.invoice.type === 'company') {
      if (!/^\d{8}$/.test(d.invoice.taxId)) return { msg: '統一編號是 8 碼數字。', field: 'taxId' };
      if (!d.invoice.title) return { msg: '要打統編的話，請填公司抬頭。', field: 'taxTitle' };
    }
    return null;
  }
  function showFormError(err) {
    const box = $('#form-error');
    box.textContent = err.msg;
    box.hidden = false;
    if (err.field) form.elements.namedItem(err.field).focus();
  }
  const hideFormError = () => { $('#form-error').hidden = true; };

  // 在客人手機上先算一次金額（畫面和沒接後台時用）。算法跟 backend/Code.gs 的 priceOrder 一樣，
  // 改其中一邊要兩邊一起改。有接後台時，聊天室訊息用的是後台算的金額。
  function priceLocal(d) {
    const lines = state.cart.map((it) => {
      const p = BY_ID.get(it.id);
      const v = p.variants[it.v];
      return { id: p.id, name: displayName(p), label: v.label, qty: it.qty, price: v.price, amount: v.price * it.qty };
    });
    const addonLines = addonEntries().map((id) => {
      const a = ADDON_BY_ID.get(id);
      return { id, name: a.name, qty: state.addons[id], price: a.price, amount: a.price * state.addons[id] };
    });
    const subtotal = lines.reduce((s, l) => s + l.amount, 0);
    const addons = addonLines.reduce((s, l) => s + l.amount, 0);
    const k = d.pickup;
    let shipping = null;
    if (k.fee !== null) shipping = k.freeOver !== null && subtotal + addons >= k.freeOver ? 0 : k.fee;
    return {
      ok: true, lines, addonLines, subtotal, addonTotal: addons, shipping, total: subtotal + addons + (shipping || 0),
      pickup: k.label, needsAddress: k.needsAddress, payment: d.payment, name: d.name, phone: d.phone,
      address: k.cvs && d.cvsStore ? storeText(d.cvsStore) : k.needsAddress ? d.address : '', note: d.note,
      cvs: k.cvs && d.cvsStore ? d.cvsStore : null, invoice: d.invoice || null,
    };
  }

  // meta.orderNo：後台給的訂單編號；meta.unrecorded：在 LINE 裡送出、但後台沒記到
  function buildOrderText(pr, meta) {
    const m = meta || {};
    const lines = [`【${CFG.shopName} 線上訂單】`];
    if (m.orderNo) lines.push(`訂單編號：${m.orderNo}`);
    lines.push(`姓名：${pr.name}`, `電話：${pr.phone}`, `取貨：${pr.pickup}`);
    if (pr.needsAddress) lines.push(`地址：${pr.address}`);
    if (pr.cvs) lines.push(`門市：${pr.address}`);
    lines.push(`付款：${pr.payment}`);
    if (pr.invoice) lines.push(`發票：${invoiceText(pr.invoice)}`);
    lines.push('────────');
    pr.lines.forEach((l) => lines.push(`${l.name} ${l.label} ×${l.qty}　${money(l.amount)}`));
    if (pr.addonLines.length) {
      lines.push('（加價購）');
      pr.addonLines.forEach((l) => lines.push(`${l.name} ×${l.qty}　${money(l.amount)}`));
    }
    lines.push('────────');
    totalRows(pr).forEach(([k, v]) => lines.push(`${k}：${v}`));
    if (pr.note) lines.push(`備註：${pr.note}`);
    if (m.unrecorded) lines.push('（這張訂單沒有拿到編號，店家會手動登記）');
    if (m.ecpay) lines.push('（線上付款：送出後在綠界付款頁付款）');
    else if (ONLINE_PAYMENTS.includes(pr.payment)) lines.push('（線上付款沒有開成，店家會在聊天室跟你確認怎麼付款）');
    return lines.join('\n');
  }

  /* ---------- 訂單卡片（Flex Message） ----------
   * 2026-12-09 Kane 實測後覺得訂單只有文字太陽春，改成送兩則：先文字、再卡片。
   * 文字不能拿掉：LIFF 官方文件寫 liff.sendMessages() 送 Flex／範本訊息時 LINE 不會發 webhook（文字會），
   * 店家後台怎麼顯示客人傳來的卡片也查不到說明。文字是訂單正本：店家一定看得到、能複製電話地址。
   * 卡片只負責好看：文字送成功就算下單成功；卡片做不出來或被 LINE 退件只記 log，不能讓客人以為沒下單。
   * 兩則分兩次 sendMessages 送（不是一次傳兩則），卡片格式出錯才不會連文字一起被退件。
   * 顏色照抄 css/style.css 的 :root，改配色兩邊都要改。
   */
  const CARD_COLOR = { leaf: '#1F2A1C', stem: '#5B6655', rule: '#D3D9CF', table: '#EDF0EB', bowl: '#FFFFFF' };
  const fText = (text, opt) => Object.assign({ type: 'text', text: String(text), color: CARD_COLOR.leaf }, opt);
  const fBox = (layout, contents, opt) => Object.assign({ type: 'box', layout, contents }, opt);
  // 白瓷碗：白底細邊的圓，裡面盛茶湯色（跟網頁列表的碗同一個意思）
  const fBowl = (liquor) => fBox('vertical', [fBox('vertical', [], { flex: 1, cornerRadius: '5px', backgroundColor: safeColor(liquor) })], {
    flex: 0, width: '18px', height: '18px', cornerRadius: '9px', paddingAll: '3px',
    backgroundColor: CARD_COLOR.bowl, borderColor: CARD_COLOR.rule, borderWidth: '1px',
  });
  const fInfo = (label, value) => fBox('baseline', [
    fText(label, { flex: 0, size: 'sm', color: CARD_COLOR.stem }),
    fText(value, { flex: 1, size: 'sm', wrap: true }),
  ], { spacing: 'lg' });
  const liquorOf = (id) => (BY_ID.get(id) ? BY_ID.get(id).liquor : '#cccccc');

  function buildOrderCard(pr, meta) {
    const m = meta || {};
    const items = pr.lines.map((l) => fBox('horizontal', [
      fBowl(liquorOf(l.id)),
      fBox('vertical', [
        fText(l.name, { weight: 'bold', wrap: true }),
        fText(`${l.label} ×${l.qty}`, { size: 'xs', color: CARD_COLOR.stem }),
      ], { flex: 1 }),
      fText(money(l.amount), { flex: 0, align: 'end' }),
    ], { spacing: 'md', alignItems: 'center' }));
    const addons = pr.addonLines.map((l) => fBox('horizontal', [
      fText(`＋ ${l.name} ×${l.qty}`, { flex: 1, size: 'sm', color: CARD_COLOR.stem, wrap: true }),
      fText(money(l.amount), { flex: 0, size: 'sm', align: 'end' }),
    ], { spacing: 'md' }));
    // 這張訂單的茶湯色：一款一段、寬度照數量，呼應網頁列表左邊那條茶湯色線
    const strip = fBox('horizontal', pr.lines.map((l) => fBox('vertical', [], {
      flex: l.qty, backgroundColor: safeColor(liquorOf(l.id)),
    })), { height: '6px', cornerRadius: '3px', margin: 'md' });
    const rows = totalRows(pr);
    const totals = rows.map(([k, v], i) => {
      const last = i === rows.length - 1;
      return fBox('horizontal', [
        fText(k, { flex: 1, size: 'sm', color: CARD_COLOR.stem }),
        fText(v, last ? { flex: 0, size: 'xl', weight: 'bold' } : { flex: 0, size: 'sm' }),
      ], { alignItems: 'center' });
    });
    const info = [fInfo('姓名', pr.name), fInfo('電話', pr.phone), fInfo('取貨', pr.pickup)];
    if (pr.needsAddress) info.push(fInfo('地址', pr.address));
    if (pr.cvs) info.push(fInfo('門市', pr.address));
    info.push(fInfo('付款', pr.payment));
    if (pr.invoice) info.push(fInfo('發票', invoiceText(pr.invoice)));
    if (pr.note) info.push(fInfo('備註', pr.note));
    const body = [
      fBox('baseline', [
        fText(CFG.shopName, { flex: 1, size: 'lg', weight: 'bold' }),
        fText(m.orderNo ? `No. ${m.orderNo}` : '線上訂單', { flex: 0, size: 'xs', color: CARD_COLOR.stem }),
      ]),
      strip,
      ...items,
      ...addons,
      { type: 'separator', color: CARD_COLOR.rule },
      fBox('vertical', totals, { spacing: 'xs' }),
      fBox('vertical', info, { spacing: 'sm', paddingAll: '12px', cornerRadius: '8px', backgroundColor: CARD_COLOR.table }),
    ];
    return {
      type: 'flex',
      // 通知和聊天列表只顯示這行
      altText: `${CFG.shopName}訂單${m.orderNo ? ` ${m.orderNo}` : ''}：${pr.name}，${pr.lines.reduce((s, l) => s + l.qty, 0)} 件，${money(pr.total)}`,
      contents: { type: 'bubble', body: fBox('vertical', body, { spacing: 'lg', paddingAll: '20px' }) },
    };
  }
  function tryBuildOrderCard(pr, meta) {
    try { return buildOrderCard(pr, meta); } catch (ex) { console.warn('[jiuhe] 訂單卡片做不出來，只送文字', ex); return null; }
  }
  async function sendOrderCard(card) {
    if (!card) return;
    try {
      // 最多等 8 秒：這時訂單已經送到了，不要讓客人一直卡在「傳送中」
      await withTimeout(window.liff.sendMessages([card]), 8000);
    } catch (ex) {
      console.warn('[jiuhe] 訂單卡片沒送出（文字訂單已經送到，不影響）', ex);
    }
  }

  /* ---------- 後台記訂單 ---------- */
  // 同一張訂單每次送出都要用同一個 requestId，後台靠它認出「重送」，回傳原本那張、不再記一次。
  // 2026-12-24 以前每按一次送出就換一個新的：後台記好了、LINE 那步卻失敗，客人再按一次，試算表就多一張一樣的訂單。
  // 訂單內容改過、或已經傳送成功（done）→ 下一張用新的。只放在記憶體，不存到手機裡。
  function createRequestIds(newId) {
    let last = null; // { key, id }
    return {
      forOrder(order) {
        const key = JSON.stringify(order);
        if (!last || last.key !== key) last = { key, id: newId() };
        return last.id;
      },
      done() { last = null; },
    };
  } // createRequestIds 結束（tests/request-id.test.js 會單獨拿這個函式來測）
  const requestIds = createRequestIds(() => `${Date.now().toString(36)}-${
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('')}`);

  // 回傳後台的結果；網路壞掉、拿不到 LINE 身分時回傳 { ok: false, code }，交給呼叫的人決定怎麼辦
  async function recordOrder(d) {
    let idToken = null;
    try { idToken = window.liff.getIDToken(); } catch (ex) { /* 沒開 openid 權限時拿不到 */ }
    if (!idToken) return { ok: false, code: 'NO_TOKEN' };
    const order = {
      items: state.cart.map((it) => ({ id: it.id, v: it.v, qty: it.qty })),
      addons: addonEntries().map((id) => ({ id, qty: state.addons[id] })),
      name: d.name, phone: d.phone, pickup: d.pickup.id, address: d.address, payment: d.payment, note: d.note,
    };
    if (d.cvsStore) order.cvsStore = d.cvsStore;
    if (d.invoice) order.invoice = d.invoice;
    const body = { action: 'order', requestId: requestIds.forOrder(order), idToken, ...order };
    try {
      // 不設 Content-Type（預設 text/plain）：瀏覽器才不會先送 CORS 預檢，Apps Script 不處理預檢
      const res = await withTimeout(fetch(CFG.BACKEND_URL, { method: 'POST', body: JSON.stringify(body) }), 15000);
      const j = await res.json();
      return j && typeof j === 'object' ? j : { ok: false, code: 'SERVER' };
    } catch (ex) {
      console.warn('[jiuhe] 訂單送不到後台', ex);
      return { ok: false, code: 'NETWORK' };
    }
  }
  // 後台說「這張單有問題」（售完、下架、資料不對）→ 不送出，讓客人改。其他失敗（網路、身分）→ 照樣送出
  // RATE：同一個 LINE 帳號 10 分鐘內送出太多張（2026-12-24 加，防灌單）
  const BLOCKING = ['SOLD_OUT', 'NOT_FOUND', 'INVALID', 'RATE'];

  async function refreshAfterReject(soldOutId) {
    await loadCatalog();
    state.cart = state.cart.filter((it) => it.id !== soldOutId && BY_ID.has(it.id) && !BY_ID.get(it.id).soldOut && BY_ID.get(it.id).variants[it.v]);
    saveCart();
    renderList();
    renderPickups();
    renderCart();
    renderOrderItems();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.sending) return; // 防連點重複下單
    hideFormError();
    const d = readForm();
    const err = validate(d);
    if (err) { showFormError(err); return; }

    // 鎖一定要在任何 await 之前上。2026-12-08 實測：原本鎖在 await ready 之後，
    // 連點兩下時兩次都在等待的空檔溜過去，訂單送了兩次。不要再改回去。
    state.sending = true;
    const btn = $('#submit-order');
    btn.disabled = true;
    btn.textContent = '傳送中…';
    let text = '';
    try {
      await ready; // LIFF 和茶單還在載入就等，不要用還沒確定的狀態決定怎麼送
      let priced = priceLocal(d);
      text = buildOrderText(priced);
      if (state.mode === 'demo') { showResult('preview', text); return; }
      if (!state.canSend) { showResult('fallback', text); return; }

      const meta = {};
      if (CFG.BACKEND_URL) {
        btn.textContent = '記錄訂單中…';
        const r = await recordOrder(d);
        if (r.ok && r.orderNo && Array.isArray(r.lines)) {
          priced = r; // 用後台算的金額（試算表的價格）
          meta.orderNo = r.orderNo;
          if (validEcpay(r.ecpay)) meta.ecpay = r.ecpay;
        } else if (BLOCKING.includes(r.code)) {
          await refreshAfterReject(r.code === 'SOLD_OUT' ? r.id : null);
          showFormError({ msg: r.message || '訂單有變動，請確認後再送出。' });
          return;
        } else {
          meta.unrecorded = true;
          console.warn('[jiuhe] 後台沒記到這張訂單，照樣傳到聊天室', r);
        }
        btn.textContent = '傳送中…';
      }
      text = buildOrderText(priced, meta);
      const card = tryBuildOrderCard(priced, meta);
      await window.liff.sendMessages([{ type: 'text', text }]);
      // 文字那則 resolve 才算下單成功，這時才清空；失敗就保留，客人不用重挑
      requestIds.done();
      state.cart = [];
      state.addons = {};
      saveCart();
      saveAddons();
      renderCart();
      form.elements.namedItem('note').value = '';
      await sendOrderCard(card); // 卡片失敗不會丟錯（見 sendOrderCard），一定會走到「已傳送」
      if (meta.ecpay) showResult('pay', text, null, meta.orderNo, meta.ecpay);
      else showResult('sent', text, null, meta.orderNo);
    } catch (ex) {
      console.error('[jiuhe] 送出失敗', ex);
      showResult('failed', text, ex);
    } finally {
      state.sending = false;
      btn.disabled = false;
      btn.textContent = '用 LINE 傳送訂單';
    }
  });

  /* ---------- 綠界付款 ---------- */
  // 跟 backend/Code.gs 的 ONLINE_PAYMENTS 一樣：試算表付款方式填這兩個字就走綠界
  const ONLINE_PAYMENTS = ['線上刷卡', 'ATM轉帳'];
  const ECPAY_ACTIONS = [
    'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5', // 測試環境
    'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
  ];
  // 只接受綠界的網址、欄位是字串；後台回傳怪東西就不送客人去付款（訂單已經在聊天室，店家會處理）
  function validEcpay(p) {
    return !!(p && ECPAY_ACTIONS.includes(p.action) && p.fields && typeof p.fields.CheckMacValue === 'string' &&
      Object.keys(p.fields).every((k) => /^\w+$/.test(k) && typeof p.fields[k] === 'string'));
  }
  // 綠界規定要由瀏覽器用表單 POST 過去
  function goPay(p) {
    const f = document.createElement('form');
    f.method = 'POST';
    f.action = p.action;
    Object.keys(p.fields).forEach((k) => {
      const i = document.createElement('input');
      i.type = 'hidden';
      i.name = k;
      i.value = p.fields[k];
      f.appendChild(i);
    });
    document.body.appendChild(f);
    f.submit();
  }

  /* ---------- 結果面板 ---------- */
  function showResult(kind, text, ex, orderNo, ecpay) {
    const copy = {
      pay: ['訂單已傳送，請付款', `${orderNo ? `訂單編號 ${esc(orderNo)}。` : ''}按下面的按鈕到綠界付款，付完款店家這邊會自動看到。` +
        (ecpay && ecpay.action.indexOf('payment-stage') >= 0 ? '<br><b>（測試中：這是綠界的測試環境，不會真的扣款）</b>' : '')],
      sent: ['訂單已傳送', `${orderNo ? `訂單編號 ${esc(orderNo)}。` : ''}店家會在聊天室回覆確認金額和取貨時間。`],
      preview: ['訂單預覽', '預覽模式：還沒設定 LIFF ID，這份訂單不會送出。下面是店家會收到的訊息。'],
      fallback: ['改用聊天室傳送', '這個網頁不是從店家的 LINE 聊天室打開的，沒辦法直接送出。請把下面的內容傳到究喝茶莊的聊天室。'],
      failed: ['訂單沒有送出', `LINE 回傳錯誤（${esc((ex && (ex.code || ex.message)) || '未知')}）。訂單還在，可以把下面的內容自己傳到聊天室。`],
    }[kind];
    $('#result-title').textContent = copy[0];
    $('#result-msg').innerHTML = copy[1];
    const ta = $('#result-text');
    ta.value = text;
    ta.hidden = kind === 'sent' || kind === 'pay';
    const actions = $('#result-actions');
    actions.innerHTML = '';
    const add = (html) => { actions.insertAdjacentHTML('beforeend', html); return actions.lastElementChild; };

    if (kind === 'pay') {
      add('<button type="button" class="btn btn-dark">前往綠界付款</button>').addEventListener('click', (e) => {
        e.currentTarget.disabled = true;
        e.currentTarget.textContent = '前往付款頁…';
        goPay(ecpay);
      });
    } else if (kind === 'sent') {
      if (window.liff && state.mode === 'liff' && window.liff.isInClient()) {
        add('<button type="button" class="btn btn-dark">回到聊天室</button>').addEventListener('click', () => window.liff.closeWindow());
      }
    } else if (kind === 'fallback' || kind === 'failed') {
      const b = add('<button type="button" class="btn btn-dark">複製訂單內容</button>');
      b.addEventListener('click', () => copyText(text, ta, b));
      if (/^@[\w.-]+$/.test(CFG.OA_BASIC_ID)) {
        const a = add('<a class="btn btn-line" target="_blank" rel="noopener">開啟聊天室並帶入訂單</a>');
        a.href = `https://line.me/R/oaMessage/${CFG.OA_BASIC_ID}/?${encodeURIComponent(text)}`;
      }
    }
    if ($('#order-sheet').open) $('#order-sheet').close();
    openSheet($('#result-sheet'));
  }
  async function copyText(text, ta, btn) {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = '已複製';
    } catch (e) {
      // LINE 內建瀏覽器有時不給剪貼簿權限 → 改成選取文字讓客人長按複製
      ta.hidden = false;
      ta.focus();
      ta.select();
      btn.textContent = '已選取，請長按複製';
    }
  }

  /* ---------- 面板開關 ---------- */
  function openSheet(d) {
    if (!d.open) d.showModal();
    document.body.classList.add('sheet-open');
  }
  document.querySelectorAll('dialog.sheet').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target === d || e.target.closest('[data-close]')) d.close(); // 點背景或「關閉」
    });
    d.addEventListener('close', () => {
      if (!document.querySelector('dialog[open]')) document.body.classList.remove('sheet-open');
    });
  });

  /* ---------- LIFF 初始化 ---------- */
  async function initLiff() {
    if (!CFG.LIFF_ID) { state.mode = 'demo'; return; }
    if (!window.liff) { state.mode = 'error'; state.initError = 'LINE SDK 沒有載入'; return; }
    // 只在 LINE 的 LIFF 瀏覽器裡初始化。2026-12-09 查官方文件：isInClient() 可以在 init 之前呼叫，
    // 一般瀏覽器和 LINE 內建瀏覽器（在聊天室點一般網址打開的）都回 false。
    // 為什麼 LINE 外不初始化、不登入：原本 init 帶 withLoginOnExternalBrowser: true，LINE 外打開會被強制導去 LINE 登入，
    // channel 還在 Developing 時，非管理員（例如老闆）會卡在登入失敗。就算公開了，LINE 外登入也只多拿到名字，
    // sendMessages 照樣不能用（只能在 LIFF 瀏覽器），所以直接走複製／開啟聊天室。不要再把強制登入加回去。
    if (!window.liff.isInClient()) { state.mode = 'outside'; return; }
    try {
      // LIFF 瀏覽器裡 init 會自動登入（官方文件：liff.login() 在 LIFF 瀏覽器不能用，init 時會自動執行）
      await withTimeout(window.liff.init({ liffId: CFG.LIFF_ID }), 10000);
    } catch (ex) {
      console.error('[jiuhe] liff.init 失敗', ex);
      state.mode = 'error';
      state.initError = (ex && ex.message) || '初始化失敗';
      return;
    }
    state.mode = 'liff';
    const ctx = window.liff.getContext();
    state.canSend = window.liff.isInClient() && !!ctx && SEND_CONTEXTS.includes(ctx.type);
    if (window.liff.isLoggedIn()) {
      try { state.profile = await window.liff.getProfile(); } catch (ex) { console.warn('[jiuhe] 拿不到 LINE 名字，略過預填', ex); }
    }
  }
  function renderModeNote() {
    const note = {
      demo: '預覽模式：還沒接上 LINE，送出只會顯示訊息內容。',
      outside: '不是從 LINE 聊天室打開的，送出時會改用複製。',
      error: `沒有連上 LINE（${state.initError}），送出時會改用複製。`,
      liff: state.canSend ? '' : '不是從 LINE 聊天室打開的，送出時會改用複製。',
    }[state.mode];
    $('#mode-note').hidden = !note;
    $('#mode-note').textContent = note || '';
  }

  /* ---------- 啟動 ---------- */
  $('#tagline').textContent = CFG.tagline;
  $('#shop-address').textContent = CFG.address;
  $('#shop-phone').textContent = CFG.phone;
  $('#shop-phone').href = 'tel:' + CFG.phone.replace(/\D/g, '');
  $('#sample-note').hidden = !window.SAMPLE_DATA;
  setProducts(window.PRODUCTS || []);
  setAddons([]);
  PICKUPS = localPickups();
  if (CFG.BACKEND_URL) $('#tea-list').innerHTML = '<li class="list-loading">茶單載入中…</li>';
  const catalogReady = loadCatalog().then(() => {
    state.cart = loadCart();
    state.addons = loadAddons();
    renderNotice();
    renderList();
    renderPickups();
    renderCart();
  });
  const liffReady = initLiff().catch((ex) => { state.mode = 'error'; state.initError = String(ex); }).finally(renderModeNote);
  const ready = Promise.all([catalogReady, liffReady]);
})();
