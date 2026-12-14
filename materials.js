(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const EN = String(document.documentElement.lang || '').toLowerCase().startsWith('en');
  const L = (zh, en) => EN ? en : zh;
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const CONFIG = window.EFB_SUPABASE || {};
  const BASE = String(CONFIG.url || '').replace(/\/+$/, '');
  const KEY = String(CONFIG.key || '');
  const MATERIALS_TABLE = CONFIG.materialsTable || 'materials';
  const ORDERS_TABLE = CONFIG.ordersTable || 'material_orders';
  const TIMEOUT = 20000;
  const numberFormat = new Intl.NumberFormat('en-US');
  const moneyFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const pad = (value) => String(value).padStart(2, '0');
  const formatNumber = (value) => numberFormat.format(Math.round(Number(value) || 0));
  const formatMoney = (value) => moneyFormat.format(Number(value) || 0);
  const formatRate = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(2);
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

  const grid = $('#material-grid');
  const orderForm = $('#material-order-form');
  const buyerInput = $('#buyer-name');
  const companyCodeInput = $('#company-code');
  const deliveryInput = $('#delivery-node');
  const notesInput = $('#order-notes');
  const orderLines = $('#order-lines');
  const orderTotal = $('#order-total');
  const orderCount = $('#order-count');
  const orderAlert = $('#order-alert');
  const orderStatus = $('#order-submit-status');
  const orderSubmit = $('#order-submit');
  const ordersList = $('#orders-list');
  const ordersState = $('#orders-state');
  const ordersRefresh = $('#orders-refresh');
  const successDialog = $('#order-success-dialog');
  const orderViewOrders = $('#order-view-orders');

  let catalog = [];
  const quantities = new Map();
  let submitting = false;
  let loadingOrders = false;
  let authWired = false;

  const STATUS_LABELS = EN ? {
    submitted: 'SUBMITTED',
    confirmed: 'CONFIRMED',
    preparing: 'PREPARING',
    delivered: 'DELIVERED',
    cancelled: 'CANCELLED'
  } : {
    submitted: '待确认 / SUBMITTED',
    confirmed: '已确认 / CONFIRMED',
    preparing: '备货中 / PREPARING',
    delivered: '已交付 / DELIVERED',
    cancelled: '已取消 / CANCELLED'
  };

  function formatDate(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
  }

  function formatDateTime(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return `${formatDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function updateClock() {
    const now = new Date();
    const date = $('#live-date');
    const time = $('#live-time');
    const sync = $('#material-sync');
    if (date) date.textContent = formatDate(now);
    if (time) time.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    if (sync) sync.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }

  function setOrderStatus(message, tone = 'pending') {
    if (!orderStatus) return;
    orderStatus.hidden = !message;
    orderStatus.classList.remove('is-pending', 'is-success', 'is-error');
    if (message) orderStatus.classList.add(`is-${tone}`);
    orderStatus.textContent = message || '';
  }

  function showOrderAlert(message) {
    if (!orderAlert) return;
    const text = orderAlert.querySelector('p');
    if (text) text.textContent = message;
    orderAlert.hidden = !message;
  }

  function setFieldError(input, error, message) {
    if (!input) return;
    const field = input.closest('.field');
    if (field) field.classList.toggle('has-error', Boolean(message));
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (error) error.textContent = message || '';
  }

  function clearOrderErrors() {
    setFieldError(buyerInput, $('#buyer-error'), '');
    setFieldError(deliveryInput, $('#delivery-error'), '');
    showOrderAlert('');
  }

  function selectedItems() {
    return catalog
      .map((row) => ({ code: row.code, qty: Number(quantities.get(row.code)) || 0, price: Number(row.unit_price_dc) || 0 }))
      .filter((item) => item.qty > 0);
  }

  function updateCard(code) {
    const card = grid ? grid.querySelector(`[data-code="${code}"]`) : null;
    if (!card) return;
    const qty = Number(quantities.get(code)) || 0;
    const input = card.querySelector('.material-card__qty');
    const line = card.querySelector('.material-card__line b');
    const price = Number(card.dataset.price) || 0;
    if (input && document.activeElement !== input) input.value = String(qty);
    if (line) line.textContent = `${formatNumber(price * qty)} DC`;
    card.classList.toggle('is-selected', qty > 0);
  }

  function updateOrderSummary() {
    if (!orderLines) return;
    const items = selectedItems();
    const total = items.reduce((sum, item) => sum + item.price * item.qty, 0);
    orderLines.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'order-summary-empty';
      empty.textContent = L('尚未选择建材。', 'No materials selected.');
      orderLines.appendChild(empty);
    } else {
      items.forEach((item) => {
        const line = document.createElement('div');
        line.className = 'order-summary-line';
        const code = document.createElement('b');
        code.textContent = item.code;
        const qty = document.createElement('span');
        qty.textContent = `× ${item.qty}`;
        const amount = document.createElement('b');
        amount.textContent = `${formatNumber(item.price * item.qty)} DC`;
        line.append(code, qty, amount);
        orderLines.appendChild(line);
      });
    }
    if (orderTotal) orderTotal.textContent = formatNumber(total);
    if (orderCount) orderCount.textContent = String(items.length);
  }

  function setQuantity(code, value) {
    const qty = clamp(Math.round(Number(value) || 0), 0, 9999);
    quantities.set(code, qty);
    updateCard(code);
    updateOrderSummary();
  }

  function renderCatalog(rows) {
    if (!grid) return;
    catalog = rows;
    grid.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'catalog-state';
      empty.textContent = L('当前没有可采购的建材。', 'No materials are available for purchase.');
      grid.appendChild(empty);
      setCatalogCount(0);
      return;
    }
    rows.forEach((row, index) => {
      const code = String(row.code || '').toUpperCase();
      quantities.set(code, quantities.get(code) || 0);
      const card = document.createElement('article');
      card.className = 'material-card';
      card.dataset.code = code;
      card.dataset.price = String(row.unit_price_dc || 0);

      const top = document.createElement('div');
      top.className = 'material-card__top';
      const codeEl = document.createElement('div');
      codeEl.className = 'material-card__code';
      codeEl.textContent = code;
      const indexEl = document.createElement('span');
      indexEl.className = 'material-card__index';
      indexEl.textContent = `SKU ${String(index + 1).padStart(2, '0')}`;
      top.append(codeEl, indexEl);

      const sub = document.createElement('div');
      sub.className = 'material-card__sub';
      const kind = document.createElement('span');
      kind.textContent = 'BUILDING MATERIAL';
      const label = document.createElement('span');
      label.textContent = L('标准建材', 'Standard material');
      sub.append(kind, label);

      const price = document.createElement('div');
      price.className = 'material-card__price';
      const priceB = document.createElement('b');
      priceB.textContent = formatNumber(row.unit_price_dc);
      const priceSmall = document.createElement('small');
      priceSmall.textContent = EN ? 'DC / unit' : `DC / ${row.unit_label || '件'}`;
      price.append(priceB, priceSmall);

      const stepper = document.createElement('div');
      stepper.className = 'material-card__stepper';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'material-card__step';
      minus.dataset.step = '-1';
      minus.setAttribute('aria-label', `${code} ${L('减少', 'decrease')}`);
      minus.textContent = '−';
      const input = document.createElement('input');
      input.className = 'material-card__qty';
      input.type = 'number';
      input.min = '0';
      input.max = '9999';
      input.inputMode = 'numeric';
      input.value = String(quantities.get(code) || 0);
      input.setAttribute('aria-label', `${code} ${L('数量', 'quantity')}`);
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'material-card__step';
      plus.dataset.step = '1';
      plus.setAttribute('aria-label', `${code} ${L('增加', 'increase')}`);
      plus.textContent = '+';
      stepper.append(minus, input, plus);

      const line = document.createElement('div');
      line.className = 'material-card__line';
      line.appendChild(document.createTextNode(L('小计', 'Subtotal')));
      const lineValue = document.createElement('b');
      lineValue.textContent = '0 DC';
      line.appendChild(lineValue);

      card.append(top, sub, price, stepper, line);
      grid.appendChild(card);
    });
    setCatalogCount(rows.length);
    updateOrderSummary();
  }

  function setCatalogCount(count) {
    const label = $('#catalog-count');
    const hero = $('#hero-sku-count');
    const heroPrice = $('#hero-price-count');
    if (label) label.textContent = String(count);
    if (hero) hero.textContent = String(count);
    if (heroPrice) heroPrice.textContent = String(count);
  }

  function setCatalogError(message) {
    if (!grid) return;
    const state = document.createElement('div');
    state.className = 'catalog-state is-error';
    state.textContent = message;
    grid.replaceChildren(state);
  }

  async function loadCatalog() {
    if (!BASE || !KEY) {
      setCatalogError(L('Supabase 配置缺失，建材价格库不可用。', 'Supabase configuration is missing; the price book is unavailable.'));
      return;
    }
    if (grid) {
      const state = document.createElement('div');
      state.className = 'catalog-state';
      state.textContent = L('正在读取建材价格库……', 'Loading material price book…');
      grid.replaceChildren(state);
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), TIMEOUT);
    try {
      const response = await fetch(`${BASE}/rest/v1/${MATERIALS_TABLE}?select=code,unit_price_dc,unit_label,sort_order&order=sort_order.asc`, {
        headers: { apikey: KEY, Accept: 'application/json' },
        signal: controller.signal
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.message || `HTTP ${response.status}`);
      }
      const rows = await response.json();
      renderCatalog(Array.isArray(rows) ? rows : []);
    } catch (error) {
      setCatalogError(error.name === 'AbortError' ? L('建材价格库读取超时，请重试。', 'The material price book timed out. Please try again.') : L(`建材价格库读取失败：${error.message || '未知错误'}`, `Could not load the material price book: ${error.message || 'unknown error'}`));
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function waitForAuth() {
    for (let i = 0; i < 240; i += 1) {
      if (window.EFB_AUTH) {
        if (typeof window.EFB_AUTH.ready !== 'function' || window.EFB_AUTH.ready()) return window.EFB_AUTH;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
    return window.EFB_AUTH || null;
  }

  function authToken(session) {
    return session && session.access_token ? session.access_token : '';
  }

  async function loadOrders() {
    if (!ordersList || !ordersState || loadingOrders) return;
    loadingOrders = true;
    ordersState.hidden = false;
    ordersState.textContent = L('登录后查看采购记录。', 'Sign in to view order history.');
    ordersList.replaceChildren();
    try {
      const auth = await waitForAuth();
      if (!auth || typeof auth.getSession !== 'function') {
        ordersState.textContent = L('登录服务尚未加载，请刷新页面后重试。', 'The sign-in service is not ready. Refresh and try again.');
        return;
      }
      const session = await auth.getSession();
      const token = authToken(session);
      if (!token) {
        ordersState.textContent = L('登录后查看采购记录。', 'Sign in to view order history.');
        return;
      }
      ordersState.textContent = L('正在读取采购记录……', 'Loading order history…');
      const response = await fetch(`${BASE}/rest/v1/${ORDERS_TABLE}?select=order_no,buyer_name,company_code,delivery_node,items,total_dc,status,created_at&order=created_at.desc&limit=50`, {
        headers: { apikey: KEY, Authorization: `Bearer ${token}`, Accept: 'application/json' }
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.message || `HTTP ${response.status}`);
      }
      const rows = await response.json();
      renderOrders(Array.isArray(rows) ? rows : []);
    } catch (error) {
      ordersState.textContent = L(`采购记录读取失败：${error.message || '未知错误'}`, `Could not load order history: ${error.message || 'unknown error'}`);
      ordersState.hidden = false;
    } finally {
      loadingOrders = false;
    }
  }

  function renderOrders(rows) {
    if (!ordersList || !ordersState) return;
    ordersList.replaceChildren();
    if (!rows.length) {
      ordersState.textContent = L('还没有采购单。选择建材并提交第一张采购单。', 'No orders yet. Select materials and submit your first procurement order.');
      ordersState.hidden = false;
      return;
    }
    ordersState.hidden = true;
    rows.forEach((row) => {
      const article = document.createElement('article');
      article.className = 'order-row';
      const top = document.createElement('div');
      top.className = 'order-row__top';
      const identity = document.createElement('div');
      const no = document.createElement('div');
      no.className = 'order-row__no';
      no.textContent = String(row.order_no || '—');
      const meta = document.createElement('div');
      meta.className = 'order-row__meta';
      meta.textContent = `${formatDateTime(row.created_at)} · ${row.buyer_name || '—'} · ${row.company_code || '—'} · ${row.delivery_node || '—'}`;
      identity.append(no, meta);
      const status = document.createElement('span');
      status.className = `order-status order-status--${String(row.status || 'submitted')}`;
      status.textContent = STATUS_LABELS[row.status] || String(row.status || '—');
      top.append(identity, status);

      const items = document.createElement('div');
      items.className = 'order-row__items';
      (Array.isArray(row.items) ? row.items : []).forEach((item) => {
        const chip = document.createElement('span');
        chip.className = 'order-item-chip';
        const code = document.createElement('b');
        code.textContent = String(item.code || '—');
        chip.append(code, document.createTextNode(`× ${Number(item.qty) || 0}`));
        items.appendChild(chip);
      });

      const foot = document.createElement('div');
      foot.className = 'order-row__foot';
      const label = document.createElement('span');
      label.textContent = 'PROCUREMENT VALUE';
      const total = document.createElement('b');
      total.textContent = `${formatMoney(row.total_dc)} DC`;
      foot.append(label, total);
      article.append(top, items, foot);
      ordersList.appendChild(article);
    });
  }

  function validateOrder() {
    const buyer = buyerInput ? buyerInput.value.trim() : '';
    const company = companyCodeInput ? companyCodeInput.value.trim() : '';
    const delivery = deliveryInput ? deliveryInput.value.trim() : '';
    const notes = notesInput ? notesInput.value.trim() : '';
    const items = selectedItems();
    const errors = [];
    setFieldError(buyerInput, $('#buyer-error'), '');
    setFieldError(companyCodeInput, $('#company-code-error'), '');
    setFieldError(deliveryInput, $('#delivery-error'), '');
    if (buyer.length < 2) {
      errors.push(buyerInput);
      setFieldError(buyerInput, $('#buyer-error'), L('请输入至少 2 个字符的采购方名称。', 'Enter a buyer name of at least 2 characters.'));
    }
    if (company.length < 3) {
      errors.push(companyCodeInput);
      setFieldError(companyCodeInput, $('#company-code-error'), L('请输入至少 3 个字符的公司代码。', 'Enter a company code of at least 3 characters.'));
    }
    if (delivery.length < 2) {
      errors.push(deliveryInput);
      setFieldError(deliveryInput, $('#delivery-error'), L('请输入至少 2 个字符的收货节点。', 'Enter a delivery node of at least 2 characters.'));
    }
    if (!items.length) {
      showOrderAlert(L('请先在建材目录中选择至少一种材料并填写数量。', 'Select at least one material and enter a quantity first.'));
      errors.push(null);
    }
    return { buyer, company, delivery, notes, items, errors };
  }

  async function submitOrder(event) {
    event.preventDefault();
    if (submitting) return;
    clearOrderErrors();
    const data = validateOrder();
    if (data.errors.length) {
      setOrderStatus(L('请检查标记的资料后重新提交。', 'Please review the highlighted fields and submit again.'), 'error');
      const first = data.errors.find(Boolean);
      if (first) first.focus();
      else grid?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    const auth = await waitForAuth();
    if (!auth || typeof auth.getRequiredIdentity !== 'function') {
      setOrderStatus(L('登录服务尚未加载，请刷新页面后重试。', 'The sign-in service is not ready. Refresh and try again.'), 'error');
      return;
    }
    let identity;
    try {
      identity = await auth.getRequiredIdentity();
    } catch (error) {
      setOrderStatus(error.message || L('请先登录并绑定身份后再提交采购单。', 'Sign in with a linked identity before submitting an order.'), 'error');
      return;
    }
    submitting = true;
    if (orderSubmit) orderSubmit.disabled = true;
    if (orderForm) orderForm.setAttribute('aria-busy', 'true');
    setOrderStatus(L('正在提交采购单……', 'Submitting procurement order…'), 'pending');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), TIMEOUT);
    try {
      const response = await fetch(`${BASE}/rest/v1/${ORDERS_TABLE}`, {
        method: 'POST',
        headers: {
          apikey: KEY,
          Authorization: `Bearer ${identity.accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          user_id: identity.userId,
          auth_provider: identity.authProvider,
          buyer_name: data.buyer,
          company_code: data.company,
          delivery_node: data.delivery,
          notes: data.notes || null,
          items: data.items.map((item) => ({ code: item.code, qty: item.qty })),
          source_page: window.location.href.split('#')[0]
        }),
        signal: controller.signal
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload?.message || payload?.hint || payload?.details || `HTTP ${response.status}`;
        throw new Error(message);
      }
      const order = Array.isArray(payload) ? payload[0] : payload;
      showReceipt(order || {}, data);
      catalog.forEach((row) => {
        quantities.set(row.code, 0);
        updateCard(row.code);
      });
      updateOrderSummary();
      if (successDialog) successDialog.showModal();
      setOrderStatus(L('采购单已提交，供应站会通过邮件收到通知。', 'Order submitted. The supply station will be notified by email.'), 'success');
      loadOrders();
    } catch (error) {
      if (error.name === 'AbortError') setOrderStatus(L('采购单提交超时，请重试。', 'Order submission timed out. Please try again.'), 'error');
      else setOrderStatus(L(`提交失败：${error.message || '未知错误'}`, `Submission failed: ${error.message || 'unknown error'}`), 'error');
    } finally {
      window.clearTimeout(timer);
      submitting = false;
      if (orderSubmit) orderSubmit.disabled = false;
      if (orderForm) orderForm.setAttribute('aria-busy', 'false');
    }
  }

  function showReceipt(order, data) {
    const receiptNo = $('#order-receipt-no');
    const receiptBuyer = $('#order-receipt-buyer');
    const receiptCompany = $('#order-receipt-company');
    const receiptDelivery = $('#order-receipt-delivery');
    const receiptTotal = $('#order-receipt-total');
    const receiptCount = $('#order-receipt-count');
    const receiptTime = $('#order-receipt-time');
    const lede = $('#order-success-lede');
    if (receiptNo) receiptNo.textContent = order.order_no || '—';
    if (receiptBuyer) receiptBuyer.textContent = order.buyer_name || data.buyer;
    if (receiptCompany) receiptCompany.textContent = order.company_code || data.company;
    if (receiptDelivery) receiptDelivery.textContent = order.delivery_node || data.delivery;
    if (receiptTotal) receiptTotal.textContent = `${formatMoney(order.total_dc || data.items.reduce((sum, item) => sum + item.price * item.qty, 0))} DC`;
    if (receiptCount) receiptCount.textContent = String((order.items || data.items).length);
    if (receiptTime) receiptTime.textContent = formatDateTime(order.created_at || new Date());
    if (lede) lede.textContent = L('采购单已进入供应站核验队列。管理员会收到邮件通知，最终库存与交付时间以供应站确认为准。', 'The order is now in the supply station review queue. The administrator will be notified by email; final stock and delivery timing are subject to supply station confirmation.');
  }

  function wireOrderForm() {
    if (!orderForm) return;
    orderForm.addEventListener('submit', submitOrder);
    [[buyerInput, $('#buyer-error')], [companyCodeInput, $('#company-code-error')], [deliveryInput, $('#delivery-error')]].forEach(([input, error]) => {
      if (input) input.addEventListener('input', () => setFieldError(input, error, ''));
    });
    if (grid) {
      grid.addEventListener('click', (event) => {
        const button = event.target.closest('[data-step]');
        if (!button) return;
        const card = button.closest('[data-code]');
        if (!card) return;
        const code = card.dataset.code;
        const current = Number(quantities.get(code)) || 0;
        setQuantity(code, current + Number(button.dataset.step || 0));
      });
      grid.addEventListener('input', (event) => {
        const input = event.target.closest('.material-card__qty');
        if (!input) return;
        const card = input.closest('[data-code]');
        if (!card) return;
        setQuantity(card.dataset.code, input.value);
      });
    }
  }

  function wireDialogs() {
    $$('[data-close]').forEach((button) => {
      button.addEventListener('click', () => button.closest('dialog')?.close());
    });
    $$('dialog').forEach((dialog) => {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
    if (orderViewOrders) {
      orderViewOrders.addEventListener('click', () => {
        successDialog?.close();
        $('#orders')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    }
  }

  async function wireAuthState() {
    if (authWired) return;
    const auth = await waitForAuth();
    if (!auth) return;
    authWired = true;
    if (auth.client?.auth?.onAuthStateChange) {
      auth.client.auth.onAuthStateChange(() => {
        window.setTimeout(() => { loadOrders(); }, 60);
      });
    }
    loadOrders();
  }

  function init() {
    updateClock();
    window.setInterval(updateClock, 1000);
    wireOrderForm();
    wireDialogs();
    loadCatalog();
    wireAuthState();
    if (ordersRefresh) ordersRefresh.addEventListener('click', loadOrders);
  }

  init();
})();
