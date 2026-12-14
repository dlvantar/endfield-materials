/**
 * Shared Discord + Fluxer login for the public deposit and loan pages.
 *
 * Discord uses Supabase Auth's native OAuth provider.
 * Fluxer uses three Supabase Edge Functions as an OAuth broker because
 * Supabase Auth has no native Fluxer provider.
 */
(function () {
  'use strict';

  const config = window.EFB_SUPABASE || {};
  const required = config.discordAuthRequired !== false;
  const english = (document.documentElement.lang || '').toLowerCase().startsWith('en');
  const fluxerEnabled = config.fluxerAuthEnabled !== false && !english;
  const functionsBase = String(config.functionsUrl || `${config.url}/functions/v1`).replace(/\/$/, '');
  const providerStorageKey = 'efb-auth-provider';

  const copy = english
    ? {
        loading: 'Checking your login session…',
        signInTitle: 'Sign in to apply',
        signInBody: 'Use Discord. Your Discord identity is attached to the application.',
        discordButton: 'Continue with Discord',
        fluxerButton: 'Continue with Fluxer',
        fluxerEnglishBlocked: 'Fluxer login is only available on the Chinese site.',
        signedBody: 'This account can submit bank applications.',
        signOut: 'Sign out',
        bindDiscord: 'Bind Discord',
        bindFluxer: 'Bind Fluxer',
        unavailable: 'Login is unavailable right now. Please refresh and try again.',
        loginError: 'Login could not be started. Check the provider configuration.',
        gate: 'Please sign in with Discord or Fluxer before submitting.',
        sessionError: 'Your login session has expired. Please sign in again.',
        identityMissing: 'Your provider identity is not linked yet. Sign out and sign in again.',
        linkMissing: 'This account has no linked identity.',
        fluxerStartError: 'Could not start Fluxer login.',
        exchangeError: 'Fluxer login could not be completed.',
        linkDiscordError: 'Could not link Discord to this account.',
        linkFluxerError: 'Could not link Fluxer to this account.',
        fluxerLinked: 'Fluxer has been linked to this account.',
        discordLinked: 'Discord has been linked to this account.',
        providerError: 'Provider login failed. Please try again.',
        fluxerEnglishBlocked: 'Fluxer login is only available on the Chinese site.'
      }
    : {
        loading: '正在验证登录会话…',
        signInTitle: '采购前请先登录',
        signInBody: '使用 Discord 或 PrUn 中文论坛账户登录。提交采购单时会自动绑定当前账户身份。',
        discordButton: '使用 Discord 登录',
        fluxerButton: '使用 PrUn 中文论坛账户登录',
        signedBody: '当前账户可以提交建材采购单。',
        signOut: '退出登录',
        bindDiscord: '绑定 Discord',
        bindFluxer: '绑定 Fluxer',
        unavailable: '登录暂不可用，请刷新页面后重试。',
        loginError: '无法发起登录，请检查 Provider 配置。',
        gate: '请先使用 Discord 或 PrUn 中文论坛账户登录后再提交采购单。',
        sessionError: '登录会话已过期，请重新登录。',
        identityMissing: '当前账户尚未绑定登录身份，请退出后重新登录。',
        linkMissing: '当前账户没有可用的登录身份。',
        fluxerStartError: '无法发起 Fluxer 登录。',
        exchangeError: 'Fluxer 登录未能完成。',
        linkDiscordError: '无法将 Discord 绑定到当前账户。',
        linkFluxerError: '无法将 Fluxer 绑定到当前账户。',
        fluxerLinked: 'Fluxer 已绑定到当前账户。',
        discordLinked: 'Discord 已绑定到当前账户。',
        providerError: 'Provider 登录失败，请重试。'
      };

  let client = null;
  let session = null;
  let ready = false;
  let lastError = '';
  let notice = '';
  let linkError = '';
  let identityLinks = [];
  let linksLoaded = false;
  let currentProvider = sessionStorage.getItem(providerStorageKey) || '';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pageUrl() {
    return `${window.location.origin}${window.location.pathname}`;
  }

  function setProvider(provider) {
    currentProvider = provider || '';
    if (currentProvider) sessionStorage.setItem(providerStorageKey, currentProvider);
    else sessionStorage.removeItem(providerStorageKey);
  }

  function linkFor(provider) {
    return identityLinks.find((item) => item.provider === provider) || null;
  }

  function metadataIdentity() {
    if (!session || !session.user) return null;
    const meta = session.user.user_metadata || {};
    const provider = String(meta.provider || session.user.app_metadata?.provider || '').toLowerCase();
    const username = String(
      meta.username || meta.preferred_username || meta.user_name ||
      meta.global_name || meta.full_name || meta.name || 'User'
    );
    const rawAvatar = String(meta.avatar_url || '');
    const avatarUrl = /^https?:\/\//i.test(rawAvatar) ? rawAvatar : '';
    const id = String(meta.provider_id || meta.sub || '');
    return { provider, username, avatarUrl, id };
  }

  function fallbackIdentity() {
    const meta = metadataIdentity();
    if (!meta) return null;
    return {
      userId: session.user.id,
      accessToken: session.access_token || '',
      authProvider: meta.provider === 'fluxer' ? 'fluxer' : 'discord',
      username: meta.username,
      avatarUrl: meta.avatarUrl,
      discordId: meta.provider === 'discord' ? meta.id : null,
      discordUsername: meta.provider === 'discord' ? meta.username : null,
      discordAvatarUrl: meta.provider === 'discord' ? meta.avatarUrl : null,
      fluxerId: meta.provider === 'fluxer' ? meta.id : null,
      fluxerUsername: meta.provider === 'fluxer' ? meta.username : null,
      fluxerAvatarUrl: meta.provider === 'fluxer' ? meta.avatarUrl : null
    };
  }

  function currentIdentity() {
    if (!session) return null;
    const discord = linkFor('discord');
    const fluxer = linkFor('fluxer');
    if (!discord && !fluxer) return fallbackIdentity();

    let provider = currentProvider;
    if (provider !== 'discord' && provider !== 'fluxer') {
      provider = discord ? 'discord' : 'fluxer';
    }
    if (provider === 'discord' && !discord) provider = 'fluxer';
    if (provider === 'fluxer' && !fluxer) provider = 'discord';

    const active = provider === 'discord' ? discord : fluxer;
    const meta = metadataIdentity();
    return {
      userId: session.user.id,
      accessToken: session.access_token || '',
      authProvider: provider,
      username: active?.username || meta?.username || 'User',
      avatarUrl: active?.avatar_url || meta?.avatarUrl || '',
      discordId: discord?.provider_user_id || null,
      discordUsername: discord?.username || null,
      discordAvatarUrl: discord?.avatar_url || null,
      fluxerId: fluxer?.provider_user_id || null,
      fluxerUsername: fluxer?.username || null,
      fluxerAvatarUrl: fluxer?.avatar_url || null
    };
  }

  function identityFromSession() {
    if (!session || !session.user) return null;
    return currentIdentity();
  }

  async function loadIdentityLinks() {
    if (!client || !session || !session.user) {
      identityLinks = [];
      linksLoaded = true;
      return;
    }
    try {
      const result = await client
        .from('identity_links')
        .select('provider, provider_user_id, username, avatar_url')
        .eq('user_id', session.user.id);
      if (!result.error) identityLinks = Array.isArray(result.data) ? result.data : [];
      if (!identityLinks.some((item) => item.provider === 'discord')) {
        const sync = await client.rpc('sync_my_discord_identity');
        if (!sync.error && sync.data) {
          const refreshed = await client
            .from('identity_links')
            .select('provider, provider_user_id, username, avatar_url')
            .eq('user_id', session.user.id);
          if (!refreshed.error) identityLinks = Array.isArray(refreshed.data) ? refreshed.data : identityLinks;
        }
      }
    } catch (error) {
      console.warn('Could not load identity links', error);
      identityLinks = [];
    }
    linksLoaded = true;
    if (currentProvider && !linkFor(currentProvider)) setProvider('');
    if (!currentProvider && identityLinks.length) {
      setProvider(identityLinks.some((item) => item.provider === 'discord') ? 'discord' : identityLinks[0].provider);
    }
  }

  function containers() {
    return Array.from(document.querySelectorAll('[data-discord-auth]'));
  }

  function identityPills() {
    const discord = linkFor('discord');
    const fluxer = linkFor('fluxer');
    const pills = [];
    if (discord) {
      pills.push(`<span class="identity-pill identity-pill--discord">Discord @${escapeHtml(discord.username || 'linked')}</span>`);
    }
    if (fluxer) {
      pills.push(`<span class="identity-pill identity-pill--fluxer">Fluxer @${escapeHtml(fluxer.username || 'linked')}</span>`);
    }
    return pills.length ? `<div class="identity-pills">${pills.join('')}</div>` : '';
  }

  function actionButtons() {
    const discord = linkFor('discord');
    const fluxer = linkFor('fluxer');
    const buttons = [];
    if (!discord) {
      buttons.push(`<button type="button" class="discord-auth__button discord-auth__button--discord" data-link-discord>${copy.bindDiscord}</button>`);
    }
    if (!fluxer && fluxerEnabled) {
      buttons.push(`<button type="button" class="discord-auth__button discord-auth__button--fluxer" data-link-fluxer>${copy.bindFluxer}</button>`);
    }
    buttons.push(`<button type="button" class="discord-auth__link" data-discord-logout>${copy.signOut}</button>`);
    return `<div class="discord-auth__actions">${buttons.join('')}</div>`;
  }

  function renderOne(container) {
    if (!required) {
      container.hidden = true;
      container.innerHTML = '';
      return;
    }

    container.hidden = false;
    const identity = identityFromSession();

    if (!ready) {
      container.className = 'discord-auth is-loading';
      container.innerHTML = `
        <div class="discord-auth__main">
          <span class="discord-auth__mark" aria-hidden="true">ID</span>
          <div class="discord-auth__copy"><b>${copy.loading}</b></div>
          <span class="discord-auth__spinner" aria-hidden="true"></span>
        </div>`;
      return;
    }

    if (lastError && !identity) {
      container.className = 'discord-auth is-error';
      container.innerHTML = `
        <div class="discord-auth__main">
          <span class="discord-auth__mark" aria-hidden="true">ID</span>
          <div class="discord-auth__copy"><b>${copy.unavailable}</b><p>${escapeHtml(lastError)}</p></div>
        </div>
        <div class="discord-auth__actions">
          <button type="button" class="discord-auth__button discord-auth__button--discord" data-discord-login>${copy.discordButton}</button>
          ${fluxerEnabled ? `<button type="button" class="discord-auth__button discord-auth__button--fluxer" data-fluxer-login>${copy.fluxerButton}</button>` : ''}
        </div>`;
      return;
    }

    if (identity) {
      const avatar = identity.avatarUrl
        ? `<img class="discord-auth__avatar" src="${escapeHtml(identity.avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : `<span class="discord-auth__avatar discord-auth__avatar--fallback" aria-hidden="true">${escapeHtml((identity.username || 'U').slice(0, 1).toUpperCase())}</span>`;
      container.className = 'discord-auth is-authed';
      container.innerHTML = `
        <div class="discord-auth__main">
          ${avatar}
          <div class="discord-auth__copy">
            <span class="discord-auth__eyebrow">IDENTITY / VERIFIED</span>
            <b>${escapeHtml(identity.username)}</b>
            <p>${copy.signedBody}</p>
            ${linksLoaded ? identityPills() : `<p>${copy.loading}</p>`}
            ${linkError ? `<p class="discord-auth__error-text">${escapeHtml(linkError)}</p>` : ''}
            ${notice ? `<p class="discord-auth__notice">${escapeHtml(notice)}</p>` : ''}
          </div>
        </div>
        ${linksLoaded ? actionButtons() : ''}`;
      return;
    }

    container.className = 'discord-auth is-signed-out';
    container.innerHTML = `
      <div class="discord-auth__main">
        <span class="discord-auth__mark" aria-hidden="true">ID</span>
        <div class="discord-auth__copy">
          <b>${copy.signInTitle}</b>
          <p>${copy.signInBody}</p>
        </div>
      </div>
      <div class="discord-auth__actions">
        <button type="button" class="discord-auth__button discord-auth__button--discord" data-discord-login>${copy.discordButton}</button>
        ${fluxerEnabled ? `<button type="button" class="discord-auth__button discord-auth__button--fluxer" data-fluxer-login>${copy.fluxerButton}</button>` : ''}
      </div>`;
  }

  function renderAll() {
    containers().forEach(renderOne);
  }

  function announce() {
    window.dispatchEvent(new CustomEvent('efb:identity-auth', {
      detail: {
        session,
        identity: identityFromSession(),
        links: identityLinks,
        ready,
        required
      }
    }));
  }

  async function applySession(nextSession) {
    session = nextSession || null;
    ready = true;
    if (session) {
      lastError = '';
      await loadIdentityLinks();
    } else {
      identityLinks = [];
      linksLoaded = true;
      linkError = '';
      setProvider('');
    }
    renderAll();
    announce();
  }

  async function syncSession() {
    if (!client) return null;
    try {
      const result = await client.auth.getSession();
      await applySession(result && result.data ? result.data.session : null);
    } catch (error) {
      ready = true;
      lastError = error && error.message ? error.message : copy.unavailable;
      renderAll();
      announce();
    }
    return session;
  }

  async function signInDiscord() {
    if (!client) {
      lastError = copy.unavailable;
      renderAll();
      return;
    }
    setProvider('discord');
    lastError = '';
    const result = await client.auth.signInWithOAuth({
      provider: 'discord',
      options: { redirectTo: pageUrl() }
    });
    if (result && result.error) {
      lastError = result.error.message || copy.loginError;
      renderAll();
    }
  }

  function signInFluxer() {
    if (!fluxerEnabled) {
      lastError = copy.fluxerEnglishBlocked;
      linkError = copy.fluxerEnglishBlocked;
      renderAll();
      return;
    }
    setProvider('fluxer');
    lastError = '';
    const url = `${functionsBase}/fluxer-oauth-start?mode=login&return_to=${encodeURIComponent(pageUrl())}`;
    window.location.assign(url);
  }

  async function getCurrentAccessToken() {
    const current = await syncSession();
    return current?.access_token || '';
  }

  async function linkFluxer() {
    if (!fluxerEnabled) {
      linkError = copy.fluxerEnglishBlocked;
      renderAll();
      return;
    }
    const token = await getCurrentAccessToken();
    if (!token) {
      lastError = copy.sessionError;
      renderAll();
      return;
    }
    try {
      const response = await fetch(`${functionsBase}/fluxer-oauth-start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ mode: 'link', return_to: pageUrl() })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.authorize_url) throw new Error(result.error || copy.fluxerStartError);
      window.location.assign(result.authorize_url);
    } catch (error) {
      linkError = error.message || copy.linkFluxerError;
      renderAll();
    }
  }

  async function linkDiscord() {
    if (!client || typeof client.auth.linkIdentity !== 'function') {
      lastError = copy.linkDiscordError;
      renderAll();
      return;
    }
    try {
      const result = await client.auth.linkIdentity({
        provider: 'discord',
        options: { redirectTo: pageUrl() }
      });
      if (result?.error) throw result.error;
      linkError = '';
      if (result?.data?.url) {
        window.location.assign(result.data.url);
        return;
      }
      await syncSession();
    } catch (error) {
      linkError = error.message || copy.linkDiscordError;
      renderAll();
    }
  }

  async function signOut() {
    if (!client) return;
    await client.auth.signOut();
    setProvider('');
    identityLinks = [];
    session = null;
    lastError = '';
    linkError = '';
    notice = '';
    ready = true;
    renderAll();
    announce();
  }

  async function handleFluxerReturn() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('fluxer_code');
    const link = params.get('fluxer_link');
    const providerError = params.get('fluxer_error');

    if (!code && !link && !providerError) return;

    if (!fluxerEnabled) {
      params.delete('fluxer_code');
      params.delete('fluxer_link');
      params.delete('fluxer_error');
      const clean = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${clean ? `?${clean}` : ''}${window.location.hash}`);
      lastError = copy.fluxerEnglishBlocked;
      linkError = copy.fluxerEnglishBlocked;
      renderAll();
      announce();
      return;
    }

    if (code) setProvider('fluxer');
    if (providerError) { lastError = copy.providerError; linkError = copy.providerError; }
    if (link === 'ok') notice = copy.fluxerLinked;

    params.delete('fluxer_code');
    params.delete('fluxer_link');
    params.delete('fluxer_error');
    const cleanQuery = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`);

    if (code) {
      try {
        const response = await fetch(`${functionsBase}/fluxer-session-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.access_token || !result.refresh_token) {
          throw new Error(result.error || copy.exchangeError);
        }
        await client.auth.setSession({
          access_token: result.access_token,
          refresh_token: result.refresh_token
        });
      } catch (error) {
        lastError = error.message || copy.exchangeError;
      }
    }

    if (link === 'ok') {
      linkError = '';
      await syncSession();
      notice = copy.fluxerLinked;
    }
    renderAll();
  }

  async function getRequiredIdentity() {
    const current = await syncSession();
    if (!current) throw new Error(copy.sessionError);
    if (!linksLoaded) await loadIdentityLinks();
    const identity = currentIdentity();
    if (!identity) throw new Error(copy.linkMissing);
    if (identity.authProvider !== 'discord' && identity.authProvider !== 'fluxer') {
      throw new Error(copy.identityMissing);
    }
    return identity;
  }

  document.addEventListener('submit', (event) => {
    if (!required) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-discord-gated]')) return;
    if (session) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const box = form.querySelector('[data-discord-auth]');
    if (!ready) lastError = copy.loading;
    renderAll();
    if (box) {
      const message = document.createElement('p');
      message.className = 'discord-auth__gate';
      message.textContent = copy.gate;
      box.querySelector('.discord-auth__main')?.appendChild(message);
      box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, true);

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-discord-login]')) {
      event.preventDefault();
      void signInDiscord();
      return;
    }
    if (event.target.closest('[data-fluxer-login]')) {
      event.preventDefault();
      signInFluxer();
      return;
    }
    if (event.target.closest('[data-link-fluxer]')) {
      event.preventDefault();
      void linkFluxer();
      return;
    }
    if (event.target.closest('[data-link-discord]')) {
      event.preventDefault();
      void linkDiscord();
      return;
    }
    if (event.target.closest('[data-discord-logout]')) {
      event.preventDefault();
      void signOut();
    }
  });

  function showFatal(message) {
    ready = true;
    lastError = message;
    renderAll();
    announce();
  }

  function callbackErrorFromUrl() {
    const query = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    return query.get('error_description') || hash.get('error_description') ||
      query.get('error') || hash.get('error') || '';
  }

  if (!required) {
    renderAll();
    window.EFB_AUTH = {
      required,
      client: null,
      ready: true,
      getSession: async () => null,
      getIdentity: () => null,
      getRequiredIdentity: async () => { throw new Error(copy.sessionError); },
      signInDiscord,
      signInFluxer,
      signOut
    };
    return;
  }

  if (!config.url || !config.key) {
    showFatal(copy.unavailable);
  } else if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    showFatal('Supabase Auth SDK 未能加载，请刷新页面。');
  } else {
    client = window.supabase.createClient(config.url, config.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'implicit'
      }
    });

    window.EFB_AUTH = {
      required,
      client,
      ready: () => ready,
      getSession: syncSession,
      getIdentity: () => identityFromSession(),
      getRequiredIdentity,
      signIn: signInDiscord,
      signInDiscord,
      signInFluxer,
      signOut
    };

    (async function boot() {
      try {
        client.auth.onAuthStateChange((event, nextSession) => {
          void applySession(nextSession);
        });

        await handleFluxerReturn();
        await syncSession();

        const oauthError = callbackErrorFromUrl();
        if (oauthError && !session) {
          lastError = oauthError;
          renderAll();
          announce();
        }

        const callbackPresent = /(?:[?#&](code|access_token|refresh_token)=)/.test(window.location.href);
        if (callbackPresent) {
          for (let i = 0; i < 14 && !session; i += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            await syncSession();
          }
        }
      } catch (error) {
        showFatal(error && error.message ? error.message : copy.unavailable);
      }

      window.addEventListener('focus', () => { void syncSession(); });
      window.addEventListener('pageshow', () => { void syncSession(); });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void syncSession();
      });
      window.setTimeout(() => { void syncSession(); }, 1500);
    })();
  }

  if (!window.EFB_AUTH) {
    window.EFB_AUTH = {
      required,
      client: null,
      ready: () => true,
      getSession: async () => null,
      getIdentity: () => null,
      getRequiredIdentity: async () => { throw new Error(copy.sessionError); },
      signInDiscord,
      signInFluxer,
      signOut
    };
  }
})();
