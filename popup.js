// popup.js - Controller for Japan VFS Extension Popup (MV3)

document.addEventListener('DOMContentLoaded', async () => {
  const API_BASE = 'http://127.0.0.1:8765';
  const lockScreen = document.getElementById('popupLockScreen');
  const mainBody = document.getElementById('popupMainBody');
  const lockCodeInp = document.getElementById('popupLockCode');
  const lockErr = document.getElementById('popupLockErr');
  const btnUnlock = document.getElementById('btnPopupUnlock');

  async function verifyPopupSession() {
    const st = await new Promise((r) => chrome.storage.local.get(['extAuthToken', 'extAuthExpiresAt'], r));
    const tok = st.extAuthToken || '';
    const exp = Number(st.extAuthExpiresAt || 0);
    if (!tok || !exp || Date.now() >= exp) {
      await new Promise((r) => chrome.storage.local.remove(['extAuthToken', 'extAuthExpiresAt'], r));
      return false;
    }
    try {
      const res = await fetch(`${API_BASE}/api/auth/extension-status?token=${encodeURIComponent(tok)}`);
      const data = await res.json();
      if (!data.valid) {
        await new Promise((r) => chrome.storage.local.remove(['extAuthToken', 'extAuthExpiresAt'], r));
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  let unlocked = await verifyPopupSession();
  if (!unlocked) {
    if (lockScreen) lockScreen.style.display = 'block';
    if (mainBody) mainBody.style.display = 'none';
    await new Promise((resolveDone) => {
      btnUnlock?.addEventListener('click', async () => {
        const code = (lockCodeInp?.value || '').trim();
        if (!code) return;
        if (lockErr) lockErr.style.display = 'none';
        btnUnlock.disabled = true;
        try {
          const res = await fetch(`${API_BASE}/api/auth/extension-login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || 'Invalid code');
          await new Promise((r) => chrome.storage.local.set({ extAuthToken: data.token, extAuthExpiresAt: data.expires_at }, r));
          if (lockScreen) lockScreen.style.display = 'none';
          if (mainBody) mainBody.style.display = 'block';
          resolveDone();
        } catch (e) {
          if (lockErr) {
            lockErr.textContent = e.message || 'Unlock failed';
            lockErr.style.display = 'block';
          }
        } finally {
          btnUnlock.disabled = false;
        }
      });
    });
  }
  const btnOpenDashboard = document.getElementById('btnOpenDashboard');
  const btnSyncClients = document.getElementById('btnSyncClients');
  const btnTogglePass = document.getElementById('btnTogglePass');
  const clientDropdown = document.getElementById('clientDropdown');
  const clientName = document.getElementById('clientName');
  const clientSurname = document.getElementById('clientSurname');
  const clientPassport = document.getElementById('clientPassport');
  const clientDob = document.getElementById('clientDob');
  const clientExpiry = document.getElementById('clientExpiry');
  const clientGender = document.getElementById('clientGender');
  const clientEmail = document.getElementById('clientEmail');
  const clientPhone = document.getElementById('clientPhone');

  const portalUser = document.getElementById('portalUser');
  const portalPass = document.getElementById('portalPass');

  const btnAutoLogin = document.getElementById('btnAutoLogin');
  const btnAutoBooking = document.getElementById('btnAutoBooking');
  const btnOpenPortal = document.getElementById('btnOpenPortal');
  const statusBox = document.getElementById('statusBox');
  const proxyPill = document.getElementById('proxyPill');
  const proxyLiveSummary = document.getElementById('proxyLiveSummary');
  const btnProxyToggle = document.getElementById('btnProxyToggle');
  const btnProxyTest = document.getElementById('btnProxyTest');
  const btnProxyRotate = document.getElementById('btnProxyRotate');

  let clientsCache = [];
  let activeClientId = '';
  let activeNationality = 'Pakistan';
  let activeVisaCategory = 'Temporary Visitor - Tourism (Sightseeing)';
  let currentProxyEnabled = false;

  function sendRuntimeMsg(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
        else resolve(resp || { ok: false });
      });
    });
  }

  function renderProxyBar(proxy, overrideIpInfo = null) {
    if (!proxyPill || !proxyLiveSummary || !btnProxyToggle) return;
    if (!proxy) {
      proxyPill.textContent = 'UNCONFIGURED';
      proxyPill.className = 'proxy-pill';
      proxyLiveSummary.textContent = 'Open Dashboard -> Sessions to set proxy.';
      return;
    }

    currentProxyEnabled = Boolean(proxy.enabled);
    const ipInfo = overrideIpInfo || proxy.lastIpInfo;
    const hasCreds = Boolean(proxy.username && proxy.hasPassword);

    if (proxy.lastError) {
      proxyPill.textContent = currentProxyEnabled ? 'ON (WARN)' : 'ERROR';
      proxyPill.className = 'proxy-pill err';
    } else if (currentProxyEnabled) {
      proxyPill.textContent = ipInfo && ipInfo.country ? `ON • ${ipInfo.country}` : 'ON • ACTIVE';
      proxyPill.className = 'proxy-pill on';
    } else {
      proxyPill.textContent = hasCreds ? 'OFF (READY)' : 'OFF';
      proxyPill.className = 'proxy-pill';
    }

    btnProxyToggle.textContent = currentProxyEnabled ? 'Turn OFF' : 'Turn ON';
    btnProxyToggle.className = currentProxyEnabled ? 'btn btn-outline' : 'btn btn-success';

    if (proxy.lastError) {
      proxyLiveSummary.textContent = proxy.lastError;
    } else if (currentProxyEnabled && ipInfo && ipInfo.ip) {
      const loc = [ipInfo.city, ipInfo.country].filter(Boolean).join(', ');
      proxyLiveSummary.textContent = `IP: ${ipInfo.ip} (${loc || 'Active'}) • ${proxy.host}:${proxy.port}`;
    } else if (hasCreds) {
      proxyLiveSummary.textContent = `${proxy.host}:${proxy.port} (${proxy.city || 'pk'})${currentProxyEnabled ? ' — Click Test IP' : ' — Ready (Click Turn ON)'}`;
    } else {
      proxyLiveSummary.textContent = 'No credentials yet — open Dashboard -> Sessions.';
    }
  }

  async function refreshPopupProxy() {
    const resp = await sendRuntimeMsg({ action: 'PROXY_GET_STATE' });
    if (resp && resp.ok) renderProxyBar(resp.proxy);
    else renderProxyBar(null);
  }

  function setStatus(msg, type = 'neutral') {
    statusBox.textContent = msg;
    if (type === 'ok' || type === true) statusBox.className = 'status-box ok';
    else if (type === 'err') statusBox.className = 'status-box err';
    else statusBox.className = 'status-box';
  }

  function toFormDate(dateStr) {
    if (!dateStr) return '';
    const trimmed = String(dateStr).trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const parts = trimmed.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : trimmed;
  }

  function normalizeClientRecord(raw) {
    const full = (raw.full_name || `${raw.first_name || raw.name || ''} ${raw.last_name || raw.surname || ''}`).trim();
    const parts = full.split(/\s+/).filter(Boolean);
    const first = (raw.first_name || raw.name || parts[0] || '').toUpperCase();
    const last = (raw.last_name || raw.surname || (parts.length > 1 ? parts.slice(1).join(' ') : '')).toUpperCase();
    return {
      id: raw.id || '',
      name: first,
      surname: last,
      passport: raw.passport_number || raw.passport || '',
      dob: toFormDate(raw.dob || ''),
      expiry: toFormDate(raw.passport_expiry_date || raw.expiry || ''),
      gender: raw.gender || 'Male',
      nationality: raw.nationality || 'Pakistan',
      visa_category: raw.visa_category || 'Temporary Visitor - Tourism (Sightseeing)',
      email: raw.email || '',
      phone: raw.phone || '',
      portal_username: raw.portal_username || raw.u || '',
      portal_password: raw.portal_password || raw.p || ''
    };
  }

  function applyClientToInputs(c) {
    if (!c) return;
    activeClientId = c.id || '';
    activeNationality = c.nationality || 'Pakistan';
    activeVisaCategory = c.visa_category || activeVisaCategory;
    clientName.value = c.name || '';
    clientSurname.value = c.surname || '';
    clientPassport.value = c.passport || '';
    clientDob.value = c.dob || '';
    clientExpiry.value = c.expiry || '';
    clientGender.value = c.gender === 'Female' ? 'Female' : 'Male';
    clientEmail.value = c.email || '';
    clientPhone.value = c.phone || '';
    if (c.portal_username !== undefined && c.portal_username !== '') portalUser.value = c.portal_username;
    if (c.portal_password !== undefined && c.portal_password !== '') portalPass.value = c.portal_password;
  }

  function renderClientDropdown(selectedId = '') {
    clientDropdown.innerHTML = '';
    if (!clientsCache.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '-- Manual entry (backend offline) --';
      clientDropdown.appendChild(opt);
      return;
    }

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = `-- Choose from ${clientsCache.length} client(s) --`;
    clientDropdown.appendChild(placeholder);

    clientsCache.forEach((raw, idx) => {
      const norm = normalizeClientRecord(raw);
      const opt = document.createElement('option');
      opt.value = String(idx);
      const labelName = `${norm.name} ${norm.surname}`.trim() || norm.id || 'Client';
      opt.textContent = `${labelName} (${norm.passport || 'No Passport'})`;
      if (selectedId && norm.id === selectedId) {
        opt.selected = true;
      }
      clientDropdown.appendChild(opt);
    });
  }

  function persistData() {
    const activeClient = {
      id: activeClientId,
      name: clientName.value.trim(),
      surname: clientSurname.value.trim(),
      passport: clientPassport.value.trim(),
      dob: clientDob.value.trim(),
      expiry: clientExpiry.value.trim(),
      gender: clientGender.value,
      nationality: activeNationality || 'Pakistan',
      visa_category: activeVisaCategory || 'Temporary Visitor - Tourism (Sightseeing)',
      email: clientEmail.value.trim(),
      phone: clientPhone.value.trim(),
      location: 'Islamabad'
    };

    const portalCredentials = {
      u: portalUser.value.trim(),
      p: portalPass.value.trim()
    };

    chrome.storage.local.set({ activeClient, portalCredentials });
  }

  async function syncClientsFromBackend(showToast = false) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch('http://127.0.0.1:8765/api/clients?limit=100', { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.clients)) {
        clientsCache = data.clients;
        await chrome.storage.local.set({ clientList: clientsCache });
        renderClientDropdown(activeClientId);
        if (showToast) setStatus(`Synced ${clientsCache.length} client(s) from backend.`, 'ok');
      }
    } catch (e) {
      if (showToast) setStatus('Backend offline — using cached storage.', 'err');
    }
  }

  btnOpenDashboard.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
  });

  if (btnProxyToggle) {
    btnProxyToggle.addEventListener('click', async () => {
      btnProxyToggle.disabled = true;
      setStatus(currentProxyEnabled ? 'Disabling proxy...' : 'Enabling Pakistan proxy...');
      const resp = await sendRuntimeMsg({ action: 'PROXY_TOGGLE', enabled: !currentProxyEnabled });
      btnProxyToggle.disabled = false;
      if (!resp || !resp.ok) {
        setStatus((resp && resp.error) || 'Open Dashboard -> Sessions to save proxy credentials.', 'err');
        return;
      }
      renderProxyBar(resp.proxy);
      if (resp.proxy.enabled) {
        setStatus('Proxy ON — testing live IP...', 'ok');
        const ipRes = await sendRuntimeMsg({ action: 'PROXY_TEST_IP' });
        if (ipRes && ipRes.ok) {
          renderProxyBar(ipRes.proxy, ipRes.ipInfo);
          setStatus(`Live IP: ${ipRes.ipInfo.ip} (${ipRes.ipInfo.city}, ${ipRes.ipInfo.country})`, 'ok');
        } else {
          renderProxyBar(ipRes && ipRes.proxy ? ipRes.proxy : resp.proxy);
          setStatus((ipRes && ipRes.error) || 'Proxy ON (IP check failed)', 'err');
        }
      } else {
        setStatus('Chrome Proxy turned OFF (Direct connection).');
      }
    });
  }

  if (btnProxyTest) {
    btnProxyTest.addEventListener('click', async () => {
      btnProxyTest.disabled = true;
      setStatus('Testing live Chrome IP...');
      const resp = await sendRuntimeMsg({ action: 'PROXY_TEST_IP' });
      btnProxyTest.disabled = false;
      if (resp && resp.ok) {
        renderProxyBar(resp.proxy, resp.ipInfo);
        setStatus(`Live IP: ${resp.ipInfo.ip} (${resp.ipInfo.city}, ${resp.ipInfo.country}) • ${resp.ipInfo.latencyMs}ms`, 'ok');
      } else {
        renderProxyBar(resp && resp.proxy);
        setStatus((resp && resp.error) || 'IP test failed.', 'err');
      }
    });
  }

  if (btnProxyRotate) {
    btnProxyRotate.addEventListener('click', async () => {
      btnProxyRotate.disabled = true;
      setStatus('Rotating Islamabad sticky IP...');
      const resp = await sendRuntimeMsg({ action: 'PROXY_ROTATE_SESSION' });
      btnProxyRotate.disabled = false;
      if (resp && resp.ok) {
        const ipInfo = resp.ipResult && resp.ipResult.ok ? resp.ipResult.ipInfo : null;
        renderProxyBar(resp.proxy, ipInfo);
        if (ipInfo) {
          setStatus(`New IP: ${ipInfo.ip} (${ipInfo.city}, ${ipInfo.country})`, 'ok');
        } else {
          setStatus(`Session rotated to ${resp.proxy.sessionId}.`, 'ok');
        }
      } else {
        setStatus((resp && resp.error) || 'Rotate failed.', 'err');
      }
    });
  }

  refreshPopupProxy();

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.chromeProxyConfig || changes.lastProxyError || changes.lastProxyIpInfo)) {
        refreshPopupProxy();
      }
    });
  }

  btnTogglePass.addEventListener('click', () => {
    if (portalPass.type === 'password') {
      portalPass.type = 'text';
      btnTogglePass.textContent = 'Hide';
    } else {
      portalPass.type = 'password';
      btnTogglePass.textContent = 'Show';
    }
  });

  btnSyncClients.addEventListener('click', () => syncClientsFromBackend(true));

  clientDropdown.addEventListener('change', () => {
    const idxStr = clientDropdown.value;
    if (idxStr === '') return;
    const raw = clientsCache[Number(idxStr)];
    if (!raw) return;
    const norm = normalizeClientRecord(raw);
    applyClientToInputs(norm);
    persistData();
    setStatus(`Selected: ${norm.name} ${norm.surname}`.trim(), 'ok');
  });

  // Load initial storage state
  try {
    const data = await chrome.storage.local.get(['activeClient', 'portalCredentials', 'clientList']);
    if (Array.isArray(data.clientList)) {
      clientsCache = data.clientList;
    }
    if (data.activeClient) {
      applyClientToInputs(normalizeClientRecord(data.activeClient));
    }
    if (data.portalCredentials) {
      if (data.portalCredentials.u) portalUser.value = data.portalCredentials.u;
      if (data.portalCredentials.p) portalPass.value = data.portalCredentials.p;
    }
    renderClientDropdown(activeClientId);
  } catch (e) {}

  // Try silent background refresh from local backend
  syncClientsFromBackend(false);

  [clientName, clientSurname, clientPassport, clientDob, clientExpiry, clientGender, clientEmail, clientPhone, portalUser, portalPass].forEach((el) => {
    el.addEventListener('input', persistData);
    el.addEventListener('change', persistData);
  });

  btnOpenPortal.addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://visa.vfsglobal.com/pak/en/jpn/login' });
    setStatus('Opening VFS Japan Portal...', 'ok');
  });

  async function waitForTabComplete(tabId, timeoutMs = 12000) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }, timeoutMs);

      function listener(updatedId, info) {
        if (updatedId === tabId && info.status === 'complete' && !done) {
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  async function getOrOpenVfsTab() {
    const tabs = await chrome.tabs.query({});
    const vfsTab = tabs.find((t) => t.url && t.url.includes('vfsglobal.com'));
    if (vfsTab) {
      await chrome.tabs.update(vfsTab.id, { active: true });
      return vfsTab;
    }
    const newTab = await chrome.tabs.create({ url: 'https://visa.vfsglobal.com/pak/en/jpn/login' });
    if (newTab && newTab.id) {
      await waitForTabComplete(newTab.id);
    }
    return newTab;
  }

  btnAutoLogin.addEventListener('click', async () => {
    const u = portalUser.value.trim();
    const p = portalPass.value.trim();
    if (!u || !p) {
      setStatus('Enter both portal username and password first.', 'err');
      return;
    }

    persistData();
    setStatus('Focusing VFS Japan Portal...');

    const tab = await getOrOpenVfsTab();
    if (!tab || !tab.id) {
      setStatus('Unable to open VFS Japan tab.', 'err');
      return;
    }

    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (usernameVal, passwordVal) => {
          function setNativeValue(element, value) {
            if (!element) return false;
            element.focus();
            const proto = Object.getPrototypeOf(element);
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(element, value);
            else element.value = value;
            if (element._valueTracker) element._valueTracker.setValue('');
            ['input', 'change', 'blur'].forEach((evtType) => {
              element.dispatchEvent(new Event(evtType, { bubbles: true, cancelable: true }));
            });
            return true;
          }

          const passEl = document.querySelector('input[type="password"]');
          if (!passEl) return { ok: false, msg: 'Login password field not found on active page.' };

          const userSelectors = ['#username', 'input[name="username"]', 'input[id*="user" i]', 'input[type="email"]', 'input[type="text"]'];
          let uInput = null;
          for (const s of userSelectors) {
            const cand = document.querySelector(s);
            if (cand && cand !== passEl) {
              uInput = cand;
              break;
            }
          }

          const uOk = setNativeValue(uInput, usernameVal);
          const pOk = setNativeValue(passEl, passwordVal);
          return { ok: uOk && pOk, msg: uOk && pOk ? 'Login fields filled.' : 'Username field missing.' };
        },
        args: [u, p]
      });

      const res = results && results[0] && results[0].result;
      if (res && res.ok) {
        setStatus('Email & Password filled. Complete verification & Sign in.', 'ok');
      } else {
        setStatus((res && res.msg) || 'Open VFS Japan login page first.', 'err');
      }
    } catch (err) {
      setStatus('Error: ' + err.message, 'err');
    }
  });

  btnAutoBooking.addEventListener('click', async () => {
    persistData();
    setStatus('Focusing VFS Japan Portal...');

    const tab = await getOrOpenVfsTab();
    if (!tab || !tab.id) {
      setStatus('Unable to open VFS Japan tab.', 'err');
      return;
    }

    try {
      // Ask content.js directly first so unified header-matched logic runs
      const response = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { action: 'REFILL_ACTIVE_CLIENT' }, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp);
        });
      });

      if (response && response.ok) {
        setStatus('Auto-fill triggered on VFS Japan page!', 'ok');
        return;
      }

      // Fallback direct script check if content script wasn't attached yet
      const clientData = {
        name: clientName.value.trim(),
        surname: clientSurname.value.trim(),
        passport: clientPassport.value.trim(),
        dob: clientDob.value.trim(),
        expiry: clientExpiry.value.trim(),
        gender: clientGender.value,
        nationality: activeNationality || 'Pakistan',
        email: clientEmail.value.trim(),
        phone: clientPhone.value.trim()
      };

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (client) => {
          const table = Array.from(document.querySelectorAll('table')).find((t) =>
            (t.textContent || '').toLowerCase().includes('surname')
          );
          if (!table) return { ok: false, msg: 'Booking form table not found on this page.' };

          function setNativeValue(element, value) {
            if (!element || !value) return false;
            element.focus();
            const proto = Object.getPrototypeOf(element);
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(element, value);
            else element.value = value;
            ['input', 'change', 'blur'].forEach((evtType) => {
              element.dispatchEvent(new Event(evtType, { bubbles: true, cancelable: true }));
            });
            return true;
          }

          const headerRow = table.querySelector('thead tr') || table.querySelector('tr');
          const ths = Array.from(headerRow.querySelectorAll('th, td')).map((el) => (el.textContent || '').trim().toLowerCase());
          const firstRow = table.querySelector('tbody tr') || table.querySelectorAll('tr')[1];
          if (!firstRow) return { ok: false, msg: 'No table row found.' };
          const tds = Array.from(firstRow.querySelectorAll('td'));

          let filled = 0;
          ths.forEach((h, idx) => {
            const td = tds[idx];
            if (!td) return;
            const input = td.querySelector('input[type="text"], input[type="date"], input:not([type="hidden"])');
            if (h.includes('surname') && setNativeValue(input, client.surname)) filled++;
            else if (h.includes('name') && !h.includes('surname') && setNativeValue(input, client.name)) filled++;
            else if ((h.includes('birth') || h.includes('dob')) && setNativeValue(input, client.dob)) filled++;
            else if (h.includes('passport') && !h.includes('expir') && setNativeValue(input, client.passport)) filled++;
            else if (h.includes('expir') && setNativeValue(input, client.expiry)) filled++;
          });

          return { ok: filled > 0, msg: filled > 0 ? `Filled ${filled} fields.` : 'No matching fields found.' };
        },
        args: [clientData]
      });

      const res = results && results[0] && results[0].result;
      if (res && res.ok) setStatus(res.msg, 'ok');
      else setStatus((res && res.msg) || 'Please navigate to appointment form first.', 'err');
    } catch (err) {
      setStatus('Error: ' + err.message, 'err');
    }
  });
});
