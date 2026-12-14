(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const CONFIG = window.EFB_SUPABASE || {};
  const BASE = String(CONFIG.url || '').replace(/\/+$/, '');
  const KEY = String(CONFIG.key || '');
  const ORDERS_TABLE = CONFIG.ordersTable || 'material_orders';
  const SESSION_KEY = 'efm-key-session-v1';
  const KEY_PERIOD_MS = 120000;
  const STATUS_LABELS = {
    submitted: '待确认',
    confirmed: '已确认',
    preparing: '备货中',
    delivered: '已交付',
    cancelled: '已取消'
  };

  const els = {
    loginView: $('#admin-login-view'),
    consoleView: $('#admin-console-view'),
    loginForm: $('#admin-login-form'),
    keyInput: $('#admin-key'),
    loginError: $('#admin-login-error'),
    loginSubmit: $('#admin-login-submit'),
    countdown: $('#admin-key-countdown'),
    refresh: $('#admin-refresh'),
    logout: $('#admin-logout'),
    search: $('#admin-search'),
    statusFilter: $('#admin-status-filter'),
    count: $('#admin-count'),
    state: $('#admin-orders-state'),
    wrap: $('#admin-orders-wrap'),
    body: $('#admin-orders-body'),
    stats: {
      total: $('#admin-stat-total'),
      submitted: $('#admin-stat-submitted'),
      active: $('#admin-stat-active'),
      totalDc: $('#admin-stat-total-dc')
    }
  };

  let orders = [];
  let loadTimer = null;

  function pad(value) { return String(value).padStart(2, '0'); }
  function formatNumber(value) { return new Intl.NumberFormat('en-US').format(Math.round(Number(value) || 0)); }
  function formatMoney(value) { return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0); }
  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function getToken() {
    try { return sessionStorage.getItem(SESSION_KEY) || ''; } catch { return ''; }
  }
  function setToken(token) {
    try {
      if (token) sessionStorage.setItem(SESSION_KEY, token);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch { /* ignore */ }
  }

  async function parseJson(response) {
    try { return await response.json(); } catch { return null; }
  }

  async function createAdminSession(accessKey) {
    const response = await fetch(`${BASE}/rest/v1/rpc/admin_create_session`, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ candidate_key: accessKey })
    });
    const payload = await parseJson(response);
    if (!response.ok) {
      const message = payload?.message || `HTTP ${response.status}`;
      if (/invalid access key/i.test(message)) throw new Error('密钥错误或已过期。请使用本地 EndfieldKeygen-Secure 获取当前周期密钥。');
      throw new Error(message);
    }
    return payload;
  }

  async function checkAdminSession() {
    const token = getToken();
    if (!token) return false;
    const response = await fetch(`${BASE}/rest/v1/rpc/admin_session_valid`, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json', Accept: 'application/json', 'x-admin-session': token }
    });
    if (!response.ok) return false;
    const payload = await parseJson(response);
    return payload === true;
  }

  async function revokeAdminSession() {
    const token = getToken();
    if (!token) return;
    try {
      await fetch(`${BASE}/rest/v1/rpc/admin_revoke_session`, {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json', Accept: 'application/json', 'x-admin-session': token }
      });
    } catch { /* ignore */ }
  }

  async function adminFetch(path, options = {}) {
    const headers = {
      apikey: KEY,
      'x-admin-session': getToken(),
      Accept: 'application/json',
      ...(options.headers || {})
    };
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    return fetch(`${BASE}${path}`, { ...options, headers });
  }

  function showLogin(message = '') {
    if (els.loginView) els.loginView.hidden = false;
    if (els.consoleView) els.consoleView.hidden = true;
    showLoginError(message);
    if (els.keyInput) els.keyInput.focus();
    if (loadTimer) { window.clearInterval(loadTimer); loadTimer = null; }
  }

  function showConsole() {
    if (els.loginView) els.loginView.hidden = true;
    if (els.consoleView) els.consoleView.hidden = false;
    setLoginError('');
    if (!loadTimer) loadTimer = window.setInterval(() => { if (!els.consoleView?.hidden) loadOrders(); }, 60000);
  }

  function showLoginError(message) {
    if (!els.loginError) return;
    const text = els.loginError.querySelector('p');
    if (text) text.textContent = message || '';
    els.loginError.hidden = !message;
  }

  function setLoginError(message) { showLoginError(message); }

  function setLoginBusy(busy) {
    if (els.loginSubmit) els.loginSubmit.disabled = busy;
    if (els.loginForm) els.loginForm.setAttribute('aria-busy', String(busy));
  }

  function updateCountdown() {
    if (!els.countdown) return;
    const remaining = Math.max(1, Math.ceil((KEY_PERIOD_MS - (Date.now() % KEY_PERIOD_MS)) / 1000));
    els.countdown.textContent = String(remaining).padStart(2, '0');
  }

  function readKey() {
    return els.keyInput ? els.keyInput.value.replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 32) : '';
  }

  async function loadOrders() {
    if (!getToken()) { showLogin('管理会话已过期，请重新验证动态密钥。'); return; }
    if (els.state) { els.state.hidden = false; els.state.textContent = '正在读取采购单……'; }
    try {
      const response = await adminFetch(`/rest/v1/${ORDERS_TABLE}?select=*&order=created_at.desc`);
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) { setToken(''); showLogin('管理会话已过期，请重新验证动态密钥。'); return; }
        const payload = await parseJson(response);
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      const rows = await parseJson(response);
      orders = Array.isArray(rows) ? rows : [];
      renderOrders();
      if (els.state) els.state.hidden = true;
    } catch (error) {
      if (els.state) { els.state.hidden = false; els.state.textContent = `采购单读取失败：${error.message || '未知错误'}`; }
      if (els.wrap) els.wrap.hidden = true;
    }
  }

  function filteredOrders() {
    const query = String(els.search?.value || '').trim().toLowerCase();
    const status = String(els.statusFilter?.value || '');
    return orders.filter((row) => {
      if (status && row.status !== status) return false;
      if (!query) return true;
      return [row.order_no, row.buyer_name, row.delivery_node, row.discord_username, row.fluxer_username]
        .filter(Boolean).join(' ').toLowerCase().includes(query);
    });
  }

  function renderStats() {
    const submitted = orders.filter((row) => row.status === 'submitted').length;
    const active = orders.filter((row) => ['confirmed', 'preparing'].includes(row.status)).length;
    const total = orders.reduce((sum, row) => sum + (Number(row.total_dc) || 0), 0);
    if (els.stats.total) els.stats.total.textContent = String(orders.length);
    if (els.stats.submitted) els.stats.submitted.textContent = String(submitted);
    if (els.stats.active) els.stats.active.textContent = String(active);
    if (els.stats.totalDc) els.stats.totalDc.textContent = `${formatNumber(total)} DC`;
  }

  function renderOrders() {
    if (!els.body || !els.wrap) return;
    renderStats();
    const rows = filteredOrders();
    if (els.count) els.count.textContent = `${rows.length} / ${orders.length} 张`;
    els.body.replaceChildren();
    if (!rows.length) {
      if (els.wrap) els.wrap.hidden = true;
      if (els.state) { els.state.hidden = false; els.state.textContent = orders.length ? '没有符合筛选条件的采购单。' : '还没有采购单。'; }
      return;
    }
    els.wrap.hidden = false;
    if (els.state) els.state.hidden = true;
    rows.forEach((row) => {
      const tr = document.createElement('tr');

      const orderCell = document.createElement('td');
      const no = document.createElement('div');
      no.className = 'admin-order-no';
      no.textContent = row.order_no || '—';
      const meta = document.createElement('div');
      meta.className = 'admin-order-meta';
      meta.textContent = formatDateTime(row.created_at);
      orderCell.append(no, meta);
      tr.appendChild(orderCell);

      const buyerCell = document.createElement('td');
      const buyer = document.createElement('div');
      buyer.className = 'admin-buyer';
      buyer.textContent = row.buyer_name || '—';
      const delivery = document.createElement('div');
      delivery.className = 'admin-delivery';
      delivery.textContent = row.delivery_node || '—';
      buyerCell.append(buyer, delivery);
      tr.appendChild(buyerCell);

      const identityCell = document.createElement('td');
      identityCell.className = 'admin-identity';
      const provider = row.auth_provider === 'fluxer' ? 'Fluxer' : 'Discord';
      const username = row.auth_provider === 'fluxer' ? row.fluxer_username : row.discord_username;
      const ids = [row.discord_username && `D @${row.discord_username}`, row.fluxer_username && `F @${row.fluxer_username}`].filter(Boolean);
      identityCell.textContent = `${provider}${username ? ` @${username}` : ''}${ids.length > 1 ? ' / linked' : ''}`;
      if (row.notes) {
        const note = document.createElement('div');
        note.className = 'admin-note-text';
        note.textContent = `“${row.notes}”`;
        identityCell.appendChild(note);
      }
      tr.appendChild(identityCell);

      const itemsCell = document.createElement('td');
      const items = document.createElement('div');
      items.className = 'admin-items';
      (Array.isArray(row.items) ? row.items : []).forEach((item) => {
        const chip = document.createElement('span');
        chip.className = 'admin-item';
        const code = document.createElement('b');
        code.textContent = String(item.code || '—');
        chip.append(code, document.createTextNode(`× ${Number(item.qty) || 0}`));
        items.appendChild(chip);
      });
      itemsCell.appendChild(items);
      tr.appendChild(itemsCell);

      const totalCell = document.createElement('td');
      const total = document.createElement('div');
      total.className = 'admin-total';
      total.textContent = `${formatMoney(row.total_dc)} DC`;
      totalCell.appendChild(total);
      tr.appendChild(totalCell);

      const statusCell = document.createElement('td');
      const select = document.createElement('select');
      select.className = 'admin-status';
      select.setAttribute('aria-label', `更新 ${row.order_no || '采购单'} 状态`);
      Object.entries(STATUS_LABELS).forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        option.selected = row.status === value;
        select.appendChild(option);
      });
      const saving = document.createElement('div');
      saving.className = 'admin-status-saving';
      select.addEventListener('change', async () => {
        const previous = row.status;
        const next = select.value;
        select.disabled = true;
        saving.textContent = '正在保存……';
        try {
          const response = await adminFetch(`/rest/v1/${ORDERS_TABLE}?id=eq.${encodeURIComponent(row.id)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ status: next })
          });
          if (!response.ok) {
            const payload = await parseJson(response);
            if (response.status === 401 || response.status === 403) { setToken(''); showLogin('管理会话已过期，请重新验证动态密钥。'); return; }
            throw new Error(payload?.message || `HTTP ${response.status}`);
          }
          row.status = next;
          saving.textContent = '已保存';
          renderStats();
          window.setTimeout(() => { saving.textContent = ''; }, 1500);
        } catch (error) {
          select.value = previous;
          saving.textContent = `保存失败：${error.message || '未知错误'}`;
        } finally {
          select.disabled = false;
        }
      });
      statusCell.append(select, saving);
      tr.appendChild(statusCell);

      els.body.appendChild(tr);
    });
  }

  function wireLogin() {
    if (!els.loginForm) return;
    els.loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const key = readKey();
      if (key.length !== 32) {
        setLoginError('请输入 32 位动态密钥。');
        return;
      }
      setLoginBusy(true);
      setLoginError('');
      try {
        const token = await createAdminSession(key);
        setToken(token);
        await enterConsole();
      } catch (error) {
        setToken('');
        setLoginError(error.message || '密钥验证失败，请重试。');
      } finally {
        setLoginBusy(false);
      }
    });
    if (els.keyInput) {
      els.keyInput.addEventListener('input', () => {
        const key = readKey();
        els.keyInput.value = key.replace(/(.{4})/g, '$1 ').trim();
        setLoginError('');
      });
    }
  }

  async function enterConsole() {
    if (!(await checkAdminSession())) {
      setToken('');
      showLogin('管理会话已过期，请重新验证动态密钥。');
      return;
    }
    showConsole();
    await loadOrders();
  }

  function wireConsole() {
    if (els.refresh) els.refresh.addEventListener('click', loadOrders);
    if (els.search) els.search.addEventListener('input', renderOrders);
    if (els.statusFilter) els.statusFilter.addEventListener('change', renderOrders);
    if (els.logout) {
      els.logout.addEventListener('click', async () => {
        await revokeAdminSession();
        setToken('');
        orders = [];
        showLogin('');
      });
    }
  }

  function init() {
    if (!BASE || !KEY) {
      if (els.loginSubmit) els.loginSubmit.disabled = true;
      setLoginError('Supabase 配置缺失，管理端尚未连接数据库。');
      return;
    }
    updateCountdown();
    window.setInterval(updateCountdown, 1000);
    wireLogin();
    wireConsole();
    (async function boot() {
      if (await checkAdminSession()) {
        showConsole();
        await loadOrders();
      } else {
        showLogin('');
      }
    })();
  }

  init();
})();
