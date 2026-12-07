// background.js - Japan VFS Global Visa Assistant Service Worker (MV3)

const DEFAULT_API_BASE = 'http://127.0.0.1:8765';

async function getApiContext() {
  const data = await new Promise((resolve) => {
    chrome.storage.local.get(['apiBaseUrl', 'extAuthToken'], resolve);
  });
  const base = String(data.apiBaseUrl || DEFAULT_API_BASE).trim().replace(/\/+$/, '') || DEFAULT_API_BASE;
  const headers = {};
  if (data.extAuthToken) {
    headers['X-Extension-Token'] = data.extAuthToken;
  }
  return { base, headers };
}

const DEFAULT_PROXY_CONFIG = {
  enabled: false,
  scheme: 'http',
  host: 'pk.decodo.com',
  port: 10001,
  username: '',
  password: '',
  country: 'pk',
  city: 'pakistan',
  sessionDuration: 10,
  sessionId: 'vfsbel10001',
  routingMode: 'vfs_only' // 'vfs_only' | 'all'
};

let cachedProxyConfig = null;
let bootstrappingPromise = null;
const proxyAuthAttempts = new Map();

function sanitizeHostInput(rawHost) {
  return String(rawHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^socks5?:\/\//i, '')
    .replace(/\/+$/, '');
}

function parseDecodoUsername(rawUser) {
  const val = String(rawUser || '').trim();
  if (!val) return { username: '' };
  const match = val.match(/^user-([^-]+)(.*)$/);
  if (!match) return { username: val };
  const parsed = { username: match[1] };
  const rest = match[2] || '';
  const cMatch = rest.match(/-country-([a-zA-Z]+)/);
  if (cMatch) parsed.country = cMatch[1].toLowerCase();
  const cityMatch = rest.match(/-city-([a-zA-Z0-9_]+)/);
  if (cityMatch) parsed.city = cityMatch[1].toLowerCase();
  const sidMatch = rest.match(/-session-([a-zA-Z0-9_]+)/);
  if (sidMatch) parsed.sessionId = sidMatch[1];
  const durMatch = rest.match(/-sessionduration-(\d+)/);
  if (durMatch) parsed.sessionDuration = Number(durMatch[1]);
  return parsed;
}

function parseProxyEndpointString(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  // Format: http://user:pass@host:port
  const urlMatch = raw.match(/^(?:(https?|socks5):\/\/)?([^:@\s]+):([^@\s]+)@([^:\s/]+):(\d{2,5})\/?$/i);
  if (urlMatch) {
    const uParsed = parseDecodoUsername(urlMatch[2]);
    return {
      scheme: (urlMatch[1] || 'http').toLowerCase(),
      username: uParsed.username,
      password: urlMatch[3],
      host: sanitizeHostInput(urlMatch[4]),
      port: Number(urlMatch[5]),
      ...(uParsed.country ? { country: uParsed.country } : {}),
      ...(uParsed.city ? { city: uParsed.city } : {}),
      ...(uParsed.sessionId ? { sessionId: uParsed.sessionId } : {}),
      ...(uParsed.sessionDuration ? { sessionDuration: uParsed.sessionDuration } : {})
    };
  }

  // Format: host:port:user:pass
  const colonParts = raw.split(':');
  if (colonParts.length >= 4 && /^\d{2,5}$/.test(colonParts[1].trim())) {
    const uParsed = parseDecodoUsername(colonParts[2]);
    return {
      scheme: 'http',
      host: sanitizeHostInput(colonParts[0]),
      port: Number(colonParts[1].trim()),
      username: uParsed.username,
      password: colonParts.slice(3).join(':').trim(),
      ...(uParsed.country ? { country: uParsed.country } : {}),
      ...(uParsed.city ? { city: uParsed.city } : {}),
      ...(uParsed.sessionId ? { sessionId: uParsed.sessionId } : {}),
      ...(uParsed.sessionDuration ? { sessionDuration: uParsed.sessionDuration } : {})
    };
  }

  // Format: host:port
  if (colonParts.length === 2 && /^\d{2,5}$/.test(colonParts[1].trim())) {
    return {
      scheme: 'http',
      host: sanitizeHostInput(colonParts[0]),
      port: Number(colonParts[1].trim())
    };
  }

  return null;
}

function buildEffectiveUsername(cfg) {
  const base = String(cfg?.username || '').trim();
  if (!base) return '';
  if (base.startsWith('user-')) return base;

  const host = sanitizeHostInput(cfg.host).toLowerCase();
  const port = Number(cfg.port) || 0;
  const isDecodoBackconnect = host === 'gate.decodo.com' && port === 7000;
  if (!isDecodoBackconnect) return base;

  const country = String(cfg.country || '').trim().toLowerCase();
  const city = String(cfg.city || '').trim().toLowerCase().replace(/\s+/g, '_');
  const sid = String(cfg.sessionId || 'gvcisb1').trim().replace(/[^a-zA-Z0-9_]/g, '');
  const dur = Math.max(0, Math.min(1440, Number(cfg.sessionDuration) || 0));

  let out = `user-${base}`;
  if (country) out += `-country-${country}`;
  if (city) out += `-city-${city}`;
  if (dur > 0 && sid) out += `-session-${sid}-sessionduration-${dur}`;
  return out;
}

function normalizeProxyConfig(input = {}, prev = DEFAULT_PROXY_CONFIG) {
  const merged = { ...DEFAULT_PROXY_CONFIG, ...(prev || {}), ...(input || {}) };
  if (input.username !== undefined && String(input.username).trim().startsWith('user-')) {
    const parsedU = parseDecodoUsername(input.username);
    merged.username = parsedU.username;
    if (parsedU.country && !input.country) merged.country = parsedU.country;
    if (parsedU.city && !input.city) merged.city = parsedU.city;
    if (parsedU.sessionId && !input.sessionId) merged.sessionId = parsedU.sessionId;
    if (parsedU.sessionDuration && !input.sessionDuration) merged.sessionDuration = parsedU.sessionDuration;
  }
  if ((input.password === undefined || input.password === '') && prev && prev.password && !input.clearPassword) {
    merged.password = prev.password;
  }
  merged.host = sanitizeHostInput(merged.host) || DEFAULT_PROXY_CONFIG.host;
  if (merged.host.toLowerCase().endsWith('decodo.com') && merged.host.toLowerCase() !== 'gate.decodo.com') {
    merged.host = 'pk.decodo.com';
  }
  merged.port = Math.max(1, Math.min(65535, Number(merged.port) || DEFAULT_PROXY_CONFIG.port));
  merged.scheme = ['http', 'https', 'socks5'].includes(String(merged.scheme || '').toLowerCase())
    ? String(merged.scheme).toLowerCase()
    : 'http';
  merged.country = 'pk'; // Pakistan-only IPs enforced
  merged.city = String(merged.city || 'pakistan').trim().toLowerCase() || 'pakistan';
  merged.sessionDuration = Math.max(0, Math.min(1440, Number(merged.sessionDuration ?? 60)));
  merged.sessionId = String(merged.sessionId || 'vfsbel1').trim() || 'vfsbel1';
  merged.routingMode = (merged.routingMode === 'vfs_only' || merged.routingMode === 'gvc_only') ? 'vfs_only' : 'all';
  merged.enabled = Boolean(merged.enabled);
  delete merged.clearPassword;
  return merged;
}

function buildPacScript(host, port) {
  const safeHost = sanitizeHostInput(host);
  const safePort = Number(port) || 7000;
  return `function FindProxyForURL(url, host) {
  if (
    isPlainHostName(host) ||
    shExpMatch(host, "127.*") ||
    shExpMatch(host, "localhost") ||
    shExpMatch(host, "*.local")
  ) {
    return "DIRECT";
  }
  if (
    dnsDomainIs(host, "vfsglobal.com") ||
    shExpMatch(host, "*.vfsglobal.com") ||
    host === "ipinfo.io" ||
    host === "ip.decodo.com" ||
    host === "api.ipify.org"
  ) {
    return "PROXY ${safeHost}:${safePort}";
  }
  if (
    host === "decodo.com" ||
    host === "dashboard.decodo.com" ||
    host === "auth.decodo.com" ||
    host === "checkout.decodo.com" ||
    host === "api.decodo.com"
  ) {
    return "DIRECT";
  }
  return "DIRECT";
}`;
}

let lastAuth407At = 0;

function applyProxySettings(cfg) {
  return new Promise((resolve) => {
    cachedProxyConfig = cfg;
    lastAuth407At = 0;
    chrome.storage.local.set({ chromeProxyConfig: cfg, lastProxyError: '' }, () => {
      if (!cfg.enabled || !cfg.host || !cfg.port) {
        chrome.proxy.settings.clear({ scope: 'regular' }, () => {
          resolve({ ok: true, applied: false, error: chrome.runtime.lastError?.message || '' });
        });
        return;
      }

      const value = (cfg.routingMode === 'vfs_only' || cfg.routingMode === 'gvc_only')
        ? {
            mode: 'pac_script',
            pacScript: { data: buildPacScript(cfg.host, cfg.port) }
          }
        : {
            mode: 'fixed_servers',
            rules: {
              singleProxy: {
                scheme: cfg.scheme || 'http',
                host: cfg.host,
                port: Number(cfg.port)
              },
              bypassList: ['127.0.0.1', 'localhost', '*.local', '<local>', 'decodo.com', 'dashboard.decodo.com', 'auth.decodo.com', 'checkout.decodo.com']
            }
          };

      chrome.proxy.settings.set({ value, scope: 'regular' }, () => {
        resolve({
          ok: !chrome.runtime.lastError,
          applied: !chrome.runtime.lastError,
          error: chrome.runtime.lastError?.message || ''
        });
      });
    });
  });
}

let autoDisableInProgress = false;
async function disableProxyWithReason(reason) {
  if (autoDisableInProgress) return;
  autoDisableInProgress = true;
  try {
    const st = await loadProxyState();
    const disabledCfg = normalizeProxyConfig({ enabled: false }, st.config);
    cachedProxyConfig = disabledCfg;
    await new Promise((resolve) => {
      chrome.proxy.settings.clear({ scope: 'regular' }, () => {
        chrome.storage.local.set(
          { chromeProxyConfig: disabledCfg, lastProxyError: reason || '' },
          resolve
        );
      });
    });
  } finally {
    autoDisableInProgress = false;
  }
}

function loadProxyState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['chromeProxyConfig', 'lastProxyError', 'lastProxyIpInfo'], (data) => {
      const cfg = normalizeProxyConfig({}, data.chromeProxyConfig || DEFAULT_PROXY_CONFIG);
      cachedProxyConfig = cfg;
      resolve({
        config: cfg,
        lastError: data.lastProxyError || '',
        lastIpInfo: data.lastProxyIpInfo || null
      });
    });
  });
}

function toPublicProxyState(state) {
  const cfg = state.config || DEFAULT_PROXY_CONFIG;
  const { password, ...safeCfg } = cfg;
  return {
    ...safeCfg,
    hasPassword: Boolean(password),
    effectiveUsername: buildEffectiveUsername(cfg),
    lastError: state.lastError || '',
    lastIpInfo: state.lastIpInfo || null
  };
}

async function bootstrapProxyFromBackend(autoEnable = true) {
  if (bootstrappingPromise) return bootstrappingPromise;
  bootstrappingPromise = (async () => {
    const state = await loadProxyState();
    if (state.config.username && state.config.password) {
      if (state.config.enabled) {
        await applyProxySettings(state.config);
      }
      return { bootstrapped: false, state };
    }

    try {
      const { base, headers } = await getApiContext();
      const listRes = await fetch(`${base}/api/network/configs`, { headers });
      if (!listRes.ok) throw new Error(`HTTP ${listRes.status}`);
      const configs = await listRes.json();
      const storedActive = await new Promise((r) => chrome.storage.local.get(['activeClient'], (d) => r(d.activeClient || null)));
      const activeCid = storedActive && storedActive.id ? storedActive.id : '';
      const validConfigs = Array.isArray(configs)
        ? configs.filter((c) => c.proxy_server && c.proxy_username && c.has_password)
        : [];
      const configured = (activeCid && validConfigs.find((c) => c.client_id === activeCid)) || validConfigs[0] || null;
      if (!configured) return { bootstrapped: false, state };

      const detailRes = await fetch(
        `${base}/api/network/configs/${encodeURIComponent(configured.client_id)}/bootstrap`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: '{}'
        }
      );
      if (!detailRes.ok) throw new Error(`HTTP ${detailRes.status}`);
      const full = await detailRes.json();
      if (!full.proxy_server || !full.raw_password) return { bootstrapped: false, state };

      let host = 'pk.decodo.com';
      let port = 10001;
      let scheme = 'http';
      try {
        const uObj = new URL(full.proxy_server.includes('://') ? full.proxy_server : `http://${full.proxy_server}`);
        scheme = uObj.protocol.replace(':', '').toLowerCase() || 'http';
        host = uObj.hostname || host;
        port = Number(uObj.port) || port;
      } catch (e) {}

      const parsedUser = parseDecodoUsername(full.proxy_username);
      const nextCfg = normalizeProxyConfig({
        enabled: Boolean(autoEnable),
        scheme,
        host,
        port,
        username: parsedUser.username,
        password: full.raw_password,
        country: parsedUser.country || 'pk',
        city: parsedUser.city || 'pakistan',
        sessionDuration: parsedUser.sessionDuration || 10,
        sessionId: parsedUser.sessionId || `vfs${port}`,
        routingMode: state.config.routingMode || 'vfs_only'
      }, state.config);

      await applyProxySettings(nextCfg);
      const updated = await loadProxyState();
      return { bootstrapped: true, clientId: configured.client_id, state: updated };
    } catch (e) {
      return { bootstrapped: false, error: e.message || 'Backend unreachable', state };
    }
  })().finally(() => {
    bootstrappingPromise = null;
  });
  return bootstrappingPromise;
}

async function fetchIpInfoOnce(timeoutMs = 5000, expectProxy = false) {
  const t0 = Date.now();
  for (const url of ['https://ipinfo.io/json', 'https://ip.decodo.com/json']) {
    if (lastAuth407At && Date.now() - lastAuth407At < 15000) {
      throw new Error('HTTP 407 Proxy Authentication Required (Plan unpaid or quota exhausted)');
    }
    if (expectProxy && (!cachedProxyConfig || !cachedProxyConfig.enabled)) {
      throw new Error('HTTP 407 Proxy Authentication Required (Proxy disabled)');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (lastAuth407At && Date.now() - lastAuth407At < 15000) {
        throw new Error('HTTP 407 Proxy Authentication Required (Plan unpaid or quota exhausted)');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const ip = data.ip || (data.proxy && data.proxy.ip) || '';
      const city = data.city && typeof data.city === 'object' ? (data.city.name || '') : (data.city || '');
      const region = data.city && typeof data.city === 'object' ? (data.city.state || '') : (data.region || '');
      const country = data.country && typeof data.country === 'object' ? (data.country.code || '') : (data.country || '');
      const org = data.isp && typeof data.isp === 'object' ? (data.isp.isp || '') : (data.org || '');
      if (ip) {
        return {
          ip,
          city,
          region,
          country,
          org,
          latencyMs: Date.now() - t0,
          checkedAt: new Date().toISOString()
        };
      }
    } catch (e) {
      if (lastAuth407At && Date.now() - lastAuth407At < 15000) {
        throw new Error('HTTP 407 Proxy Authentication Required (Plan unpaid or quota exhausted)');
      }
      if (url === 'https://ip.decodo.com/json') throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('IP probe returned empty result');
}

async function testChromeProxyIp(autoDisableOnFail = false) {
  const st0 = await loadProxyState();
  const startedEnabled = Boolean(st0.config && st0.config.enabled);
  try {
    const ipInfo = await fetchIpInfoOnce(4000, startedEnabled);
    if (startedEnabled && String(ipInfo.country || '').toUpperCase() !== 'PK') {
      throw new Error(`Non-Pakistan IP blocked: ${ipInfo.ip} (${ipInfo.country || 'Unknown'}) — Sirf Pakistan (PK) IPs allowed hain.`);
    }
    await new Promise((r) => chrome.storage.local.set({ lastProxyIpInfo: ipInfo, lastProxyError: '' }, r));
    return { ok: true, ipInfo };
  } catch (err) {
    const hitRecent407 = Boolean(lastAuth407At && Date.now() - lastAuth407At < 15000);
    const isAuthErr = hitRecent407 || String(err.message || '').includes('407') || String(err.message || '').toLowerCase().includes('auth');
    if (isAuthErr) {
      const reason = 'Decodo Proxy auto-turned OFF (HTTP 407 — subscription unpaid / balance khatam). Direct internet restored.';
      await disableProxyWithReason(reason);
      return { ok: false, error: reason, autoDisabled: true };
    }

    // Auto-failover 1 sticky port if Decodo residential peer drops tunnel
    const curPort = Number(st0.config.port) || 0;
    const isPortSticky = startedEnabled && sanitizeHostInput(st0.config.host).endsWith('decodo.com') && curPort >= 10000 && curPort < 19999;
    if (isPortSticky) {
      try {
        const nextPort = curPort + 1 > 10099 ? 10001 : curPort + 1;
        const nextCfg = normalizeProxyConfig({ port: nextPort }, st0.config);
        await applyProxySettings(nextCfg);
        await new Promise((r) => setTimeout(r, 150));
        const ipInfo = await fetchIpInfoOnce(3000, true);
        if (String(ipInfo.country || '').toUpperCase() !== 'PK') {
          throw new Error(`Non-Pakistan IP blocked: ${ipInfo.ip} (${ipInfo.country || 'Unknown'}) — Sirf Pakistan (PK) IPs allowed hain.`);
        }
        await new Promise((r) => chrome.storage.local.set({ lastProxyIpInfo: ipInfo, lastProxyError: '' }, r));
        return { ok: true, ipInfo, failedOverPort: nextPort };
      } catch (retryErr) {
        if (lastAuth407At && Date.now() - lastAuth407At < 15000) {
          const reason = 'Decodo Proxy auto-turned OFF (HTTP 407 — subscription unpaid / balance khatam). Direct internet restored.';
          await disableProxyWithReason(reason);
          return { ok: false, error: reason, autoDisabled: true };
        }
        err = retryErr;
      }
    }
    const finalMsg = err.name === 'AbortError' ? 'Proxy IP check timed out (proxy unreachable or unpaid)' : (err.message || 'IP check failed');
    if (autoDisableOnFail && startedEnabled) {
      const reason = `Decodo Proxy auto-turned OFF (${finalMsg}). Direct internet restored.`;
      await disableProxyWithReason(reason);
      return { ok: false, error: reason, autoDisabled: true };
    }
    await new Promise((r) => chrome.storage.local.set({ lastProxyError: finalMsg }, r));
    return { ok: false, error: finalMsg };
  }
}

// Warm cache cleanly on service worker startup
loadProxyState();

// Handle Proxy 407 Challenges asynchronously (MV3 webRequestAuthProvider)
if (chrome.webRequest && chrome.webRequest.onAuthRequired) {
  chrome.webRequest.onAuthRequired.addListener(
    (details, callback) => {
      if (!details.isProxy) {
        callback({});
        return;
      }

      const prevCount = proxyAuthAttempts.get(details.requestId) || 0;
      if (prevCount >= 2) {
        lastAuth407At = Date.now();
        proxyAuthAttempts.delete(details.requestId);
        disableProxyWithReason(
          'Decodo Proxy auto-turned OFF (HTTP 407 — plan unpaid ya data khatam). Normal internet aur dashboard.decodo.com open hain.'
        );
        callback({ cancel: true });
        return;
      }
      proxyAuthAttempts.set(details.requestId, prevCount + 1);

      const respondWithConfig = (cfg) => {
        const effUser = buildEffectiveUsername(cfg);
        if (!cfg || !cfg.enabled || !effUser || !cfg.password) {
          callback({});
          return;
        }
        callback({
          authCredentials: {
            username: effUser,
            password: cfg.password
          }
        });
      };

      if (cachedProxyConfig && cachedProxyConfig.username) {
        respondWithConfig(cachedProxyConfig);
      } else {
        loadProxyState().then((st) => respondWithConfig(st.config));
      }
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking']
  );

  const cleanupAttempt = (details) => {
    if (details && details.requestId) proxyAuthAttempts.delete(details.requestId);
  };
  chrome.webRequest.onCompleted.addListener(cleanupAttempt, { urls: ['<all_urls>'] });
  chrome.webRequest.onErrorOccurred.addListener(cleanupAttempt, { urls: ['<all_urls>'] });
}

async function verifyOrHealStartupProxy() {
  try {
    const boot = await bootstrapProxyFromBackend(false);
    const st = (boot && boot.state) || (await loadProxyState());
    if (st && st.config && st.config.enabled) {
      const check = await testChromeProxyIp(true);
      if (!check || !check.ok) {
        await disableProxyWithReason(
          'Decodo Proxy auto-turned OFF at startup (proxy unreachable / HTTP 407). Direct internet active.'
        );
      }
    }
  } catch (e) {}
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['extensionActive'], (data) => {
    if (data.extensionActive === undefined) {
      chrome.storage.local.set({ extensionActive: true });
    }
  });
  verifyOrHealStartupProxy();
});

chrome.runtime.onStartup.addListener(() => {
  verifyOrHealStartupProxy();
});

// Cross-component message passing handler
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) return false;

  if (request.action === 'PING') {
    sendResponse({ ok: true, status: 'PONG', time: Date.now() });
    return false;
  }

  if (request.action === 'GET_ACTIVE_CLIENT') {
    chrome.storage.local.get(['activeClient', 'portalCredentials', 'extensionActive'], (data) => {
      sendResponse({
        ok: true,
        activeClient: data.activeClient || null,
        portalCredentials: data.portalCredentials || null,
        extensionActive: data.extensionActive !== false
      });
    });
    return true;
  }

  if (request.action === 'SET_ACTIVE_CLIENT') {
    const payload = {};
    if (request.activeClient !== undefined) payload.activeClient = request.activeClient;
    if (request.portalCredentials !== undefined) payload.portalCredentials = request.portalCredentials;
    chrome.storage.local.set(payload, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ ok: true });
      }
    });
    return true;
  }

  if (request.action === 'SYNC_CLIENTS_FROM_API') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    getApiContext()
      .then(({ base, headers }) => fetch(`${base}/api/clients?limit=100`, { headers, signal: controller.signal }))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        const clients = Array.isArray(data.clients) ? data.clients : [];
        chrome.storage.local.set({ clientList: clients }, () => {
          sendResponse({ ok: true, clients });
        });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || 'API unreachable' });
      })
      .finally(() => clearTimeout(timer));
    return true;
  }

  if (request.action === 'PROXY_GET_STATE') {
    loadProxyState()
      .then((st) => {
        if (!st.config.username) {
          return bootstrapProxyFromBackend(false).then((res) => res.state);
        }
        return st;
      })
      .then((st) => sendResponse({ ok: true, proxy: toPublicProxyState(st) }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (request.action === 'PROXY_PARSE_STRING') {
    const parsed = parseProxyEndpointString(request.raw || '');
    sendResponse({ ok: Boolean(parsed), parsed });
    return false;
  }

  if (request.action === 'PROXY_SAVE_APPLY') {
    loadProxyState()
      .then(async (st) => {
        const incoming = { ...(request.config || {}) };
        if (request.preserveEnabled) {
          incoming.enabled = st.config.enabled;
        }
        const nextCfg = normalizeProxyConfig(incoming, st.config);
        const applied = await applyProxySettings(nextCfg);
        const updated = await loadProxyState();
        sendResponse({ ok: applied.ok, error: applied.error, proxy: toPublicProxyState(updated) });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (request.action === 'PROXY_TOGGLE') {
    loadProxyState()
      .then(async (st) => {
        let cfg = st.config;
        if (!cfg.username || !cfg.password) {
          const boot = await bootstrapProxyFromBackend(false);
          cfg = boot.state.config;
        }
        const targetEnabled = request.enabled !== undefined ? Boolean(request.enabled) : !cfg.enabled;
        if (targetEnabled && (!cfg.username || !cfg.password)) {
          sendResponse({ ok: false, error: 'Proxy username & password required first.' });
          return;
        }
        const nextCfg = normalizeProxyConfig({ enabled: targetEnabled }, cfg);
        const applied = await applyProxySettings(nextCfg);
        const updated = await loadProxyState();
        sendResponse({ ok: applied.ok, error: applied.error, proxy: toPublicProxyState(updated) });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (request.action === 'PROXY_ROTATE_SESSION') {
    loadProxyState()
      .then(async (st) => {
        const newSid = `vfspk${Math.floor(1000 + Math.random() * 9000)}`;
        const curPort = Number(st.config.port) || 10001;
        const isPortSticky = curPort >= 10000 && curPort < 19999;
        const nextPort = isPortSticky ? (curPort >= 10099 ? 10001 : curPort + 1) : curPort;
        const nextCfg = normalizeProxyConfig(
          { port: nextPort, sessionId: newSid, enabled: st.config.enabled },
          st.config
        );
        await applyProxySettings(nextCfg);
        await new Promise((r) => setTimeout(r, 250));
        const ipRes = nextCfg.enabled ? await testChromeProxyIp() : null;
        const updated = await loadProxyState();
        sendResponse({
          ok: true,
          proxy: toPublicProxyState(updated),
          ipResult: ipRes
        });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (request.action === 'PROXY_TEST_IP') {
    testChromeProxyIp(Boolean(request.autoDisableOnFail))
      .then(async (res) => {
        const st = await loadProxyState();
        sendResponse({ ...res, proxy: toPublicProxyState(st) });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (request.action === 'PROXY_SYNC_FROM_BACKEND') {
    bootstrapProxyFromBackend(Boolean(request.autoEnable))
      .then((res) => sendResponse({ ok: true, bootstrapped: res.bootstrapped, proxy: toPublicProxyState(res.state) }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});
