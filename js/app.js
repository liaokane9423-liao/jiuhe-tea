/* 究喝茶莊 LIFF 訂購頁
 * 流程：挑茶 → 加入訂單 → 填取貨資料 → 用 liff.sendMessages 以「客人的身分」傳到官方帳號聊天室。
 * 原則：送出沒確定成功就不清空訂單；不在 LINE 聊天室裡打開時，改給「複製／開啟聊天室」退路。
 */
(function () {
  'use strict';

  const CFG = window.SHOP_CONFIG;
  const PRODUCTS = window.PRODUCTS || [];
  const BY_ID = new Map(PRODUCTS.map((p) => [p.id, p]));
  const CART_KEY = 'jiuhe-cart-v1';
  const MAX_QTY = CFG.limits.maxQty;
  // sendMessages 只能在這些聊天室情境用；從官方帳號聊天室或圖文選單打開是 utou。
  // 2026-12-09 對過官方文件：只列一對一、群組、多人聊天（utou／group／room），沒有 square_chat（社群），照文件拿掉。
  const SEND_CONTEXTS = ['utou', 'group', 'room'];

  const state = { cart: loadCart(), mode: 'demo', canSend: false, profile: null, initError: '', sending: false };

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + n.toLocaleString('zh-TW');
  const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#cccccc');
  // 茶單上的代號（A、B…）放在名字前面：店家看訂單才分得出同名的茶（2026-12-09 的茶單 A、G、V 都叫福壽梨山茶）
  const displayName = (p) => (p.code ? `${p.code} ${p.name}` : p.name);
  const nameHtml = (p) => `${p.code ? `<span class="tea-code">${esc(p.code)}</span>` : ''}${esc(p.name)}${p.star ? '<span class="star">★</span>' : ''}`;

  /* ---------- 購物車（存在客人自己手機的 localStorage） ---------- */
  function loadCart() {
    let raw;
    try { raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]'); } catch (e) { return []; }
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const it of raw) {
      const p = it && BY_ID.get(it.id);
      if (!p) continue; // 商品下架或改了 id → 丟掉，不要猜
      const v = Number(it.v);
      const qty = Number(it.qty);
      if (!Number.isInteger(v) || !p.variants[v]) continue;
      if (!Number.isInteger(qty) || qty < 1) continue;
      out.push({ id: p.id, v, qty: Math.min(qty, MAX_QTY) }); // 價格不存，一律從 products.js 算
    }
    return out;
  }
  function saveCart() {
    try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch (e) { /* 無痕模式存不了，不影響這次下單 */ }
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

  /* ---------- 茶葉列表 ---------- */
  function metaHtml(p) {
    const parts = [];
    if (p.altitude) parts.push(`海拔 <span class="num">${p.altitude.toLocaleString('zh-TW')}</span> m`);
    if (p.ferment) parts.push(`發酵 ${esc(p.ferment)}`);
    if (p.roast) parts.push(esc(p.roast));
    return parts.join(' · ');
  }
  // 茶葉、茶包分兩區，各自依茶湯由淡到濃（products.js 的順序就是畫面順序）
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
      li.innerHTML = `
        <button type="button" class="tea-row" data-id="${esc(p.id)}">
          <span class="bowl" aria-hidden="true"><span class="liquor"></span><span class="badge" hidden></span></span>
          <span class="tea-info">
            <span class="tea-name">${nameHtml(p)}</span>
            <span class="tea-meta">${metaHtml(p)}</span>
          </span>
          <span class="tea-price"><span class="unit">${esc(p.variants[0].label)}</span><span class="num">${money(p.variants[0].price)}</span></span>
        </button>`;
      const btn = li.firstElementChild;
      btn.style.setProperty('--c', safeColor(p.liquor));
      btn.style.setProperty('--i', Math.min(i, 10)); // 倒茶動畫一碗接一碗；茶有 21 款，後面的不要等太久
      btn.addEventListener('click', () => openTea(p.id));
      ul.appendChild(li);
    });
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
    const refresh = () => {
      $('#tea-qty').textContent = qty;
      $('#add-to-order').textContent = `加入訂單 · ${money(p.variants[variant()].price * qty)}`;
    };
    body.querySelector('.chips').addEventListener('change', refresh);
    body.querySelector('.stepper').addEventListener('click', (e) => {
      const b = e.target.closest('[data-step]');
      if (!b) return;
      qty = Math.max(1, Math.min(MAX_QTY, qty + Number(b.dataset.step)));
      refresh();
    });
    $('#add-to-order').addEventListener('click', () => {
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
    $('#bar-total').textContent = count ? money(cartTotal()) : '';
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
    $('#order-total').textContent = money(cartTotal());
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
    return CFG.pickupOptions.find((o) => o.id === (v && v.value)) || CFG.pickupOptions[0];
  };
  function radios(name, items, checkedId) {
    return items.map((o) => `<label class="chip"><input type="radio" name="${name}" value="${esc(o.id)}"${o.id === checkedId ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('');
  }
  function onPickupChange() {
    const opt = currentPickup();
    $('#address-field').hidden = !opt.needsAddress;
    $('#pickup-note').hidden = !opt.note;
    $('#pickup-note').textContent = opt.note || '';
    const prev = form.elements.namedItem('payment');
    const keep = prev && opt.payments.includes(prev.value) ? prev.value : opt.payments[0];
    $('#payment-options').innerHTML = radios('payment', opt.payments.map((id) => ({ id, label: CFG.paymentOptions[id] })), keep);
  }
  $('#pickup-options').innerHTML = radios('pickup', CFG.pickupOptions, CFG.pickupOptions[0].id);
  $('#pickup-options').addEventListener('change', onPickupChange);
  onPickupChange();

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
    };
  }
  function validate(d) {
    if (!state.cart.length) return { msg: '訂單裡還沒有茶葉。' };
    if (!d.name) return { msg: '請填姓名。', field: 'name' };
    // 手機 09xxxxxxxx（10 碼）或含區碼市話（9–10 碼）
    if (!/^0\d{8,9}$/.test(d.phone)) return { msg: '電話格式不對，請填含區碼的數字，例如 0912345678。', field: 'phone' };
    if (d.pickup.needsAddress && d.address.length < 6) return { msg: '宅配要填完整的寄送地址。', field: 'address' };
    if (!CFG.paymentOptions[d.payment]) return { msg: '請選付款方式。' };
    return null;
  }
  function showFormError(err) {
    const box = $('#form-error');
    box.textContent = err.msg;
    box.hidden = false;
    if (err.field) form.elements.namedItem(err.field).focus();
  }
  const hideFormError = () => { $('#form-error').hidden = true; };

  function buildOrderText(d) {
    const lines = [`【${CFG.shopName} 線上訂單】`, `姓名：${d.name}`, `電話：${d.phone}`, `取貨：${d.pickup.label}`];
    if (d.pickup.needsAddress) lines.push(`地址：${d.address}`);
    lines.push(`付款：${CFG.paymentOptions[d.payment]}`, '────────');
    state.cart.forEach((it) => {
      const p = BY_ID.get(it.id);
      lines.push(`${displayName(p)} ${p.variants[it.v].label} ×${it.qty}　${money(lineTotal(it))}`);
    });
    lines.push('────────', `茶葉合計：${money(cartTotal())}`);
    if (d.pickup.needsAddress) lines.push('（運費另計，等店家回覆）');
    if (d.note) lines.push(`備註：${d.note}`);
    return lines.join('\n');
  }

  /* ---------- 訂單卡片（Flex Message） ----------
   * 2026-12-09 Kane 實測後覺得訂單只有文字太陽春，改成送兩則：先文字、再卡片。
   * 文字不能拿掉：LIFF 官方文件寫 liff.sendMessages() 送 Flex／範本訊息時 LINE 不會發 webhook（文字會），
   * 店家後台怎麼顯示客人傳來的卡片也查不到說明。文字是訂單正本：店家一定看得到、能複製電話地址，之後要自動記帳也靠它。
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

  function buildOrderCard(d) {
    const items = state.cart.map((it) => {
      const p = BY_ID.get(it.id);
      return fBox('horizontal', [
        fBowl(p.liquor),
        fBox('vertical', [
          fText(displayName(p), { weight: 'bold', wrap: true }),
          fText(`${p.variants[it.v].label} ×${it.qty}`, { size: 'xs', color: CARD_COLOR.stem }),
        ], { flex: 1 }),
        fText(money(lineTotal(it)), { flex: 0, align: 'end' }),
      ], { spacing: 'md', alignItems: 'center' });
    });
    // 這張訂單的茶湯色：一款一段、寬度照數量，呼應網頁列表左邊那條茶湯色線
    const strip = fBox('horizontal', state.cart.map((it) => fBox('vertical', [], {
      flex: it.qty, backgroundColor: safeColor(BY_ID.get(it.id).liquor),
    })), { height: '6px', cornerRadius: '3px', margin: 'md' });
    const info = [fInfo('姓名', d.name), fInfo('電話', d.phone), fInfo('取貨', d.pickup.label)];
    if (d.pickup.needsAddress) info.push(fInfo('地址', d.address));
    info.push(fInfo('付款', CFG.paymentOptions[d.payment]));
    if (d.note) info.push(fInfo('備註', d.note));
    const body = [
      fBox('baseline', [
        fText(CFG.shopName, { flex: 1, size: 'lg', weight: 'bold' }),
        fText('線上訂單', { flex: 0, size: 'xs', color: CARD_COLOR.stem }),
      ]),
      strip,
      ...items,
      { type: 'separator', color: CARD_COLOR.rule },
      fBox('horizontal', [
        fText('茶葉合計', { flex: 1, size: 'sm', color: CARD_COLOR.stem }),
        fText(money(cartTotal()), { flex: 0, size: 'xl', weight: 'bold' }),
      ], { alignItems: 'center' }),
    ];
    if (d.pickup.needsAddress) body.push(fText('運費另計，等店家回覆', { size: 'xs', color: CARD_COLOR.stem, align: 'end', margin: 'sm' }));
    body.push(fBox('vertical', info, { spacing: 'sm', paddingAll: '12px', cornerRadius: '8px', backgroundColor: CARD_COLOR.table }));
    return {
      type: 'flex',
      altText: `${CFG.shopName}訂單：${d.name}，${cartCount()} 件，${money(cartTotal())}`, // 通知和聊天列表只顯示這行
      contents: { type: 'bubble', body: fBox('vertical', body, { spacing: 'lg', paddingAll: '20px' }) },
    };
  }
  function tryBuildOrderCard(d) {
    try { return buildOrderCard(d); } catch (ex) { console.warn('[jiuhe] 訂單卡片做不出來，只送文字', ex); return null; }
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
      await ready; // LIFF 還在初始化就等它，不要用還沒確定的狀態決定怎麼送
      text = buildOrderText(d);
      if (state.mode === 'demo') { showResult('preview', text); return; }
      if (!state.canSend) { showResult('fallback', text); return; }
      const card = tryBuildOrderCard(d); // 卡片要用購物車內容，一定要在清空之前做
      await window.liff.sendMessages([{ type: 'text', text }]);
      // 文字那則 resolve 才算下單成功，這時才清空；失敗就保留，客人不用重挑
      state.cart = [];
      saveCart();
      renderCart();
      form.elements.namedItem('note').value = '';
      await sendOrderCard(card); // 卡片失敗不會丟錯（見 sendOrderCard），一定會走到「已傳送」
      showResult('sent', text);
    } catch (ex) {
      console.error('[jiuhe] sendMessages 失敗', ex);
      showResult('failed', text, ex);
    } finally {
      state.sending = false;
      btn.disabled = false;
      btn.textContent = '用 LINE 傳送訂單';
    }
  });

  /* ---------- 結果面板 ---------- */
  function showResult(kind, text, ex) {
    const copy = {
      sent: ['訂單已傳送', '店家會在聊天室回覆確認金額和取貨時間。'],
      preview: ['訂單預覽', '預覽模式：還沒設定 LIFF ID，這份訂單不會送出。下面是店家會收到的訊息。'],
      fallback: ['改用聊天室傳送', '這個網頁不是從店家的 LINE 聊天室打開的，沒辦法直接送出。請把下面的內容傳到究喝茶莊的聊天室。'],
      failed: ['訂單沒有送出', `LINE 回傳錯誤（${esc((ex && (ex.code || ex.message)) || '未知')}）。訂單還在，可以把下面的內容自己傳到聊天室。`],
    }[kind];
    $('#result-title').textContent = copy[0];
    $('#result-msg').innerHTML = copy[1];
    const ta = $('#result-text');
    ta.value = text;
    ta.hidden = kind === 'sent';
    const actions = $('#result-actions');
    actions.innerHTML = '';
    const add = (html) => { actions.insertAdjacentHTML('beforeend', html); return actions.lastElementChild; };

    if (kind === 'sent') {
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
  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('逾時')), ms))]);
  }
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
  renderList();
  renderCart();
  const ready = initLiff().catch((ex) => { state.mode = 'error'; state.initError = String(ex); }).finally(renderModeNote);
})();
