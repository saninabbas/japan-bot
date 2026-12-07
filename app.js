// GVC Visa Appointment Platform - Enterprise Frontend Controller (MV3 CSP-Safe)
const DEFAULT_API_BASE = 'http://127.0.0.1:8765';
let API_BASE = DEFAULT_API_BASE;

const App = {
  activeView: 'dashboard',
  calendarYear: 2026,
  calendarMonth: 12,
  selectedDate: '2026-12-02',
  clientsCache: [],
  appointmentsCache: [],
  selectedClientIds: new Set(),
  pollTimer: null,
  countdownTimer: null,
  pollInterval: 4000,
  maxPollInterval: 16000,
  currentPollInterval: 4000,

  _extUnlocked: false,
  _extToken: '',

  async init() {
    await this.loadApiBaseStorage();
    this.bindStaticEvents();
    this.bindDelegatedEvents();
    this.bindStorageSync();
    this.navigate('dashboard');
    const ok = await this.checkExtensionAuth();
    if (ok) {
      this.bootstrapExtensionApp();
    }
  },

  bootstrapExtensionApp() {
    if (this._extUnlocked) return;
    this._extUnlocked = true;
    this.loadCredentialsStatus();
    this.loadApiSettings();
    this.loadAdminAuthStatus();
    this.loadProxyGateway();
    this.startPolling();
    this.startCountdownTicker();
  },

  bindStorageSync() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (changes.chromeProxyConfig || changes.lastProxyError || changes.lastProxyIpInfo)) {
          this.sendExtensionMsg({ action: 'PROXY_GET_STATE' }).then((resp) => {
            if (resp && resp.ok) this.populateProxyForm(resp.proxy);
          });
        }
      });
    }
  },

  normalizeApiBase(raw) {
    const cleaned = String(raw || '').trim().replace(/\/+$/, '');
    if (!cleaned) return DEFAULT_API_BASE;
    if (!/^https?:\/\//i.test(cleaned)) return `https://${cleaned}`;
    return cleaned;
  },

  async loadApiBaseStorage() {
    try {
      const stored = await new Promise((resolve) => {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get(['apiBaseUrl'], resolve);
        } else {
          resolve({ apiBaseUrl: localStorage.getItem('apiBaseUrl') || '' });
        }
      });
      API_BASE = this.normalizeApiBase(stored.apiBaseUrl);
    } catch (_) {
      API_BASE = DEFAULT_API_BASE;
    }
    const loginInp = document.getElementById('ext-login-api-url');
    if (loginInp) loginInp.value = API_BASE;
    const settingsInp = document.getElementById('settings-api-base-url');
    if (settingsInp) settingsInp.value = API_BASE;
    return API_BASE;
  },

  async saveApiBaseStorage(rawUrl) {
    const normalized = this.normalizeApiBase(rawUrl);
    API_BASE = normalized;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await new Promise((r) => chrome.storage.local.set({ apiBaseUrl: normalized }, r));
    } else {
      localStorage.setItem('apiBaseUrl', normalized);
    }
    const loginInp = document.getElementById('ext-login-api-url');
    if (loginInp) loginInp.value = normalized;
    const settingsInp = document.getElementById('settings-api-base-url');
    if (settingsInp) settingsInp.value = normalized;
    return normalized;
  },

  // -------------------------------------------------------------------------
  // Network & Timeout Wrapper
  // -------------------------------------------------------------------------
  async apiFetch(path, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const headers = { ...(options.headers || {}) };
    if (this._extToken && !headers['X-Extension-Token']) {
      headers['X-Extension-Token'] = this._extToken;
    }
    try {
      const res = await fetch(url, { ...options, headers, signal: controller.signal });
      this.updateConnectionStatus(true);
      this.currentPollInterval = this.pollInterval;
      return res;
    } catch (err) {
      this.updateConnectionStatus(false);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },

  // -------------------------------------------------------------------------
  // Static & Delegated Event Binding (Zero Inline Handlers for MV3 CSP)
  // -------------------------------------------------------------------------
  bindStaticEvents() {
    // Mobile navigation drawer
    const mobileToggle = document.getElementById('mobile-nav-toggle');
    const sidebarClose = document.getElementById('sidebar-close-btn');
    const sidebarBackdrop = document.getElementById('sidebar-backdrop');
    if (mobileToggle) mobileToggle.addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
    if (sidebarClose) sidebarClose.addEventListener('click', () => document.body.classList.remove('sidebar-open'));
    if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', () => document.body.classList.remove('sidebar-open'));

    // Sidebar nav items
    document.querySelectorAll('.sidebar-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-view');
        if (view) {
          this.navigate(view);
          document.body.classList.remove('sidebar-open');
        }
      });
    });

    // Quick navigation buttons
    const headerPortalBtn = document.getElementById('header-portal-btn');
    if (headerPortalBtn) headerPortalBtn.addEventListener('click', () => this.navigate('sessions'));

    document.querySelectorAll('[data-nav-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-nav-target');
        if (target) this.navigate(target);
      });
    });

    // Filters (Client Management)
    const searchInput = document.getElementById('client-search-input');
    const statusSelect = document.getElementById('client-status-filter');
    const catSelect = document.getElementById('client-category-filter');
    let debounceTimer;
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => this.loadClients(), 250);
      });
    }
    if (statusSelect) statusSelect.addEventListener('change', () => this.loadClients());
    if (catSelect) catSelect.addEventListener('change', () => this.loadClients());

    // Client toolbar buttons
    const bindClick = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    };
    bindClick('btn-delete-selected', () => this.deleteSelectedClients());
    bindClick('btn-clear-all-clients', () => this.clearAllClientsConfirm());
    bindClick('btn-seed-sample-clients', () => this.seedSampleClients());
    bindClick('btn-export-clients-csv', () => this.exportClientsCSV());
    bindClick('btn-add-client', () => this.openClientModal());

    const selectAllChk = document.getElementById('select-all-clients-chk');
    if (selectAllChk) {
      selectAllChk.addEventListener('change', (e) => this.toggleSelectAllClients(e.target));
    }

    const csvInput = document.getElementById('client-csv-file');
    if (csvInput) {
      csvInput.addEventListener('change', (e) => this.importClientsCSV(e.target));
    }

    // Calendar controls
    bindClick('cal-prev-month', () => this.shiftCalendarMonth(-1));
    bindClick('cal-next-month', () => this.shiftCalendarMonth(1));
    const calCatFilter = document.getElementById('cal-category-filter');
    if (calCatFilter) calCatFilter.addEventListener('change', () => this.loadCalendar());

    // Release monitoring settings form
    const monitorForm = document.getElementById('monitor-settings-form');
    if (monitorForm) monitorForm.addEventListener('submit', (e) => this.saveMonitorSettings(e));

    // Sessions / Vault
    const vaultForm = document.getElementById('vault-credentials-form');
    if (vaultForm) vaultForm.addEventListener('submit', (e) => this.saveVaultCredentials(e));
    bindClick('vault-toggle-pass-btn', () => this.toggleVaultPasswordVisibility());
    bindClick('vault-save-btn', (e) => this.saveVaultCredentials(e));
    bindClick('vault-launch-btn', () => this.launchMasterPortalLogin());
    bindClick('vault-autofill-btn', () => this.autoFillActiveClientPortal());
    bindClick('vault-delete-btn', () => this.deleteVaultCredentials());
    bindClick('btn-refresh-sessions', () => this.loadSessions());

    // Proxy Gateway Controls
    bindClick('btn-proxy-parse', () => this.parseQuickProxyInput());
    bindClick('proxy-toggle-pass-btn', () => this.toggleProxyPasswordVisibility());
    bindClick('btn-proxy-enable', () => this.saveAndApplyChromeProxy(true));
    bindClick('btn-proxy-disable', () => this.toggleChromeProxyOff());
    bindClick('btn-proxy-save-backend', () => this.saveProxyToBackendClients());
    bindClick('btn-proxy-rotate', () => this.rotateProxySession());
    bindClick('btn-proxy-test-ip', () => this.testChromeProxyLive());
    bindClick('btn-proxy-test-backend', () => this.testBackendClientProxy());

    // Header & Settings Decodo Master ON/OFF Controls
    bindClick('header-proxy-pill', () => this.handleHeaderProxyPillClick());
    bindClick('btn-settings-proxy-on', () => this.toggleDecodoMasterProxy(true));
    bindClick('btn-settings-proxy-off', () => this.toggleDecodoMasterProxy(false));
    bindClick('btn-settings-proxy-test', () => this.testSettingsProxyLive());
    bindClick('btn-settings-goto-sessions', () => this.navigate('sessions'));
    const settingsChromeToggle = document.getElementById('settings-chrome-proxy-toggle');
    if (settingsChromeToggle) {
      settingsChromeToggle.addEventListener('change', (e) => this.toggleDecodoMasterProxy(e.target.checked));
    }
    const settingsRoutingSel = document.getElementById('settings-proxy-routing');
    if (settingsRoutingSel) {
      settingsRoutingSel.addEventListener('change', (e) => this.updateProxyRoutingScope(e.target.value));
    }
    const settingsBackendToggle = document.getElementById('settings-backend-proxy-toggle');
    if (settingsBackendToggle) {
      settingsBackendToggle.addEventListener('change', (e) => this.setBackendProxyEnabled(e.target.checked));
    }

    // Documents & Audit
    bindClick('btn-open-upload-doc', () => this.openUploadDocModal());
    bindClick('btn-refresh-audit', () => this.loadAuditLogs());

    // API Settings
    const apiForm = document.getElementById('api-settings-form');
    if (apiForm) apiForm.addEventListener('submit', (e) => this.saveApiSettings(e));

    // Client Modal
    bindClick('client-modal-close-btn', () => this.closeClientModal());
    bindClick('btn-cancel-client-modal', () => this.closeClientModal());
    bindClick('btn-toggle-client-pass', () => this.toggleClientPassVisibility());
    bindClick('btn-save-and-launch-client', (e) => this.saveAndLaunchClient(e));
    const clientForm = document.getElementById('client-form');
    if (clientForm) clientForm.addEventListener('submit', (e) => this.saveClientForm(e));
    const targetMonthSel = document.getElementById('form-target-month');
    if (targetMonthSel) targetMonthSel.addEventListener('change', (e) => this.handleTargetMonthChange(e.target.value));

    // Client 360 Detail Modal
    bindClick('cd-modal-close-btn', () => this.closeClientDetailModal());
    bindClick('cd-modal-cancel-btn', () => this.closeClientDetailModal());

    // Upload Document Modal
    bindClick('upload-modal-close-btn', () => this.closeUploadDocModal());
    bindClick('upload-modal-cancel-btn', () => this.closeUploadDocModal());
    const uploadDocForm = document.getElementById('upload-doc-form');
    if (uploadDocForm) uploadDocForm.addEventListener('submit', (e) => this.submitDocumentUpload(e));

    // Inspect Modal
    bindClick('inspect-modal-close-btn', () => this.closeInspectModal());
    bindClick('inspect-modal-cancel-btn', () => this.closeInspectModal());

    // Launch Assist Modal
    bindClick('launch-assist-close-btn', () => this.closeLaunchAssistModal());
    bindClick('launch-assist-cancel-btn', () => this.closeLaunchAssistModal());

    // Admin Panel Password & Lock
    bindClick('btn-admin-lock-now', () => this.logoutAdminPanel());
    const adminAuthChk = document.getElementById('settings-admin-auth-toggle');
    if (adminAuthChk) adminAuthChk.addEventListener('change', (e) => this.toggleAdminAuth(e.target.checked));
    const adminPassForm = document.getElementById('admin-change-password-form');
    if (adminPassForm) adminPassForm.addEventListener('submit', (e) => this.changeAdminPassword(e));

    // Extension 48h Access Code Lock
    bindClick('btn-ext-lock-now', () => this.logoutExtension());
    bindClick('ext-login-toggle-pass', () => {
      const inp = document.getElementById('ext-login-code');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    const extLoginForm = document.getElementById('ext-login-form');
    if (extLoginForm) extLoginForm.addEventListener('submit', (e) => this.loginExtension(e));
    const extChangeForm = document.getElementById('ext-change-code-form');
    if (extChangeForm) extChangeForm.addEventListener('submit', (e) => this.changeExtensionCode(e));

    // Settings Tab Password Lock & Server URL
    bindClick('btn-save-api-base', async () => {
      const inp = document.getElementById('settings-api-base-url');
      const saved = await this.saveApiBaseStorage(inp?.value || '');
      this.toast(`🌐 Server URL set to: ${saved}`, 'success');
      this.loadDashboardData();
      this.loadClients();
      this.loadProxyGateway();
    });
    bindClick('btn-reset-api-base', async () => {
      const saved = await this.saveApiBaseStorage(DEFAULT_API_BASE);
      this.toast(`🏠 Server URL reset to Local: ${saved}`, 'info');
      this.loadDashboardData();
      this.loadClients();
      this.loadProxyGateway();
    });
    bindClick('btn-settings-lock-tab', () => this.lockSettingsTab());
    bindClick('btn-rotate-webapp-code', () => this.rotateWebappCode());
    const smtpForm = document.getElementById('smtp-config-form');
    if (smtpForm) smtpForm.addEventListener('submit', (e) => this.saveSmtpConfig(e));
    bindClick('btn-copy-otp-webhook', () => this.copyOtpWebhookUrl());
    bindClick('btn-rotate-otp-webhook', () => this.rotateOtpWebhookToken());
    const settingsLockForm = document.getElementById('settings-lock-form');
    if (settingsLockForm) settingsLockForm.addEventListener('submit', (e) => this.unlockSettingsTab(e));
    const settingsChangeForm = document.getElementById('settings-change-pass-form');
    if (settingsChangeForm) settingsChangeForm.addEventListener('submit', (e) => this.changeSettingsPassword(e));

    // Escape key closes active modals
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeClientModal();
        this.closeClientDetailModal();
        this.closeUploadDocModal();
        this.closeInspectModal();
        this.closeLaunchAssistModal();
      }
    });
  },

  bindDelegatedEvents() {
    // Clients Table
    const clientsTbody = document.getElementById('clients-table-tbody');
    if (clientsTbody) {
      clientsTbody.addEventListener('change', (e) => {
        const chk = e.target.closest('.client-row-check');
        if (chk) {
          this.onClientCheckChanged(chk.value, chk.checked);
        }
      });
      clientsTbody.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        const cid = btn.getAttribute('data-client-id');
        if (action === 'launch-client') {
          e.preventDefault();
          this.launchClientDirect(cid);
        } else if (action === 'book-client') {
          this.startClientBookingFlow(cid);
        } else if (action === 'view-client') {
          this.viewClientDetail(cid);
        } else if (action === 'edit-client') {
          this.editClientModal(cid);
        } else if (action === 'test-client-ip') {
          this.testClientIp(cid);
        } else if (action === 'delete-client') {
          const cname = btn.getAttribute('data-client-name') || cid;
          this.deleteClientConfirm(cid, cname);
        }
      });
    }

    // Calendar Grid
    const monthGrid = document.getElementById('month-grid');
    if (monthGrid) {
      monthGrid.addEventListener('click', (e) => {
        const cell = e.target.closest('.cal-day-cell[data-date]');
        if (cell) {
          this.selectCalendarDate(cell.getAttribute('data-date'));
        }
      });
    }

    // Calendar Slots Sidebar
    const slotsCont = document.getElementById('date-slots-container');
    if (slotsCont) {
      slotsCont.addEventListener('change', (e) => {
        const sel = e.target.closest('select[data-slot-id]');
        if (sel) {
          this.changeSlotStatus(sel.getAttribute('data-slot-id'), sel.value);
        }
      });
    }

    // Sessions Grid & Table
    const handleSessionAction = (e) => {
      const btn = e.target.closest('[data-session-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-session-action');
      const cid = btn.getAttribute('data-client-id');
      if (action === 'book') this.bookAppointmentAction(cid);
      else if (action === 'inspect') this.inspectSession(cid);
      else if (action === 'resume') this.resumeSession(cid);
      else if (action === 'pause') this.pauseSession(cid);
      else if (action === 'close') this.closeSession(cid);
      else if (action === 'start') this.startSession(cid);
      else if (action === 'retry') this.retrySession(cid);
    };
    const sessionsGrid = document.getElementById('sessions-card-grid');
    const sessionsTbody = document.getElementById('session-table-tbody');
    if (sessionsGrid) sessionsGrid.addEventListener('click', handleSessionAction);
    if (sessionsTbody) sessionsTbody.addEventListener('click', handleSessionAction);

    // OTP Queue
    const otpList = document.getElementById('otp-queue-list');
    if (otpList) {
      otpList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="submit-otp"]');
        if (btn) {
          this.submitClientOTP(btn.getAttribute('data-client-id'));
        }
      });
    }

    // Documents Table
    const docsTbody = document.getElementById('documents-table-tbody');
    if (docsTbody) {
      docsTbody.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="delete-doc"]');
        if (btn) {
          this.deleteDocConfirm(btn.getAttribute('data-doc-id'));
        }
      });
    }
  },

  // -------------------------------------------------------------------------
  // Navigation & View Routing
  // -------------------------------------------------------------------------
  navigate(viewId) {
    this.activeView = viewId;
    document.querySelectorAll('.sidebar-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewId);
    });

    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `view-${viewId}`);
    });

    const titles = {
      dashboard: ['Dashboard Overview', 'Real-time application tracking, slot availability, and assisted automation'],
      clients: ['Client Management', 'Manage client profiles, credentials, documents, and application dossiers'],
      calendar: ['Appointment Calendar', 'Monthly availability grid with color-coded appointment slots'],
      monitoring: ['Release Monitor', 'Automated countdown and health checks for monthly slot releases'],
      sessions: ['Multi-Client Sessions', 'Isolated browser contexts with strict client data separation'],
      otp: ['OTP Verification Center', 'Human-in-the-loop manual OTP validation queue'],
      documents: ['Document Vault', 'Encrypted storage for passports, photos, and financial proofs'],
      audit: ['Activity & Audit Logs', 'Chronological governance trail of all platform events'],
      settings: ['Settings & Portal Config', 'Environment parameters, concurrency controls, and security'],
    };

    const [t, sub] = titles[viewId] || ['Platform Hub', ''];
    document.getElementById('page-title').innerText = t;
    document.getElementById('page-subtitle').innerText = sub;

    if (viewId === 'dashboard') this.loadDashboardData();
    if (viewId === 'clients') this.loadClients();
    if (viewId === 'calendar') this.loadCalendar();
    if (viewId === 'monitoring') this.loadMonitoring();
    if (viewId === 'sessions') {
      this.loadSessions();
      this.loadCredentialsStatus();
      this.loadProxyGateway();
      this.refreshActiveClientButtonLabel();
    }
    if (viewId === 'otp') this.loadOTPQueue();
    if (viewId === 'documents') this.loadDocuments();
    if (viewId === 'audit') this.loadAuditLogs();
    if (viewId === 'settings') {
      this.refreshSettingsGate();
      if (this._settingsUnlocked) {
        this.loadApiSettings();
        this.loadProxyGateway();
      }
    }
  },

  // -------------------------------------------------------------------------
  // Real-Time Polling with Exponential Backoff
  // -------------------------------------------------------------------------
  startPolling() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const tick = async () => {
      try {
        if (this.activeView === 'dashboard') await this.loadDashboardData(true);
        if (this.activeView === 'sessions') await this.loadSessions(true);
        if (this.activeView === 'otp') await this.loadOTPQueue(true);
        this.currentPollInterval = this.pollInterval;
      } catch (err) {
        this.currentPollInterval = Math.min(this.currentPollInterval * 1.5, this.maxPollInterval);
      }
      this.pollTimer = setTimeout(tick, this.currentPollInterval);
    };
    this.pollTimer = setTimeout(tick, this.currentPollInterval);
  },

  updateConnectionStatus(online) {
    const pill = document.getElementById('system-connection-pill');
    if (!pill) return;
    if (online) {
      pill.innerHTML = '<span class="dot-green"></span> System Connected';
      pill.className = 'system-status-pill';
    } else {
      pill.innerHTML = `<span class="dot-amber"></span> Offline / Reconnecting (${Math.round(this.currentPollInterval / 1000)}s)...`;
      pill.className = 'system-status-pill reconnecting';
    }
  },

  // -------------------------------------------------------------------------
  // Dashboard Overview
  // -------------------------------------------------------------------------
  async loadDashboardData(rethrow = false) {
    try {
      const res = await this.apiFetch('/api/dashboard/stats');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      document.getElementById('stat-total-clients').innerText = data.total_clients ?? 0;
      document.getElementById('stat-pending-apps').innerText = data.pending_applications ?? 0;
      document.getElementById('stat-ready-booking').innerText = data.ready_for_booking ?? 0;
      document.getElementById('stat-confirmed-apps').innerText = data.appointments_confirmed ?? 0;
      document.getElementById('stat-otp-pending').innerText = data.otp_verification_pending ?? 0;
      document.getElementById('stat-incomplete-docs').innerText = data.incomplete_documents ?? 0;

      const capEl = document.getElementById('stat-captcha-pending');
      if (capEl) capEl.innerText = data.captcha_pending ?? 0;
      const actEl = document.getElementById('stat-active-sessions');
      if (actEl) actEl.innerText = data.active_sessions ?? 0;
      const failEl = document.getElementById('stat-failed-sessions');
      if (failEl) failEl.innerText = (data.failed_sessions ?? 0) + (data.disconnected_sessions ?? 0);

      document.getElementById('badge-total-clients').innerText = data.total_clients ?? 0;
      const otpBadge = document.getElementById('badge-otp-pending');
      if ((data.otp_verification_pending || 0) > 0) {
        otpBadge.innerText = data.otp_verification_pending;
        otpBadge.style.display = 'inline-block';
      } else {
        otpBadge.style.display = 'none';
      }

      const upcomingTbody = document.getElementById('dash-upcoming-tbody');
      if (data.upcoming_appointments && data.upcoming_appointments.length > 0) {
        upcomingTbody.innerHTML = data.upcoming_appointments.map((a) => `
          <tr>
            <td><strong>${this.escapeHtml(a.date)}</strong> <span class="muted">${this.escapeHtml(a.time_slot)}</span></td>
            <td><strong>${this.escapeHtml(a.client_name || 'Assigned Client')}</strong></td>
            <td><code>${this.escapeHtml(a.passport_number || '--')}</code></td>
            <td>${this.escapeHtml(a.location || '--')}</td>
            <td><span class="status-pill confirmed">Booked</span></td>
          </tr>
        `).join('');
      } else {
        upcomingTbody.innerHTML = '<tr><td colspan="5" class="text-center muted">No confirmed appointments scheduled yet.</td></tr>';
      }

      const pipeList = document.getElementById('dash-pipeline-list');
      const dist = data.status_distribution || {};
      const entries = Object.entries(dist);
      if (entries.length === 0) {
        pipeList.innerHTML = '<p class="muted text-center">No client dossiers recorded yet.</p>';
      } else {
        pipeList.innerHTML = entries.map(([st, count]) => `
          <div class="pipeline-item">
            <div>
              <span class="status-pill ${this.safeSlug(st)}">${this.escapeHtml(st)}</span>
            </div>
            <strong>${Number(count) || 0} Client${count > 1 ? 's' : ''}</strong>
          </div>
        `).join('');
      }
    } catch (e) {
      const upcomingTbody = document.getElementById('dash-upcoming-tbody');
      if (upcomingTbody && upcomingTbody.innerText.includes('Loading')) {
        upcomingTbody.innerHTML = '<tr><td colspan="5" class="text-center text-rose">Unable to reach local backend (127.0.0.1:8765).</td></tr>';
      }
      if (rethrow) throw e;
    }
  },

  // -------------------------------------------------------------------------
  // Client Management
  // -------------------------------------------------------------------------
  async loadClients() {
    const search = document.getElementById('client-search-input').value;
    const status = document.getElementById('client-status-filter').value;
    const category = document.getElementById('client-category-filter').value;

    const url = `/api/clients?search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&category=${encodeURIComponent(category)}`;
    const tbody = document.getElementById('clients-table-tbody');
    try {
      const res = await this.apiFetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.clientsCache = data.clients || [];

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && !search && status === 'ALL' && category === 'ALL') {
        chrome.storage.local.set({ clientList: this.clientsCache });
      }

      if (this.clientsCache.length === 0) {
        tbody.innerHTML = '<tr><td colspan="12" class="text-center muted">No matching client records found.</td></tr>';
        this.selectedClientIds.clear();
        this.updateSelectionUI();
        return;
      }

      tbody.innerHTML = this.clientsCache.map((c, idx) => {
        const seriesNum = c.series_number || (idx + 1);
        const statusClass = this.safeSlug(c.application_status);
        const docsBadge = c.documents_complete
          ? `<span class="tag tag-success">✔ ${Number(c.documents_count) || 0}</span>`
          : '<span class="tag tag-warn">⚠ Incomplete</span>';
        const isChecked = this.selectedClientIds && this.selectedClientIds.has(c.id);
        const safeId = this.escapeHtml(c.id);
        const safeName = this.escapeHtml(c.full_name);
        const ipCell = this.formatClientIpBadge(c, true);

        return `
          <tr>
            <td data-label="Select" style="text-align: center;">
              <input type="checkbox" class="client-row-check" value="${safeId}" ${isChecked ? 'checked' : ''} style="cursor: pointer; width: 16px; height: 16px;">
            </td>
            <td data-label="#"><span class="tag tag-info" style="font-weight:700;">#${seriesNum}</span></td>
            <td data-label="Client ID"><code>${safeId}</code></td>
            <td data-label="Name"><strong>${safeName}</strong></td>
            <td data-label="Passport"><code>${this.escapeHtml(c.passport_number)}</code></td>
            <td data-label="Nationality">${this.escapeHtml(c.nationality)}</td>
            <td data-label="Category"><span class="tag tag-accent">${this.escapeHtml(c.visa_category)}</span></td>
            <td data-label="Docs">${docsBadge}</td>
            <td data-label="Status"><span class="status-pill ${statusClass}">${this.escapeHtml(c.application_status)}</span></td>
            <td data-label="Session"><span class="muted">${this.escapeHtml(c.session_status)}</span></td>
            <td data-label="PK IP">${ipCell}</td>
            <td data-label="Actions">
              <div class="action-btn-group">
                <button type="button" class="btn btn-primary btn-sm launch-client-btn" data-action="launch-client" data-client-id="${safeId}" style="background:#16a34a; border-color:#15803d; color:white; font-weight:700; padding:0.25rem 0.5rem;" title="1-Click Launch GVC Portal with this client">🚀 Launch</button>
                <button type="button" class="btn btn-primary btn-sm" data-action="book-client" data-client-id="${safeId}" style="background:#2563eb; color:white; font-weight:600; padding:0.25rem 0.5rem;" title="Start automated Book Appointment flow">⚡ Book</button>
                <button type="button" class="btn btn-outline btn-sm" data-action="view-client" data-client-id="${safeId}" title="Client 360 View">View</button>
                <button type="button" class="btn btn-outline btn-sm" data-action="edit-client" data-client-id="${safeId}" title="Edit Client">Edit</button>
                <button type="button" class="btn btn-outline btn-sm text-rose" data-action="delete-client" data-client-id="${safeId}" data-client-name="${safeName}" title="Delete Client" style="color: #dc2626; border-color: #fca5a5; font-weight: bold;">✕</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
      this.updateSelectionUI();
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="12" class="text-center text-rose">Failed to load clients. Check backend server on port 8765.</td></tr>';
    }
  },

  formatClientIpBadge(record, includeTestBtn = false) {
    const cid = record.client_id || record.id || '';
    const srv = (record.proxy_server || '').trim();
    const exitIp = (record.exit_ip || '').trim();
    const city = (record.exit_city || '').trim();
    const st = (record.proxy_status || record.network_status || record.connection_status || 'UNCONFIGURED').trim();
    const seriesNum = record.series_number || '';
    const portMatch = srv.match(/:(\d{2,5})$/);
    const portStr = portMatch ? `:${portMatch[1]}` : '';

    let badge = '<span class="tag tag-warn">No PK Proxy</span>';
    if (st === 'NON_PK_BLOCKED') {
      badge = `<span class="tag tag-rose" title="${this.escapeHtml(record.network_details || 'Non-PK IP blocked')}">✖ Non-PK Blocked</span>`;
    } else if (exitIp) {
      badge = `<span class="tag tag-success" title="${this.escapeHtml(srv)}">🇵🇰 ${this.escapeHtml(exitIp)}${city ? ` (${this.escapeHtml(city)})` : ''}</span>`;
    } else if (srv) {
      badge = `<span class="tag tag-info" title="${this.escapeHtml(srv)}">🇵🇰 PK #${this.escapeHtml(seriesNum || '?')} ${this.escapeHtml(portStr)}</span>`;
    }

    if (!includeTestBtn || !srv) return badge;
    const safeCid = this.escapeHtml(cid);
    return `<div style="display:flex; align-items:center; gap:0.3rem; flex-wrap:wrap;">${badge}<button type="button" class="btn btn-outline btn-sm" style="padding:0.15rem 0.35rem; font-size:0.7rem;" data-action="test-client-ip" data-client-id="${safeCid}" title="Check live Pakistan IP">IP</button></div>`;
  },

  async testClientIp(clientId) {
    try {
      this.toast(`Checking Pakistan IP for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/network/configs/${encodeURIComponent(clientId)}/test`, { method: 'POST' }, 30000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'IP test failed');
      const ok = data.connection_status === 'HEALTHY';
      this.toast(
        ok ? `✔ ${data.client_name}: ${data.exit_ip || data.error_details}` : `✖ ${data.client_name}: ${data.error_details || data.connection_status}`,
        ok ? 'success' : 'error'
      );
      await this.loadClients();
      await this.loadProxyGateway();
      if (this.activeView === 'sessions') await this.loadSessions(false);
    } catch (e) {
      this.toast(e.message || 'Failed to test client IP', 'error');
    }
  },

  _savingClient: false,

  setSelectValueSafely(selectEl, value, fallback = '') {
    if (!selectEl) return;
    const desired = value !== undefined && value !== null && String(value) !== '' ? String(value) : fallback;
    if (!desired) return;
    const hasOption = Array.from(selectEl.options).some((opt) => opt.value === desired);
    if (!hasOption) {
      const opt = document.createElement('option');
      opt.value = desired;
      opt.textContent = desired;
      selectEl.appendChild(opt);
    }
    selectEl.value = desired;
  },

  setClientFormFeedback(message = '', type = 'error') {
    const box = document.getElementById('client-form-feedback');
    if (!box) return;
    if (!message) {
      box.style.display = 'none';
      box.textContent = '';
      box.className = 'form-feedback-banner';
      return;
    }
    box.className = `form-feedback-banner ${type}`;
    box.textContent = message;
    box.style.display = 'block';
  },

  setClientModalBusy(isBusy, mode = 'save') {
    const saveBtn = document.getElementById('btn-save-client');
    const launchBtn = document.getElementById('btn-save-and-launch-client');
    const cancelBtn = document.getElementById('btn-cancel-client-modal');
    if (saveBtn) {
      saveBtn.disabled = isBusy;
      saveBtn.textContent = isBusy && mode === 'save' ? '⏳ Saving...' : '💾 Save Profile';
    }
    if (launchBtn) {
      launchBtn.disabled = isBusy;
      launchBtn.textContent = isBusy && mode === 'launch' ? '⏳ Saving & Launching...' : '🚀 Save & Launch Auto-Book';
    }
    if (cancelBtn) cancelBtn.disabled = isBusy;
  },

  formatApiError(json, fallback = 'Request failed.') {
    if (!json) return fallback;
    if (typeof json.detail === 'string' && json.detail.trim()) return json.detail;
    if (Array.isArray(json.detail) && json.detail.length) {
      return json.detail
        .map((d) => {
          const loc = Array.isArray(d.loc) ? d.loc.filter((p) => p !== 'body').join('.') : '';
          return loc ? `${loc}: ${d.msg || 'Invalid value'}` : (d.msg || 'Invalid value');
        })
        .join('; ');
    }
    if (typeof json.message === 'string' && json.message.trim()) return json.message;
    return fallback;
  },

  validateClientForm() {
    const form = document.getElementById('client-form');
    if (!form) return false;
    form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));

    const targetMonth = document.getElementById('form-target-month')?.value || '2026-12';
    const prefDateInput = document.getElementById('form-pref-date');
    if (prefDateInput) {
      prefDateInput.required = targetMonth === 'SPECIFIC_DATE';
    }

    const labelMap = {
      'form-fullname': 'Full Legal Name',
      'form-passport': 'Passport Number',
      'form-passport-expiry': 'Passport Expiry Date',
      'form-dob': 'Date of Birth',
      'form-nationality': 'Nationality',
      'form-email': 'Contact Email',
      'form-phone': 'Contact Phone',
      'form-category': 'Visa Category',
      'form-pref-date': 'Specific Preferred Date',
    };

    const controls = Array.from(form.querySelectorAll('input, select, textarea'));
    for (const el of controls) {
      if (el.id === 'form-pref-date' && targetMonth !== 'SPECIFIC_DATE') continue;
      if (el.type === 'hidden' || el.disabled) continue;
      if (!el.checkValidity()) {
        el.classList.add('is-invalid');
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => { try { el.focus(); } catch (_) {} }, 120);
        const label = labelMap[el.id] || el.id;
        const msg = `${label}: ${el.validationMessage || 'Please fill this field properly.'}`;
        this.setClientFormFeedback(msg, 'error');
        this.toast(msg, 'error');
        return false;
      }
    }

    this.setClientFormFeedback('');
    return true;
  },

  handleTargetMonthChange(val) {
    const dateInput = document.getElementById('form-pref-date');
    if (!dateInput) return;
    if (val === 'SPECIFIC_DATE') {
      dateInput.style.display = 'block';
      dateInput.required = true;
    } else {
      dateInput.style.display = 'none';
      dateInput.required = false;
      dateInput.value = '';
      dateInput.classList.remove('is-invalid');
    }
  },

  openClientModal() {
    document.getElementById('client-modal-title').innerText = 'Register New Client Profile';
    document.getElementById('form-client-id').value = '';
    const form = document.getElementById('client-form');
    if (form) {
      form.reset();
      form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    }
    document.getElementById('form-portal-username').value = '';
    document.getElementById('form-portal-password').value = '';
    document.getElementById('form-target-month').value = '2026-12';
    this.handleTargetMonthChange('2026-12');
    this.setClientFormFeedback('');
    this.setClientModalBusy(false);
    document.getElementById('client-modal').classList.add('active');
  },

  closeClientModal() {
    this._savingClient = false;
    this.setClientModalBusy(false);
    this.setClientFormFeedback('');
    document.getElementById('client-modal').classList.remove('active');
  },

  async editClientModal(clientId) {
    try {
      const res = await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}`);
      if (!res.ok) throw new Error('Client not found');
      const c = await res.json();

      const form = document.getElementById('client-form');
      if (form) form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));

      document.getElementById('client-modal-title').innerText = `Edit Client: ${c.full_name} (${c.id})`;
      document.getElementById('form-client-id').value = c.id;
      document.getElementById('form-fullname').value = c.full_name || '';
      document.getElementById('form-passport').value = c.passport_number || '';
      document.getElementById('form-passport-expiry').value = c.passport_expiry_date || '';
      document.getElementById('form-dob').value = c.dob || '';
      document.getElementById('form-nationality').value = c.nationality || 'Pakistan';
      document.getElementById('form-email').value = c.email || '';
      document.getElementById('form-phone').value = c.phone || '';
      this.setSelectValueSafely(document.getElementById('form-category'), c.visa_category, 'Temporary Visitor - Tourism (Sightseeing)');
      document.getElementById('form-app-ref').value = c.application_ref || '';
      document.getElementById('form-portal-username').value = c.portal_username || '';
      document.getElementById('form-portal-password').value = c.portal_password || '';

      const prefDateVal = c.preferred_appointment_date || '2026-12';
      const targetMonthSelect = document.getElementById('form-target-month');
      const dateInput = document.getElementById('form-pref-date');
      if (['2026-12', '2027-01', '2027-02', '2027-03', 'ANY_MONTH'].includes(prefDateVal)) {
        targetMonthSelect.value = prefDateVal;
        dateInput.style.display = 'none';
        dateInput.required = false;
        dateInput.value = '';
      } else {
        targetMonthSelect.value = 'SPECIFIC_DATE';
        dateInput.value = prefDateVal;
        dateInput.style.display = 'block';
        dateInput.required = true;
      }

      this.setSelectValueSafely(document.getElementById('form-pref-time'), c.preferred_appointment_time, 'ANY');
      this.setSelectValueSafely(document.getElementById('form-app-status'), c.application_status, 'Ready');
      document.getElementById('form-notes').value = c.internal_notes || '';

      this.setClientFormFeedback('');
      this.setClientModalBusy(false);
      document.getElementById('client-modal').classList.add('active');
    } catch (e) {
      this.toast('Failed to load client details for editing.', 'error');
    }
  },

  async _persistClientForm({ closeModal = true, mode = 'save' } = {}) {
    if (this._savingClient) return null;
    if (!this.validateClientForm()) return null;

    this._savingClient = true;
    this.setClientModalBusy(true, mode);
    this.setClientFormFeedback(mode === 'launch' ? 'Saving profile and preparing GVC launch...' : 'Saving client profile...', 'info');

    const idInput = document.getElementById('form-client-id');
    const id = (idInput?.value || '').trim();
    const targetMonth = document.getElementById('form-target-month').value;
    const prefDate = targetMonth === 'SPECIFIC_DATE'
      ? document.getElementById('form-pref-date').value
      : targetMonth;

    const payload = {
      full_name: document.getElementById('form-fullname').value.trim(),
      passport_number: document.getElementById('form-passport').value.trim(),
      passport_expiry_date: document.getElementById('form-passport-expiry').value,
      dob: document.getElementById('form-dob').value,
      nationality: document.getElementById('form-nationality').value.trim(),
      email: document.getElementById('form-email').value.trim(),
      phone: document.getElementById('form-phone').value.trim(),
      visa_category: document.getElementById('form-category').value,
      application_ref: document.getElementById('form-app-ref').value.trim(),
      preferred_appointment_date: prefDate,
      preferred_appointment_time: document.getElementById('form-pref-time').value,
      application_status: document.getElementById('form-app-status').value,
      internal_notes: document.getElementById('form-notes').value.trim(),
      portal_username: document.getElementById('form-portal-username').value.trim(),
      portal_password: document.getElementById('form-portal-password').value.trim(),
    };

    try {
      const url = id ? `/api/clients/${encodeURIComponent(id)}` : '/api/clients';
      const method = id ? 'PUT' : 'POST';
      const res = await this.apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 20000);

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(this.formatApiError(json, 'Failed to save client.'));
      }

      const savedId = (json && json.client && json.client.id) || (json && json.id) || id;
      if (idInput && savedId) {
        idInput.value = savedId;
      }

      await this.loadClients().catch(() => {});
      this.loadDashboardData(false);
      this.toast(id ? 'Client profile updated successfully!' : 'Client registered successfully!', 'success');
      if (closeModal) {
        this.closeClientModal();
      }
      return json;
    } catch (err) {
      const msg = err.name === 'AbortError'
        ? 'Save request timed out. Please check backend and retry.'
        : (err.message || 'Failed to save client.');
      this.setClientFormFeedback(msg, 'error');
      this.toast(msg, 'error');
      throw err;
    } finally {
      this._savingClient = false;
      this.setClientModalBusy(false);
    }
  },

  async saveClientForm(e) {
    if (e) e.preventDefault();
    try {
      return await this._persistClientForm({ closeModal: true, mode: 'save' });
    } catch (_) {
      return null;
    }
  },

  toggleClientPassVisibility() {
    const input = document.getElementById('form-portal-password');
    if (input) {
      input.type = input.type === 'password' ? 'text' : 'password';
    }
  },

  async saveAndLaunchClient(e) {
    if (e) e.preventDefault();
    try {
      const saved = await this._persistClientForm({ closeModal: false, mode: 'launch' });
      if (!saved) return;
      const clientId = (saved && saved.client && saved.client.id) || (saved && saved.id) || document.getElementById('form-client-id').value;
      this.closeClientModal();
      if (clientId) {
        await this.launchClientDirect(clientId);
      } else {
        this.toast('Client saved, but ID was missing for launch.', 'error');
      }
    } catch (err) {
      console.warn('Save & launch paused:', err);
    }
  },

  toFormDate(d) {
    if (!d) return '';
    const trimmed = String(d).trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const p = trimmed.split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : trimmed;
  },

  async launchClientDirect(clientId) {
    try {
      this.toast(`🚀 Preparing GVC Portal for ${clientId}...`, 'info');

      const cRes = await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}`);
      if (!cRes.ok) throw new Error(`Client '${clientId}' not found.`);
      const clientFull = await cRes.json();

      const fullName = (clientFull.full_name || '').trim();
      const nameParts = fullName.split(/\s+/).filter(Boolean);
      const firstName = (nameParts[0] || '').toUpperCase();
      const lastName = (nameParts.length > 1 ? nameParts.slice(1).join(' ') : (clientFull.surname || '')).toUpperCase();

      const u = clientFull.portal_username || '';
      const p = clientFull.portal_password || '';

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({
          activeClient: {
            id: clientFull.id,
            name: firstName,
            surname: lastName,
            passport: clientFull.passport_number || '',
            dob: this.toFormDate(clientFull.dob || ''),
            expiry: this.toFormDate(clientFull.passport_expiry_date || ''),
            gender: clientFull.gender || 'Male',
            nationality: clientFull.nationality || 'Pakistan',
            visa_category: clientFull.visa_category || '',
            email: clientFull.email || '',
            phone: clientFull.phone || '',
            preferred_appointment_date: clientFull.preferred_appointment_date || '',
            preferred_appointment_time: clientFull.preferred_appointment_time || '',
            application_ref: clientFull.application_ref || ''
          },
          portalCredentials: { u, p }
        });
      }

      const portalUrl = 'https://visa.vfsglobal.com/pak/en/jpn/login';
      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
        await new Promise((resolve) => {
          try {
            chrome.tabs.create({ url: portalUrl }, () => resolve());
          } catch (_) {
            resolve();
          }
        });
      } else {
        await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}/launch`, { method: 'POST' });
        window.open(portalUrl, '_blank', 'noopener');
      }

      try {
        if (navigator.clipboard && p) {
          await navigator.clipboard.writeText(p);
        }
      } catch (clipErr) {}

      this.openLaunchAssistModal(clientId, clientFull, u, p);
      this.toast(`✔ Opened VFS Japan Portal for ${fullName || clientId}!`, 'success');
      this.loadClients();
    } catch (err) {
      this.toast(err.message || 'Failed to launch client.', 'error');
    }
  },

  async copyTextSafely(text, label = 'Value') {
    const val = String(text ?? '');
    if (!val) {
      this.toast(`${label} khali hai.`, 'error');
      return false;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(val);
        this.toast(`✔ ${label} copied!`, 'success');
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        this.toast(`✔ ${label} copied!`, 'success');
        return true;
      }
    } catch (_) {}
    this.toast(`Could not auto-copy ${label}; please copy manually.`, 'info');
    return false;
  },

  closeLaunchAssistModal() {
    const modal = document.getElementById('launch-assist-modal');
    if (modal) modal.classList.remove('active');
  },

  openLaunchAssistModal(clientId, c, username, password) {
    const modal = document.getElementById('launch-assist-modal');
    if (!modal) return;
    const titleEl = document.getElementById('la-title');
    const subEl = document.getElementById('la-subtitle');
    const gridEl = document.getElementById('la-fields-grid');
    const pcBtn = document.getElementById('la-pc-autofill-btn');

    if (titleEl) titleEl.innerText = `🚀 Launch: ${c.full_name || clientId}`;
    if (subEl) subEl.innerText = `Client ${clientId} • 1-Tap Copy Credentials & Data`;

    const fields = [
      ['GVC Username / Email', username || ''],
      ['GVC Password', password || ''],
      ['Full Name', c.full_name || ''],
      ['Passport Number', c.passport_number || ''],
      ['Passport Expiry', c.passport_expiry_date || ''],
      ['Date of Birth', c.dob || ''],
      ['Contact Email', c.email || ''],
      ['Contact Phone', c.phone || ''],
      ['Visa Category', c.visa_category || ''],
      ['Preferred Date', c.preferred_appointment_date || ''],
    ];

    if (gridEl) {
      gridEl.innerHTML = fields.map(([label, val]) => {
        const displayVal = val || '—';
        const safeVal = this.escapeHtml(val);
        const safeLabel = this.escapeHtml(label);
        return `
          <div class="cd-item" style="display:flex; flex-direction:column; gap:0.3rem;">
            <span class="cd-label">${safeLabel}</span>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:0.4rem;">
              <strong style="word-break:break-all; font-size:0.86rem;">${this.escapeHtml(displayVal)}</strong>
              ${val ? `<button type="button" class="btn btn-outline btn-sm la-copy-btn" style="padding:0.15rem 0.45rem; font-size:0.72rem; flex-shrink:0;" data-copy-val="${safeVal}" data-copy-label="${safeLabel}">Copy</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
      gridEl.querySelectorAll('.la-copy-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.copyTextSafely(btn.getAttribute('data-copy-val'), btn.getAttribute('data-copy-label'));
        });
      });
    }

    if (pcBtn) {
      pcBtn.onclick = () => {
        this.closeLaunchAssistModal();
        this.startSession(clientId);
      };
    }

    modal.classList.add('active');
  },

  async loadAdminAuthStatus() {
    try {
      const res = await this.apiFetch('/api/auth/status');
      if (!res.ok) return;
      const data = await res.json();
      const enabled = Boolean(data.auth_enabled);
      const chk = document.getElementById('settings-admin-auth-toggle');
      const badge = document.getElementById('admin-auth-badge');
      const lockBtn = document.getElementById('btn-admin-lock-now');
      if (chk) chk.checked = enabled;
      if (badge) {
        badge.className = enabled ? 'tag tag-success' : 'tag tag-warn';
        badge.innerText = enabled ? '🔒 Lock Active' : '🔓 Lock Disabled';
      }
      if (lockBtn) lockBtn.style.display = enabled ? 'inline-flex' : 'none';
    } catch (_) {}
  },

  async changeAdminPassword(e) {
    if (e) e.preventDefault();
    const cur = document.getElementById('admin-current-pass')?.value || '';
    const nw = document.getElementById('admin-new-pass')?.value || '';
    const cnf = document.getElementById('admin-confirm-pass')?.value || '';
    const fb = document.getElementById('admin-pass-feedback');

    if (nw !== cnf) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = '✖ New password aur Confirm password match nahi karte.'; }
      this.toast('Passwords match nahi karte.', 'error');
      return;
    }
    try {
      const res = await this.apiFetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: cur, new_password: nw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Failed to change password');
      document.getElementById('admin-change-password-form')?.reset();
      if (fb) { fb.style.color = '#16a34a'; fb.innerText = '✔ Admin password update ho gaya!'; }
      this.toast('✔ Admin password updated!', 'success');
    } catch (err) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = `✖ ${err.message}`; }
      this.toast(err.message, 'error');
    }
  },

  async toggleAdminAuth(enabled) {
    try {
      const res = await this.apiFetch('/api/auth/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: Boolean(enabled) }),
      });
      if (!res.ok) throw new Error('Failed to update lock setting');
      await this.loadAdminAuthStatus();
      this.toast(enabled ? '🔒 Admin Password Lock ON.' : '🔓 Admin Password Lock OFF.', 'info');
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async logoutAdminPanel() {
    try {
      await this.apiFetch('/api/auth/logout', { method: 'POST' });
      this.toast('🔒 Web Admin Panel locked.', 'info');
    } catch (_) {}
  },

  async checkExtensionAuth() {
    const overlay = document.getElementById('ext-login-overlay');
    const badge = document.getElementById('ext-session-badge');
    try {
      const stored = await new Promise((resolve) => {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get(['extAuthToken', 'extAuthExpiresAt'], resolve);
        } else {
          resolve({
            extAuthToken: localStorage.getItem('extAuthToken') || '',
            extAuthExpiresAt: Number(localStorage.getItem('extAuthExpiresAt') || 0),
          });
        }
      });
      const tok = stored.extAuthToken || '';
      const exp = Number(stored.extAuthExpiresAt || 0);
      if (!tok || !exp || Date.now() >= exp) {
        await this.clearExtensionAuthStorage();
        if (overlay) overlay.classList.add('active');
        if (badge) badge.innerText = '🔒 Locked (48h)';
        return false;
      }

      const res = await this.apiFetch(`/api/auth/extension-status?token=${encodeURIComponent(tok)}`);
      const data = await res.json();
      if (!data.valid) {
        await this.clearExtensionAuthStorage();
        if (overlay) overlay.classList.add('active');
        if (badge) badge.innerText = '🔒 Expired';
        return false;
      }

      const hrsLeft = Math.max(1, Math.round((Number(data.expires_at || exp) - Date.now()) / 3600000));
      this._extToken = tok;
      if (badge) badge.innerText = `🔓 Active (${hrsLeft}h left)`;
      if (overlay) overlay.classList.remove('active');
      return true;
    } catch (_) {
      if (overlay) overlay.classList.add('active');
      return false;
    }
  },

  async saveExtensionAuthStorage(token, expiresAt) {
    this._extToken = token || '';
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await new Promise((r) => chrome.storage.local.set({ extAuthToken: token, extAuthExpiresAt: expiresAt }, r));
    } else {
      localStorage.setItem('extAuthToken', token);
      localStorage.setItem('extAuthExpiresAt', String(expiresAt));
    }
  },

  async clearExtensionAuthStorage() {
    this._extToken = '';
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await new Promise((r) => chrome.storage.local.remove(['extAuthToken', 'extAuthExpiresAt'], r));
    } else {
      localStorage.removeItem('extAuthToken');
      localStorage.removeItem('extAuthExpiresAt');
    }
  },

  async loginExtension(e) {
    if (e) e.preventDefault();
    const urlInp = document.getElementById('ext-login-api-url');
    if (urlInp && urlInp.value.trim()) {
      await this.saveApiBaseStorage(urlInp.value.trim());
    }
    const inp = document.getElementById('ext-login-code');
    const errBox = document.getElementById('ext-login-error');
    const btn = document.getElementById('ext-login-submit-btn');
    const code = (inp?.value || '').trim();
    if (!code) return;
    if (errBox) errBox.style.display = 'none';
    if (btn) btn.disabled = true;
    try {
      const res = await this.apiFetch('/api/auth/extension-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Invalid access code');
      await this.saveExtensionAuthStorage(data.token, data.expires_at);
      if (inp) inp.value = '';
      document.getElementById('ext-login-overlay')?.classList.remove('active');
      this.toast('✔ Extension unlocked for 48 hours!', 'success');
      await this.checkExtensionAuth();
      this.bootstrapExtensionApp();
      this.loadDashboardData();
      this.loadClients();
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || 'Unlock failed';
        errBox.style.display = 'block';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async logoutExtension() {
    await this.clearExtensionAuthStorage();
    this._extUnlocked = false;
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    document.getElementById('ext-login-overlay')?.classList.add('active');
    this.toast('🔒 Extension locked. Enter code to unlock.', 'info');
  },

  _settingsUnlocked: false,

  refreshSettingsGate() {
    const gate = document.getElementById('settings-lock-gate');
    const content = document.getElementById('settings-protected-content');
    if (gate) gate.style.display = this._settingsUnlocked ? 'none' : 'block';
    if (content) content.style.display = this._settingsUnlocked ? 'block' : 'none';
    if (!this._settingsUnlocked) {
      setTimeout(() => { try { document.getElementById('settings-lock-pass')?.focus(); } catch (_) {} }, 80);
    }
  },

  async loadWebappCodeInfo() {
    try {
      const res = await this.apiFetch('/api/auth/webapp-code-info');
      if (!res.ok) return;
      const data = await res.json();
      const codeEl = document.getElementById('webapp-active-code-display');
      const badgeEl = document.getElementById('webapp-code-badge');
      const statusEl = document.getElementById('webapp-email-status');
      if (codeEl) codeEl.textContent = data.code || '—';
      if (badgeEl) {
        const hrs = data.expires_at ? Math.max(1, Math.round((data.expires_at - Date.now()) / 3600000)) : 48;
        badgeEl.textContent = `Valid ${hrs}h (1-Time)`;
      }
      if (statusEl) statusEl.textContent = data.last_email_status ? `Email: ${data.last_email_status}` : 'SMTP configure karein taake auto email aaye';
      if (data.smtp) {
        const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== null) el.value = v; };
        setVal('smtp-owner-email', data.smtp.owner_email || '');
        setVal('smtp-host', data.smtp.host || 'smtp.gmail.com');
        setVal('smtp-port', data.smtp.port || 587);
        setVal('smtp-user', data.smtp.username || '');
        const passEl = document.getElementById('smtp-pass');
        if (passEl && data.smtp.has_password) passEl.placeholder = '•••••••• (Saved — blank chhor dein ya naya dalein)';
      }
    } catch (_) {}
  },

  async rotateWebappCode() {
    try {
      const res = await this.apiFetch('/api/auth/webapp-code-rotate', { method: 'POST' }, 20000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Rotate failed');
      this.toast(`🔄 Naya Code: ${data.code}${data.last_email_status ? ' (' + data.last_email_status + ')' : ''}`, 'success');
      await this.loadWebappCodeInfo();
    } catch (err) {
      this.toast(err.message || 'Could not rotate code', 'error');
    }
  },

  async saveSmtpConfig(e) {
    if (e) e.preventDefault();
    const btn = document.getElementById('btn-save-smtp');
    if (btn) btn.disabled = true;
    try {
      const payload = {
        owner_email: (document.getElementById('smtp-owner-email')?.value || '').trim(),
        host: (document.getElementById('smtp-host')?.value || 'smtp.gmail.com').trim(),
        port: Number(document.getElementById('smtp-port')?.value || 587),
        username: (document.getElementById('smtp-user')?.value || '').trim(),
        password: (document.getElementById('smtp-pass')?.value || '').trim(),
        send_test: true,
      };
      const res = await this.apiFetch('/api/auth/smtp-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 20000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'SMTP save failed');
      const er = data.email_result;
      if (er && er.ok) {
        this.toast(`✔ ${er.message}`, 'success');
      } else if (er) {
        this.toast(`⚠ Saved, lekin email error: ${er.message}`, 'error');
      } else {
        this.toast('✔ SMTP saved!', 'success');
      }
      await this.loadWebappCodeInfo();
    } catch (err) {
      this.toast(err.message || 'SMTP error', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async unlockSettingsTab(e) {
    if (e) e.preventDefault();
    const inp = document.getElementById('settings-lock-pass');
    const errBox = document.getElementById('settings-lock-error');
    const password = (inp?.value || '').trim();
    if (!password) return;
    if (errBox) errBox.style.display = 'none';
    try {
      const res = await this.apiFetch('/api/auth/settings-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Invalid Settings password');
      if (inp) inp.value = '';
      this._settingsUnlocked = true;
      this.refreshSettingsGate();
      this.loadApiSettings();
      this.loadProxyGateway();
      this.loadWebappCodeInfo();
      this.toast('✔ Settings unlocked!', 'success');
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message || 'Invalid password';
        errBox.style.display = 'block';
      }
    }
  },

  lockSettingsTab() {
    this._settingsUnlocked = false;
    this.refreshSettingsGate();
    this.toast('🔒 Settings locked.', 'info');
  },

  async changeSettingsPassword(e) {
    if (e) e.preventDefault();
    const cur = document.getElementById('settings-current-pass')?.value || '';
    const nw = document.getElementById('settings-new-pass')?.value || '';
    const cnf = document.getElementById('settings-confirm-pass')?.value || '';
    const fb = document.getElementById('settings-pass-feedback');
    if (nw !== cnf) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = '✖ New password aur Confirm password match nahi karte.'; }
      this.toast('Passwords match nahi karte.', 'error');
      return;
    }
    try {
      const res = await this.apiFetch('/api/auth/settings-change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: cur, new_password: nw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Failed to update settings password');
      document.getElementById('settings-change-pass-form')?.reset();
      if (fb) { fb.style.color = '#16a34a'; fb.innerText = '✔ Settings password update ho gaya!'; }
      this.toast('✔ Settings password updated!', 'success');
    } catch (err) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = `✖ ${err.message}`; }
      this.toast(err.message, 'error');
    }
  },

  async changeExtensionCode(e) {
    if (e) e.preventDefault();
    const cur = document.getElementById('ext-current-code')?.value || '';
    const nw = document.getElementById('ext-new-code')?.value || '';
    const cnf = document.getElementById('ext-confirm-code')?.value || '';
    const fb = document.getElementById('ext-code-feedback');
    if (nw !== cnf) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = '✖ New code aur Confirm code match nahi karte.'; }
      this.toast('Codes match nahi karte.', 'error');
      return;
    }
    try {
      const res = await this.apiFetch('/api/auth/extension-change-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_code: cur, new_code: nw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Failed to update code');
      await this.saveExtensionAuthStorage(data.token, data.expires_at);
      document.getElementById('ext-change-code-form')?.reset();
      if (fb) { fb.style.color = '#16a34a'; fb.innerText = '✔ Extension Access Code change ho gaya!'; }
      this.toast('✔ Extension Access Code updated!', 'success');
      await this.checkExtensionAuth();
    } catch (err) {
      if (fb) { fb.style.color = '#dc2626'; fb.innerText = `✖ ${err.message}`; }
      this.toast(err.message, 'error');
    }
  },

  async deleteClientConfirm(clientId, clientName) {
    if (!confirm(`Are you sure you want to permanently delete client '${clientName}' (${clientId})?\nThis action cannot be undone.`)) {
      return;
    }
    try {
      const res = await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Deletion failed.');
      this.toast(`Client '${clientName}' deleted. Series re-indexed.`, 'success');
      if (this.selectedClientIds) this.selectedClientIds.delete(clientId);
      await this.loadClients();
      await this.loadProxyGateway();
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (e) {
      this.toast('Error deleting client record.', 'error');
    }
  },

  toggleSelectAllClients(masterChk) {
    const isChecked = masterChk.checked;
    if (isChecked) {
      (this.clientsCache || []).forEach((c) => this.selectedClientIds.add(c.id));
    } else {
      this.selectedClientIds.clear();
    }
    document.querySelectorAll('.client-row-check').forEach((chk) => { chk.checked = isChecked; });
    this.updateSelectionUI();
  },

  onClientCheckChanged(clientId, isChecked) {
    if (isChecked) this.selectedClientIds.add(clientId);
    else this.selectedClientIds.delete(clientId);
    this.updateSelectionUI();
  },

  updateSelectionUI() {
    const count = this.selectedClientIds ? this.selectedClientIds.size : 0;
    const countSpan = document.getElementById('selected-clients-count');
    const deleteBtn = document.getElementById('btn-delete-selected');
    const masterChk = document.getElementById('select-all-clients-chk');

    if (countSpan) countSpan.innerText = count;
    if (deleteBtn) deleteBtn.style.display = count > 0 ? 'inline-flex' : 'none';
    if (masterChk) {
      const totalVisible = this.clientsCache ? this.clientsCache.length : 0;
      masterChk.checked = totalVisible > 0 && count === totalVisible;
      masterChk.indeterminate = count > 0 && count < totalVisible;
    }
  },

  async deleteSelectedClients() {
    const count = this.selectedClientIds ? this.selectedClientIds.size : 0;
    if (count === 0) return;
    if (!confirm(`Are you sure you want to permanently delete the ${count} selected client record(s)?`)) {
      return;
    }
    try {
      const ids = Array.from(this.selectedClientIds);
      const res = await this.apiFetch('/api/clients/bulk-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_ids: ids })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Bulk deletion failed.');
      this.toast(`Successfully deleted ${data.count || count} selected client(s). Series re-indexed.`, 'success');
      this.selectedClientIds.clear();
      await this.loadClients();
      await this.loadProxyGateway();
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (e) {
      this.toast(`Error deleting selected clients: ${e.message}`, 'error');
    }
  },

  async clearAllClientsConfirm() {
    const total = this.clientsCache ? this.clientsCache.length : 0;
    const msg = `⚠️ PURGE / DELETE ALL CLIENTS?\n\nThis will permanently delete ALL ${total} client records.\n\nAre you sure you want to proceed?`;
    if (!confirm(msg)) return;

    try {
      const res = await this.apiFetch('/api/clients/clear-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Clear all failed.');
      this.toast('All client records cleared successfully.', 'success');
      this.selectedClientIds.clear();
      await this.loadClients();
      await this.loadProxyGateway();
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (e) {
      this.toast(`Failed to clear clients: ${e.message}`, 'error');
    }
  },

  async seedSampleClients() {
    if (!confirm('Load demo test clients into the database?')) return;
    try {
      const res = await this.apiFetch('/api/clients/seed-sample', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Seeding failed.');
      this.toast('Sample demo clients loaded successfully.', 'success');
      this.selectedClientIds.clear();
      await this.loadClients();
      this.loadDashboardData(false);
    } catch (e) {
      this.toast('Error loading sample clients.', 'error');
    }
  },

  exportClientsCSV() {
    window.open(`${API_BASE}/api/clients/export-csv`, '_blank');
  },

  async importClientsCSV(input) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const formData = new FormData();
    formData.append('file', file);

    try {
      this.toast('Importing CSV records...', 'info');
      const res = await this.apiFetch('/api/clients/import-csv', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Import failed.');
      this.toast(`CSV Import complete: ${data.imported} imported, ${data.skipped} skipped.`, 'success');
      await this.loadClients();
      this.loadDashboardData(false);
      input.value = '';
    } catch (e) {
      this.toast(e.message || 'Failed to process CSV file.', 'error');
    }
  },

  async viewClientDetail(clientId) {
    try {
      const res = await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}`);
      if (!res.ok) throw new Error('Client not found');
      const c = await res.json();

      document.getElementById('cd-fullname').innerText = c.full_name;
      const ipInfoStr = c.exit_ip ? ` • 🇵🇰 ${c.exit_ip}` : (c.proxy_server ? ` • ${c.proxy_server}` : '');
      document.getElementById('cd-client-id').innerText = `#${c.series_number || '?'} • ${c.id}${ipInfoStr}`;
      document.getElementById('cd-passport').innerText = c.passport_number;
      document.getElementById('cd-expiry').innerText = c.passport_expiry_date;
      document.getElementById('cd-dob').innerText = c.dob;
      document.getElementById('cd-nationality').innerText = c.nationality;
      document.getElementById('cd-email').innerText = c.email;
      document.getElementById('cd-phone').innerText = c.phone;
      document.getElementById('cd-category').innerText = c.visa_category;
      document.getElementById('cd-status-pill').innerHTML = `<span class="status-pill ${this.safeSlug(c.application_status)}">${this.escapeHtml(c.application_status)}</span>`;
      document.getElementById('cd-notes').innerText = c.internal_notes || 'No internal notes recorded.';

      const docsCont = document.getElementById('cd-docs-container');
      const required = ['Passport Scan', 'Photograph', 'Visa Application Form', 'Bank Statement'];
      const uploadedTypes = (c.documents || []).map((d) => d.document_type);

      docsCont.innerHTML = required.map((reqType) => {
        const isUploaded = uploadedTypes.includes(reqType);
        return `
          <div class="doc-checklist-item ${isUploaded ? 'verified' : 'missing'}">
            <span>${isUploaded ? '✔' : '⚠'}</span>
            <strong>${this.escapeHtml(reqType)}</strong>
            <span class="muted" style="margin-left:auto;">${isUploaded ? 'Verified' : 'Missing'}</span>
          </div>
        `;
      }).join('');

      const launchBtn = document.getElementById('cd-action-launch-btn');
      launchBtn.innerText = `🚀 Launch & Auto-Book for ${c.full_name}`;
      launchBtn.style.background = '#16a34a';
      launchBtn.style.borderColor = '#15803d';
      launchBtn.style.fontWeight = '700';
      launchBtn.onclick = () => {
        this.closeClientDetailModal();
        this.launchClientDirect(c.id);
      };

      document.getElementById('client-detail-modal').classList.add('active');
    } catch (e) {
      this.toast('Error opening client detail 360.', 'error');
    }
  },

  closeClientDetailModal() {
    document.getElementById('client-detail-modal').classList.remove('active');
  },

  // -------------------------------------------------------------------------
  // Appointment Calendar
  // -------------------------------------------------------------------------
  shiftCalendarMonth(delta) {
    let m = this.calendarMonth + delta;
    let y = this.calendarYear;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    this.calendarYear = y;
    this.calendarMonth = m;
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const titleEl = document.getElementById('cal-month-title');
    if (titleEl) titleEl.innerText = `${monthNames[m - 1]} ${y}`;
    this.renderMonthGrid(y, m);
  },

  async loadCalendar() {
    const category = document.getElementById('cal-category-filter').value;
    try {
      const res = await this.apiFetch(`/api/calendar/slots?category=${encodeURIComponent(category)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.appointmentsCache = await res.json();
      this.renderMonthGrid(this.calendarYear, this.calendarMonth);
      this.renderDateSlots(this.selectedDate);
    } catch (e) {
      const container = document.getElementById('date-slots-container');
      if (container) container.innerHTML = '<p class="text-rose text-center">Failed to load calendar slots.</p>';
    }
  },

  renderMonthGrid(year, month) {
    const grid = document.getElementById('month-grid');
    const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    let html = dayNames.map((d) => `<div class="cal-day-header">${d}</div>`).join('');

    const firstDay = new Date(year, month - 1, 1).getDay();
    const startOffset = (firstDay + 6) % 7;
    const daysInMonth = new Date(year, month, 0).getDate();

    for (let i = 0; i < startOffset; i++) {
      html += '<div class="cal-day-cell other-month"></div>';
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dStr = String(d).padStart(2, '0');
      const dateKey = `${year}-${String(month).padStart(2, '0')}-${dStr}`;
      const isSelected = dateKey === this.selectedDate;
      const dateSlots = this.appointmentsCache.filter((s) => s.date === dateKey);

      let slotBadges = '';
      if (dateSlots.length > 0) {
        slotBadges = dateSlots.slice(0, 3).map((s) => {
          const st = this.safeSlug(s.status);
          return `<span class="slot-tag ${st}">${this.escapeHtml(s.time_slot)} • ${this.escapeHtml(s.status)}</span>`;
        }).join('');
        if (dateSlots.length > 3) {
          slotBadges += `<span class="slot-tag">+${dateSlots.length - 3} more</span>`;
        }
      }

      html += `
        <div class="cal-day-cell ${isSelected ? 'selected' : ''}" data-date="${dateKey}">
          <span class="day-number">${d}</span>
          <div class="day-slot-badges">${slotBadges}</div>
        </div>
      `;
    }

    grid.innerHTML = html;
  },

  selectCalendarDate(dateKey) {
    this.selectedDate = dateKey;
    this.renderMonthGrid(this.calendarYear, this.calendarMonth);
    this.renderDateSlots(dateKey);
  },

  renderDateSlots(dateKey) {
    const container = document.getElementById('date-slots-container');
    const title = document.getElementById('selected-date-title');
    const sub = document.getElementById('selected-date-sub');

    title.innerText = `Slots for ${dateKey}`;
    const slots = this.appointmentsCache.filter((s) => s.date === dateKey);

    if (slots.length === 0) {
      sub.innerText = 'No appointment slots opened for this date yet.';
      container.innerHTML = '<div class="text-center muted" style="padding:2rem;"><p>No verified portal slots available on this date.</p></div>';
      return;
    }

    sub.innerText = `${slots.length} verified portal slot${slots.length > 1 ? 's' : ''}`;
    container.innerHTML = slots.map((s) => {
      const st = String(s.status || 'AVAILABLE').toUpperCase();
      let statusColor = 'dot-available';
      if (st === 'BOOKED') statusColor = 'dot-booked';
      if (st === 'UNAVAILABLE') statusColor = 'dot-unavailable';
      if (st === 'PENDING') statusColor = 'dot-pending';
      if (st === 'SELECTED') statusColor = 'dot-selected';

      return `
        <div class="slot-card-item">
          <div>
            <div style="display:flex; align-items:center; gap:0.4rem;">
              <span class="badge-dot ${statusColor}"></span>
              <strong>${this.escapeHtml(s.time_slot)}</strong>
            </div>
            <p class="muted" style="margin-top:0.2rem;">${this.escapeHtml(s.location)} • ${this.escapeHtml(s.visa_category)}</p>
            ${s.client_name ? `<p style="font-size:0.75rem; color:#0369a1; margin-top:0.2rem;">Client: ${this.escapeHtml(s.client_name)}</p>` : ''}
          </div>
          <div>
            <select class="form-select form-select-sm" data-slot-id="${this.escapeHtml(s.id)}">
              <option value="AVAILABLE" ${st === 'AVAILABLE' ? 'selected' : ''}>AVAILABLE</option>
              <option value="SELECTED" ${st === 'SELECTED' ? 'selected' : ''}>SELECTED</option>
              <option value="PENDING" ${st === 'PENDING' ? 'selected' : ''}>PENDING</option>
              <option value="BOOKED" ${st === 'BOOKED' ? 'selected' : ''}>BOOKED</option>
              <option value="UNAVAILABLE" ${st === 'UNAVAILABLE' ? 'selected' : ''}>UNAVAILABLE</option>
            </select>
          </div>
        </div>
      `;
    }).join('');
  },

  async changeSlotStatus(slotId, newStatus) {
    try {
      const res = await this.apiFetch(`/api/calendar/slots/${encodeURIComponent(slotId)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error('Status update failed');
      this.toast(`Slot updated to ${newStatus}`, 'success');
      this.loadCalendar();
      this.loadDashboardData(false);
    } catch (e) {
      this.toast('Error updating appointment slot.', 'error');
    }
  },

  // -------------------------------------------------------------------------
  // Release Monitoring
  // -------------------------------------------------------------------------
  async loadMonitoring() {
    try {
      const res = await this.apiFetch('/api/monitor/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      document.getElementById('monitor-target-date').innerText = data.target_release_date || '25th of month (10:00 CET)';
      document.getElementById('monitor-health-text').innerText = data.portal_health || '● Responsive';
      document.getElementById('monitor-available-count').innerText = `${data.available_slots_detected || 0} slots detected`;

      document.getElementById('cfg-release-day').value = data.release_day_of_month || 25;
      document.getElementById('cfg-release-time').value = data.release_time || '10:00';
      document.getElementById('cfg-release-tz').value = data.release_timezone || 'UTC+01:00 (CET)';
      document.getElementById('cfg-concurrency').value = data.concurrency_limit || 2;
    } catch (e) {
      document.getElementById('monitor-health-text').innerText = '● Backend Offline';
    }
  },

  startCountdownTicker() {
    const update = () => {
      const now = new Date();
      const targetYear = now.getFullYear();
      const targetMonth = now.getMonth();

      let target = new Date(targetYear, targetMonth, 25, 10, 0, 0);
      if (now.getTime() > target.getTime() + 3 * 3600 * 1000) {
        target = new Date(targetYear, targetMonth + 1, 25, 10, 0, 0);
      }

      const diff = Math.max(0, target.getTime() - now.getTime());
      const totalSec = Math.floor(diff / 1000);

      const d = Math.floor(totalSec / 86400);
      const h = Math.floor((totalSec % 86400) / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;

      const pad = (n) => String(n).padStart(2, '0');
      document.getElementById('count-days').innerText = pad(d);
      document.getElementById('count-hours').innerText = pad(h);
      document.getElementById('count-minutes').innerText = pad(m);
      document.getElementById('count-seconds').innerText = pad(s);

      const headerText = `${d}d ${pad(h)}h ${pad(m)}m`;
      const headerElem = document.getElementById('header-countdown-text');
      if (headerElem) headerElem.innerText = headerText;
    };

    update();
    this.countdownTimer = setInterval(update, 1000);
  },

  async saveMonitorSettings(e) {
    e.preventDefault();
    const payload = {
      release_day_of_month: document.getElementById('cfg-release-day').value,
      release_time: document.getElementById('cfg-release-time').value,
      release_timezone: document.getElementById('cfg-release-tz').value,
      concurrency_limit: document.getElementById('cfg-concurrency').value,
    };

    try {
      const res = await this.apiFetch('/api/monitor/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Settings update failed.');
      this.toast('Monitoring configuration saved!', 'success');
      this.loadMonitoring();
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  // -------------------------------------------------------------------------
  // Multi-Client Session Manager
  // -------------------------------------------------------------------------
  async refreshActiveClientButtonLabel() {
    const btn = document.getElementById('vault-autofill-btn');
    if (!btn) return;
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const stored = await chrome.storage.local.get(['activeClient']);
        if (stored.activeClient && (stored.activeClient.name || stored.activeClient.surname)) {
          const label = `${stored.activeClient.name || ''} ${stored.activeClient.surname || ''}`.trim();
          btn.innerText = `⚡ Auto-Fill (${label})`;
          return;
        }
      }
    } catch (e) {}
    btn.innerText = '⚡ Auto-Fill Active Client';
  },

  async loadSessions(rethrow = false) {
    const grid = document.getElementById('sessions-card-grid');
    const tbody = document.getElementById('session-table-tbody');
    try {
      const res = await this.apiFetch('/api/sessions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const sessions = await res.json();

      if (sessions.length === 0) {
        if (grid) grid.innerHTML = '<p class="muted text-center" style="grid-column:1/-1;">No client sessions registered.</p>';
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="text-center muted">No client sessions registered.</td></tr>';
        return;
      }

      const getStatusBadge = (status) => {
        const s = (status || 'Ready').trim();
        if (s === 'Waiting for CAPTCHA') return '<span class="tag tag-warn" style="font-weight:700;">⚠ Waiting for CAPTCHA</span>';
        if (s === 'Waiting for OTP' || s === 'OTP Required') return '<span class="tag tag-warn" style="font-weight:700;">🔑 Waiting for OTP</span>';
        if (s === 'Running') return '<span class="tag tag-accent">● Running</span>';
        if (s === 'Ready') return '<span class="tag tag-success">✔ Ready</span>';
        if (s === 'Paused') return '<span class="tag" style="background:#e2e8f0; color:#475569;">⏸ Paused</span>';
        if (s === 'Disconnected') return '<span class="tag tag-rose">⚡ Disconnected</span>';
        if (s === 'Failed') return '<span class="tag tag-rose">✖ Failed</span>';
        if (s === 'Completed') return '<span class="tag tag-success">✔ Completed</span>';
        return `<span class="tag">${this.escapeHtml(s)}</span>`;
      };

      if (grid) {
        grid.innerHTML = sessions.map((s, idx) => {
          const isOpen = s.is_active;
          const status = s.session_status || 'Ready';
          const safeCid = this.escapeHtml(s.client_id);
          const seriesNum = s.series_number || (idx + 1);
          const ipBadge = this.formatClientIpBadge(s, false);

          return `
            <div class="session-card">
              <div class="session-card-head">
                <div>
                  <span class="session-client-name"><span class="tag tag-info" style="margin-right:0.35rem;">#${seriesNum}</span>${this.escapeHtml(s.client_name)}</span>
                  <p class="session-passport"><code>${this.escapeHtml(s.passport_number)}</code> • ${this.escapeHtml(s.visa_category)}</p>
                </div>
                ${getStatusBadge(status)}
              </div>

              <div style="margin-bottom:0.5rem;">${ipBadge}</div>

              <div class="session-step-box">
                <span class="muted" style="font-size:0.7rem; font-weight:600; text-transform:uppercase;">Workflow Step:</span>
                <p><strong>${this.escapeHtml(s.current_step)}</strong></p>
                ${s.error_message ? `<p class="text-rose" style="font-size:0.75rem; margin-top:0.25rem;">${this.escapeHtml(s.error_message)}</p>` : ''}
              </div>

              <div class="session-actions-row">
                ${isOpen ? `
                  <button type="button" class="btn btn-primary btn-sm" data-session-action="book" data-client-id="${safeCid}">⚡ Book Slots</button>
                  <button type="button" class="btn btn-outline btn-sm" data-session-action="inspect" data-client-id="${safeCid}">Inspect</button>
                  ${status === 'Paused'
                    ? `<button type="button" class="btn btn-outline btn-sm" data-session-action="resume" data-client-id="${safeCid}">Resume</button>`
                    : `<button type="button" class="btn btn-outline btn-sm" data-session-action="pause" data-client-id="${safeCid}">Pause</button>`}
                  <button type="button" class="btn btn-outline btn-sm text-rose" data-session-action="close" data-client-id="${safeCid}">Close</button>
                ` : `
                  <button type="button" class="btn btn-primary btn-sm" data-session-action="start" data-client-id="${safeCid}">Launch Isolated Portal</button>
                  ${(status === 'Failed' || status === 'Disconnected')
                    ? `<button type="button" class="btn btn-outline btn-sm text-rose" data-session-action="retry" data-client-id="${safeCid}">Retry</button>`
                    : ''}
                `}
              </div>
            </div>
          `;
        }).join('');
      }

      if (tbody) {
        tbody.innerHTML = sessions.map((s, idx) => {
          const isOpen = s.is_active;
          const status = s.session_status || 'Ready';
          const timeStr = s.last_activity ? String(s.last_activity).replace('T', ' ').substring(0, 19) : '--';
          const safeCid = this.escapeHtml(s.client_id);
          const seriesNum = s.series_number || (idx + 1);
          const ipBadge = this.formatClientIpBadge(s, false);

          return `
            <tr>
              <td data-label="Client">
                <strong><span class="tag tag-info" style="margin-right:0.35rem;">#${seriesNum}</span>${this.escapeHtml(s.client_name)}</strong>
                <div class="muted" style="font-size:0.75rem;">${safeCid} • <code>${this.escapeHtml(s.passport_number)}</code></div>
              </td>
              <td data-label="Session ID"><code>${this.escapeHtml(s.id || `SES-${s.client_id}`)}</code></td>
              <td data-label="PK IP">${ipBadge}</td>
              <td data-label="Step"><span style="font-size:0.85rem; font-weight:500;">${this.escapeHtml(s.current_step)}</span></td>
              <td data-label="Status">${getStatusBadge(status)}</td>
              <td data-label="Activity" style="font-family:monospace; font-size:0.78rem;">${this.escapeHtml(timeStr)}</td>
              <td data-label="Actions">
                <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
                  ${isOpen ? `
                    <button type="button" class="btn btn-primary btn-sm" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="book" data-client-id="${safeCid}">Book</button>
                    ${status === 'Paused'
                      ? `<button type="button" class="btn btn-outline btn-sm" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="resume" data-client-id="${safeCid}">Resume</button>`
                      : `<button type="button" class="btn btn-outline btn-sm" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="pause" data-client-id="${safeCid}">Pause</button>`}
                    <button type="button" class="btn btn-outline btn-sm" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="inspect" data-client-id="${safeCid}">Inspect</button>
                    <button type="button" class="btn btn-outline btn-sm text-rose" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="close" data-client-id="${safeCid}">Close</button>
                  ` : `
                    <button type="button" class="btn btn-outline btn-sm" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="start" data-client-id="${safeCid}">Launch</button>
                    <button type="button" class="btn btn-outline btn-sm text-rose" style="padding:0.2rem 0.5rem; font-size:0.75rem;" data-session-action="retry" data-client-id="${safeCid}">Retry</button>
                  `}
                </div>
              </td>
            </tr>
          `;
        }).join('');
      }
    } catch (e) {
      if (tbody && tbody.innerText.includes('Loading')) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-rose">Failed to load sessions.</td></tr>';
      }
      if (rethrow) throw e;
    }
  },

  async pauseSession(clientId) {
    try {
      this.toast(`Pausing session for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/pause`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not pause session.');
      this.toast(`Session paused for ${clientId}.`, 'info');
      this.loadSessions(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async resumeSession(clientId) {
    try {
      this.toast(`Resuming session for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/resume`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not resume session.');
      this.toast(`Session resumed for ${clientId}.`, 'success');
      this.loadSessions(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async retrySession(clientId) {
    try {
      this.toast(`Retrying session for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/retry`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not retry session.');
      this.toast(`Session re-initialized for ${clientId}.`, 'success');
      this.loadSessions(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async inspectSession(clientId) {
    try {
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/inspect`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Inspect failed.');
      const body = document.getElementById('inspect-modal-body');
      body.innerHTML = `
        <div class="cd-grid" style="grid-template-columns: repeat(2, 1fr); border-bottom: none; padding-bottom: 0;">
          <div class="cd-item"><span class="cd-label">Client ID</span><strong>${this.escapeHtml(clientId)}</strong></div>
          <div class="cd-item"><span class="cd-label">Status</span><strong>${this.escapeHtml(data.session_status || '--')}</strong></div>
          <div class="cd-item"><span class="cd-label">Current Step</span><strong>${this.escapeHtml(data.current_step || '--')}</strong></div>
          <div class="cd-item"><span class="cd-label">Browser Active</span><strong>${data.browser_open ? 'YES' : 'NO'}</strong></div>
          <div class="cd-item"><span class="cd-label">URL</span><strong>${this.escapeHtml(data.current_url || 'N/A')}</strong></div>
          <div class="cd-item"><span class="cd-label">Page Title</span><strong>${this.escapeHtml(data.page_title || 'N/A')}</strong></div>
        </div>
      `;
      document.getElementById('inspect-modal').classList.add('active');
    } catch (e) {
      this.toast(e.message || 'Error inspecting session.', 'error');
    }
  },

  closeInspectModal() {
    document.getElementById('inspect-modal').classList.remove('active');
  },

  async startSession(clientId) {
    try {
      this.toast(`Launching isolated browser context for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/start`, { method: 'POST' }, 30000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not start browser session.');
      this.toast(`Portal browser opened for ${clientId}.`, 'success');
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async bookAppointmentAction(clientId) {
    const customDate = prompt("Enter Appointment Date to search (DD/MM/YYYY or leave empty for client's preferred date):", '');
    if (customDate === null) return;
    try {
      this.toast(`Opening Book Appointment for ${clientId}...`, 'info');
      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/book-appointment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_date: customDate || undefined, auto_search: true }),
      }, 30000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Booking flow paused.');
      this.toast(`Filled booking fields for ${data.appointment_date || clientId}.`, 'success');
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async startClientBookingFlow(clientId) {
    try {
      this.toast(`⚡ Preparing booking autofill for ${clientId}...`, 'info');

      // Sync active client to extension storage & trigger content script if open in Chrome
      const cRes = await this.apiFetch(`/api/clients/${encodeURIComponent(clientId)}`);
      if (cRes.ok && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const clientFull = await cRes.json();
        const parts = (clientFull.full_name || '').trim().split(/\s+/).filter(Boolean);
        await chrome.storage.local.set({
          activeClient: {
            id: clientFull.id,
            name: (parts[0] || '').toUpperCase(),
            surname: (parts.length > 1 ? parts.slice(1).join(' ') : '').toUpperCase(),
            passport: clientFull.passport_number || '',
            dob: this.toFormDate(clientFull.dob || ''),
            expiry: this.toFormDate(clientFull.passport_expiry_date || ''),
            gender: clientFull.gender || 'Male',
            nationality: clientFull.nationality || 'Pakistan',
            visa_category: clientFull.visa_category || '',
            email: clientFull.email || '',
            phone: clientFull.phone || ''
          },
          portalCredentials: {
            u: clientFull.portal_username || '',
            p: clientFull.portal_password || ''
          }
        });

        if (chrome.tabs && chrome.tabs.query) {
          const tabs = await chrome.tabs.query({});
          const vfsTab = tabs.find((t) => t.url && t.url.includes('vfsglobal.com'));
          if (vfsTab) {
            await chrome.tabs.update(vfsTab.id, { active: true });
            chrome.tabs.sendMessage(vfsTab.id, { action: 'REFILL_ACTIVE_CLIENT' }, () => {
              void chrome.runtime.lastError;
            });
            this.toast(`✔ Triggered auto-fill on active VFS Japan tab for ${clientFull.full_name}!`, 'success');
            return;
          }
        }
      }

      const res = await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/book-appointment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_search: true })
      }, 20000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Open GVC tab or start a session first.');
      this.toast(`✔ Booking automation: ${data.current_step || 'Done'}`, 'success');
      this.loadClients();
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (e) {
      this.toast(e.message || 'Open a GVC portal tab first via Launch.', 'error');
    }
  },

  async closeSession(clientId) {
    try {
      await this.apiFetch(`/api/sessions/${encodeURIComponent(clientId)}/close`, { method: 'POST' });
      this.toast(`Session closed for ${clientId}.`, 'success');
      this.loadSessions(false);
    } catch (e) {
      this.toast('Error closing session.', 'error');
    }
  },

  // -------------------------------------------------------------------------
  // OTP Verification Center
  // -------------------------------------------------------------------------
  async loadOTPQueue(rethrow = false) {
    this.loadOtpWebhookInfo();
    const container = document.getElementById('otp-queue-list');
    try {
      const res = await this.apiFetch('/api/otp/queue');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const queue = await res.json();

      if (queue.length === 0) {
        container.innerHTML = `
          <div class="text-center muted" style="padding:3rem;">
            <p><strong>Zero OTPs pending.</strong></p>
            <p>When a client portal reaches the two-factor authentication checkpoint, their record appears here for human manual code entry.</p>
          </div>
        `;
        return;
      }

      container.innerHTML = queue.map((item) => {
        const safeCid = this.escapeHtml(item.client_id);
        return `
          <div class="otp-card">
            <div class="otp-info">
              <span class="tag tag-warn">AUTHENTICATION PAUSED</span>
              <h4>${this.escapeHtml(item.full_name)} (${safeCid})</h4>
              <p class="muted">Destination: Phone <strong>${this.escapeHtml(item.masked_phone)}</strong> • Email <strong>${this.escapeHtml(item.masked_email)}</strong></p>
              <p style="font-size:0.75rem; color:#9f1239; margin-top:0.25rem;">Expires in <strong>${Number(item.ttl_seconds_remaining) || 0}s</strong> • Official resend available via browser</p>
            </div>

            <div class="otp-input-row">
              <input type="text" class="otp-input" id="otp-input-${safeCid}" maxlength="8" placeholder="••••••" autocomplete="off">
              <button type="button" class="btn btn-primary" data-action="submit-otp" data-client-id="${safeCid}">Submit OTP</button>
            </div>
          </div>
        `;
      }).join('');
    } catch (e) {
      if (container) container.innerHTML = '<p class="text-rose text-center" style="padding:2rem;">Failed to load OTP queue.</p>';
      if (rethrow) throw e;
    }
  },

  async loadOtpWebhookInfo() {
    try {
      const res = await this.apiFetch('/api/otp/webhook-info');
      if (!res.ok) return;
      const data = await res.json();
      const inp = document.getElementById('otp-webhook-url-input');
      const badge = document.getElementById('otp-webhook-latest-badge');
      if (inp) inp.value = data.lan_webhook_url || `${API_BASE}${data.webhook_path}`;
      if (badge) {
        const latest = data.latest_sim_otp;
        if (latest && latest.otp_code) {
          badge.className = latest.auto_submitted ? 'tag tag-success' : 'tag tag-info';
          badge.innerText = `Last SIM OTP: ${latest.otp_code} (${latest.status || 'Received'})`;
        } else {
          badge.className = 'tag tag-info';
          badge.innerText = 'Waiting for SIM SMS';
        }
      }
    } catch (_) {}
  },

  async copyOtpWebhookUrl() {
    const inp = document.getElementById('otp-webhook-url-input');
    if (inp && inp.value) await this.copyTextSafely(inp.value, 'OTP Webhook URL');
  },

  async rotateOtpWebhookToken() {
    if (!confirm('Rotate OTP Webhook token? Purana URL SMS Forwarder mein update karna hoga.')) return;
    try {
      const res = await this.apiFetch('/api/otp/webhook-rotate', { method: 'POST' });
      if (!res.ok) throw new Error('Failed to rotate token');
      this.toast('✔ OTP Webhook token rotated!', 'success');
      await this.loadOtpWebhookInfo();
    } catch (e) {
      this.toast(e.message, 'error');
    }
  },

  async submitClientOTP(clientId) {
    const input = document.getElementById(`otp-input-${clientId}`);
    const code = (input ? input.value : '').trim();
    if (!code) {
      this.toast('Please enter the received OTP code.', 'error');
      return;
    }

    try {
      this.toast('Delivering OTP code to portal session...', 'info');
      const res = await this.apiFetch('/api/otp/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, otp_code: code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'OTP delivery failed.');

      this.toast('OTP code delivered to portal session.', 'success');
      this.loadOTPQueue();
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  // -------------------------------------------------------------------------
  // Document Vault
  // -------------------------------------------------------------------------
  async loadDocuments() {
    const tbody = document.getElementById('documents-table-tbody');
    try {
      const res = await this.apiFetch('/api/clients?limit=100');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const allClients = data.clients || [];

      const docsList = [];
      for (const c of allClients) {
        if (c.documents && c.documents.length > 0) {
          c.documents.forEach((d) => docsList.push({ ...d, client_name: c.full_name }));
        }
      }

      const sel = document.getElementById('upload-client-select');
      if (sel) {
        sel.innerHTML = allClients.map((c) => `<option value="${this.escapeHtml(c.id)}">${this.escapeHtml(c.full_name)} (${this.escapeHtml(c.passport_number)})</option>`).join('');
      }

      if (docsList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center muted">No uploaded documents found.</td></tr>';
        return;
      }

      tbody.innerHTML = docsList.map((d) => `
        <tr>
          <td><code>${this.escapeHtml(d.id)}</code></td>
          <td><strong>${this.escapeHtml(d.client_name)}</strong></td>
          <td><span class="tag tag-accent">${this.escapeHtml(d.document_type)}</span></td>
          <td><code>${this.escapeHtml(d.file_name)}</code></td>
          <td>${((Number(d.file_size_bytes) || 0) / 1024).toFixed(1)} KB</td>
          <td><span class="status-pill ready">Verified</span></td>
          <td>${this.escapeHtml((d.uploaded_at || '').substring(0, 10))}</td>
          <td>
            <button type="button" class="btn btn-outline btn-sm text-rose" data-action="delete-doc" data-doc-id="${this.escapeHtml(d.id)}">Delete</button>
          </td>
        </tr>
      `).join('');
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-center text-rose">Failed to load documents.</td></tr>';
    }
  },

  openUploadDocModal() {
    document.getElementById('upload-doc-modal').classList.add('active');
  },

  closeUploadDocModal() {
    document.getElementById('upload-doc-modal').classList.remove('active');
  },

  async submitDocumentUpload(e) {
    e.preventDefault();
    const clientId = document.getElementById('upload-client-select').value;
    const docType = document.getElementById('upload-doc-type').value;
    const fileInput = document.getElementById('upload-file-input');

    if (!fileInput.files || fileInput.files.length === 0) return;

    const formData = new FormData();
    formData.append('client_id', clientId);
    formData.append('document_type', docType);
    formData.append('file', fileInput.files[0]);

    try {
      this.toast('Encrypting and uploading document...', 'info');
      const res = await this.apiFetch('/api/documents/upload', {
        method: 'POST',
        body: formData,
      }, 20000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload failed.');

      this.toast('Document uploaded and verified!', 'success');
      this.closeUploadDocModal();
      this.loadDocuments();
      this.loadDashboardData(false);
      fileInput.value = '';
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  async deleteDocConfirm(docId) {
    if (!confirm(`Delete document record ${docId}?`)) return;
    try {
      const res = await this.apiFetch(`/api/documents/${encodeURIComponent(docId)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Deletion failed.');
      this.toast('Document record deleted.', 'success');
      this.loadDocuments();
    } catch (e) {
      this.toast('Error deleting document.', 'error');
    }
  },

  // -------------------------------------------------------------------------
  // Activity & Audit Logs
  // -------------------------------------------------------------------------
  async loadAuditLogs() {
    const tbody = document.getElementById('audit-table-tbody');
    try {
      const res = await this.apiFetch('/api/audit/logs?limit=100');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const logs = await res.json();

      if (logs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center muted">No activity logs recorded yet.</td></tr>';
        return;
      }

      tbody.innerHTML = logs.map((l) => `
        <tr>
          <td style="font-size:0.78rem; font-family:monospace;">${this.escapeHtml((l.timestamp || '').replace('T', ' ').substring(0, 19))}</td>
          <td><span class="tag tag-accent">${this.escapeHtml(l.action)}</span></td>
          <td><strong>${l.client_name ? `${this.escapeHtml(l.client_name)} (${this.escapeHtml(l.client_id)})` : this.escapeHtml(l.client_id || '--')}</strong></td>
          <td><span class="tag">${this.escapeHtml(l.user_role)}</span></td>
          <td style="color:#475569;">${this.escapeHtml(l.details)}</td>
        </tr>
      `).join('');
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="5" class="text-center text-rose">Failed to load audit logs.</td></tr>';
    }
  },

  // -------------------------------------------------------------------------
  // API & External Integrations Settings
  // -------------------------------------------------------------------------
  async loadApiSettings() {
    this.loadSettingsProxyState();
    try {
      const res = await this.apiFetch('/api/settings/api-keys');
      if (!res.ok) return;
      const data = await res.json();
      const badge = document.getElementById('settings-api-badge');
      const input = document.getElementById('input-2captcha-key');
      if (data.has_key) {
        if (badge) badge.innerHTML = `<span class="tag tag-success">✔ API Key Set (${this.escapeHtml(data.masked_key)})</span>`;
        if (input) input.placeholder = data.masked_key;
      } else {
        if (badge) badge.innerHTML = '<span class="tag tag-warn">No 2Captcha Key (Using Human Checkpoint)</span>';
      }
    } catch (e) {}
  },

  async saveApiSettings(event) {
    if (event) event.preventDefault();
    const key = (document.getElementById('input-2captcha-key')?.value || '').trim();
    if (!key) {
      this.toast('Please enter an API key or token.', 'error');
      return;
    }
    try {
      const res = await this.apiFetch('/api/settings/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ twocaptcha_api_key: key })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save API key');
      this.toast('2Captcha API key saved successfully!', 'success');
      document.getElementById('input-2captcha-key').value = '';
      this.loadApiSettings();
    } catch (err) {
      this.toast(err.message, 'error');
    }
  },

  // -------------------------------------------------------------------------
  // GVC Portal Credentials Vault
  // -------------------------------------------------------------------------
  async loadCredentialsStatus() {
    try {
      const res = await this.apiFetch('/api/credentials/status');
      if (!res.ok) return;
      const data = await res.json();

      const badge = document.getElementById('vault-status-badge');
      const headerUser = document.getElementById('header-portal-user');
      const deleteBtn = document.getElementById('vault-delete-btn');
      const userInput = document.getElementById('vault-input-username');
      const headerBtn = document.getElementById('header-portal-btn');

      if (data.saved && data.username) {
        if (badge) badge.innerHTML = `<span class="tag tag-success" style="font-weight:600;">✔ Saved: ${this.escapeHtml(data.username)}</span>`;
        if (headerUser) headerUser.innerText = `GVC: ${data.username}`;
        if (headerBtn) headerBtn.style.borderColor = '#10b981';
        if (userInput && !userInput.value) userInput.value = data.username;
        if (deleteBtn) deleteBtn.style.display = 'inline-block';
      } else {
        if (badge) badge.innerHTML = '<span class="tag tag-warn" style="font-weight:600;">⚠ No Portal Login Saved</span>';
        if (headerUser) headerUser.innerText = 'GVC Login: Not Saved';
        if (headerBtn) headerBtn.style.borderColor = '#f59e0b';
        if (deleteBtn) deleteBtn.style.display = 'none';
      }
    } catch (e) {}
  },

  toggleVaultPasswordVisibility() {
    const input = document.getElementById('vault-input-password');
    const btn = document.getElementById('vault-toggle-pass-btn');
    if (!input) return;
    if (input.type === 'password') {
      input.type = 'text';
      if (btn) btn.innerText = '🔒 Hide Password';
    } else {
      input.type = 'password';
      if (btn) btn.innerText = '👁 Show Password';
    }
  },

  async saveVaultCredentials(event) {
    if (event) event.preventDefault();
    const userInp = document.getElementById('vault-input-username');
    const passInp = document.getElementById('vault-input-password');
    const msg = document.getElementById('vault-feedback-msg');
    const saveBtn = document.getElementById('vault-save-btn');

    const username = (userInp?.value || '').trim();
    const password = (passInp?.value || '').trim();

    if (userInp) userInp.style.borderColor = '';
    if (passInp) passInp.style.borderColor = '';

    const showVaultMsg = (text, isErr) => {
      if (!msg) return;
      msg.style.display = 'block';
      msg.style.background = isErr ? '#fef2f2' : '#f0fdf4';
      msg.style.color = isErr ? '#dc2626' : '#16a34a';
      msg.style.border = isErr ? '1px solid #fecaca' : '1px solid #bbf7d0';
      msg.innerText = text;
    };

    if (!username) {
      if (userInp) { userInp.style.borderColor = '#dc2626'; userInp.focus(); }
      showVaultMsg('⚠ Enter GVC Portal Username / Email.', true);
      this.toast('Enter GVC Portal username / email.', 'error');
      return;
    }

    if (!password) {
      if (passInp) { passInp.style.borderColor = '#dc2626'; passInp.focus(); }
      showVaultMsg('⚠ Enter GVC Portal Password before saving.', true);
      this.toast('Enter GVC Portal password.', 'error');
      return;
    }

    const originalBtnText = saveBtn ? saveBtn.innerHTML : 'Save & Encrypt Login';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerText = 'Encrypting & Saving...';
    }

    try {
      const res = await this.apiFetch('/api/credentials/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save credentials.');

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ portalCredentials: { u: username, p: password } });
      }

      this.toast(`GVC portal login saved and encrypted for ${username}!`, 'success');
      showVaultMsg(`✔ Login credentials saved & encrypted (${username}).`, false);
      if (passInp) passInp.value = '';
      await this.loadCredentialsStatus();
    } catch (err) {
      this.toast(err.message, 'error');
      showVaultMsg(`✖ Error: ${err.message}`, true);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalBtnText;
      }
    }
  },

  async deleteVaultCredentials() {
    if (!confirm('Are you sure you want to remove the saved GVC portal credentials?')) return;
    try {
      const res = await this.apiFetch('/api/credentials/delete', { method: 'POST' });
      if (res.ok) {
        this.toast('Saved portal credentials removed.', 'info');
        const userInput = document.getElementById('vault-input-username');
        const passInput = document.getElementById('vault-input-password');
        const msg = document.getElementById('vault-feedback-msg');
        if (userInput) userInput.value = '';
        if (passInput) passInput.value = '';
        if (msg) msg.style.display = 'none';
        await this.loadCredentialsStatus();
      }
    } catch (e) {
      this.toast('Failed to remove credentials.', 'error');
    }
  },

  async launchMasterPortalLogin() {
    try {
      this.toast('Opening GVC portal...', 'info');
      const portalUrl = 'https://visa.vfsglobal.com/pak/en/jpn/login';
      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: portalUrl });
        this.toast('GVC Portal tab opened. Active storage credentials will auto-fill.', 'success');
        return;
      }
      const res = await this.apiFetch('/api/login/use-saved', { method: 'POST' }, 20000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to launch portal.');
      this.toast('GVC Portal browser opened! Complete CAPTCHA in the window.', 'success');
      this.loadSessions(false);
      this.loadDashboardData(false);
    } catch (e) {
      this.toast(e.message, 'error');
    }
  },

  async autoFillActiveClientPortal() {
    let targetClientId = '';
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const stored = await chrome.storage.local.get(['activeClient']);
        if (stored.activeClient && stored.activeClient.id) {
          targetClientId = stored.activeClient.id;
        }
      }
    } catch (e) {}

    if (!targetClientId) {
      if (!this.clientsCache.length) {
        await this.loadClients();
      }
      const ready = this.clientsCache.find((c) => c.application_status === 'Ready') || this.clientsCache[0];
      if (ready) targetClientId = ready.id;
    }

    if (!targetClientId) {
      this.toast('No active client selected. Launch a client from Client Management first.', 'error');
      return;
    }

    return this.startClientBookingFlow(targetClientId);
  },

  // -------------------------------------------------------------------------
  // Pakistan / Islamabad Proxy Gateway (Chrome Extension + Backend Sessions)
  // -------------------------------------------------------------------------
  sendExtensionMsg(payload) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: 'Chrome extension runtime unavailable in standalone mode.' });
        return;
      }
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(resp || { ok: false, error: 'Empty response from background worker.' });
        }
      });
    });
  },

  showProxyFeedback(text, isErr = false, targetId = 'proxy-feedback-msg') {
    const msg = document.getElementById(targetId);
    if (!msg) return;
    msg.style.display = 'block';
    msg.style.background = isErr ? '#fef2f2' : '#f0fdf4';
    msg.style.color = isErr ? '#dc2626' : '#166534';
    msg.style.border = isErr ? '1px solid #fecaca' : '1px solid #bbf7d0';
    msg.innerText = text;
  },

  readProxyFormValues() {
    return {
      host: (document.getElementById('proxy-host')?.value || '').trim() || 'pk.decodo.com',
      port: Number(document.getElementById('proxy-port')?.value) || 10001,
      country: (document.getElementById('proxy-country')?.value || '').trim().toLowerCase(),
      city: (document.getElementById('proxy-city')?.value || '').trim().toLowerCase(),
      sessionDuration: Number(document.getElementById('proxy-sticky-min')?.value) || 10,
      username: (document.getElementById('proxy-username')?.value || '').trim(),
      password: (document.getElementById('proxy-password')?.value || '').trim(),
      routingMode: (document.getElementById('proxy-routing-mode')?.value === 'vfs_only' || document.getElementById('proxy-routing-mode')?.value === 'gvc_only') ? 'vfs_only' : 'all'
    };
  },

  populateProxyForm(proxy) {
    if (!proxy) return;
    this.lastProxyState = proxy;
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = v;
    };
    setVal('proxy-host', proxy.host || 'pk.decodo.com');
    setVal('proxy-port', proxy.port || 10001);
    setVal('proxy-country', proxy.country ?? 'pk');
    setVal('proxy-city', proxy.city ?? 'pakistan');
    setVal('proxy-sticky-min', proxy.sessionDuration ?? 10);
    if (proxy.username) setVal('proxy-username', proxy.username);
    const normRouting = (proxy.routingMode === 'gvc_only' || !proxy.routingMode) ? 'vfs_only' : proxy.routingMode;
    setVal('proxy-routing-mode', normRouting);
    setVal('settings-proxy-routing', normRouting);

    const passEl = document.getElementById('proxy-password');
    if (passEl) {
      passEl.placeholder = proxy.hasPassword
        ? '•••••••• (Saved — leave blank to keep)'
        : 'Enter proxy password';
    }

    const badge = document.getElementById('proxy-gateway-badge');
    const settingsBadge = document.getElementById('settings-proxy-status-badge');
    let badgeHtml = '<span class="tag tag-warn">Not Configured</span>';
    let shortSettingsHtml = '<span class="tag tag-warn">Not Configured</span>';
    if (proxy.lastError) {
      badgeHtml = `<span class="tag tag-rose">⚠ ${this.escapeHtml(proxy.lastError)}</span>`;
      shortSettingsHtml = `<span class="tag tag-rose" title="${this.escapeHtml(proxy.lastError)}">⚠ OFF (Auto-Paused)</span>`;
    } else if (proxy.enabled) {
      const ip = proxy.lastIpInfo;
      const lbl = ip && ip.ip
        ? `✔ ON • ${ip.ip} (${ip.city || ''}${ip.country ? `, ${ip.country}` : ''})`
        : `✔ CHROME PROXY ON (${proxy.city || proxy.country || 'PK'})`;
      badgeHtml = `<span class="tag tag-success">${this.escapeHtml(lbl)}</span>`;
      shortSettingsHtml = badgeHtml;
    } else if (proxy.hasPassword && proxy.username) {
      badgeHtml = '<span class="tag tag-info">OFF (Direct Internet)</span>';
      shortSettingsHtml = badgeHtml;
    }
    if (badge) badge.innerHTML = badgeHtml;
    if (settingsBadge) settingsBadge.innerHTML = shortSettingsHtml;

    const settingsChk = document.getElementById('settings-chrome-proxy-toggle');
    if (settingsChk) settingsChk.checked = Boolean(proxy.enabled);

    const headerPill = document.getElementById('header-proxy-pill');
    const headerLbl = document.getElementById('header-proxy-label');
    if (headerPill && headerLbl) {
      headerPill.classList.remove('is-on', 'is-err');
      if (proxy.enabled) {
        headerPill.classList.add('is-on');
        const ctry = proxy.lastIpInfo?.country || 'PK';
        headerLbl.innerText = `Proxy: ON (${ctry})`;
        headerPill.title = 'Click to turn Decodo Proxy OFF immediately (restore Direct Internet)';
      } else if (proxy.lastError) {
        headerPill.classList.add('is-err');
        headerLbl.innerText = 'Proxy: OFF (Paused)';
        headerPill.title = proxy.lastError;
      } else {
        headerLbl.innerText = 'Proxy: OFF';
        headerPill.title = 'Open Settings -> Decodo Proxy Control';
      }
    }
  },

  async loadProxyGateway() {
    try {
      const [clientsRes, netRes, extRes] = await Promise.allSettled([
        this.apiFetch('/api/clients?limit=100'),
        this.apiFetch('/api/network/configs'),
        this.sendExtensionMsg({ action: 'PROXY_GET_STATE' })
      ]);

      let clients = [];
      if (clientsRes.status === 'fulfilled' && clientsRes.value.ok) {
        const d = await clientsRes.value.json();
        clients = Array.isArray(d.clients) ? d.clients : [];
      }

      const targetSel = document.getElementById('proxy-target-client');
      if (targetSel && clients.length) {
        const prev = targetSel.value;
        targetSel.innerHTML = '<option value="__ALL_READY__">All Ready Clients</option>' +
          clients.map((c) => `<option value="${this.escapeHtml(c.id)}">${this.escapeHtml(c.full_name)} (${this.escapeHtml(c.id)})</option>`).join('');
        if (prev && Array.from(targetSel.options).some((o) => o.value === prev)) {
          targetSel.value = prev;
        }
      }

      if (netRes.status === 'fulfilled' && netRes.value.ok) {
        const netConfigs = await netRes.value.json();
        const strip = document.getElementById('proxy-clients-status');
        if (strip && Array.isArray(netConfigs)) {
          strip.innerHTML = netConfigs.map((n, idx) => {
            const st = n.connection_status || 'UNCONFIGURED';
            const cls = st === 'HEALTHY'
              ? 'tag-success'
              : (st === 'AUTO_ASSIGNED' || st === 'CONFIGURED'
                ? 'tag-info'
                : (st === 'UNCONFIGURED' ? 'tag-warn' : 'tag-rose'));
            const sNum = n.series_number || (idx + 1);
            const ipLabel = n.exit_ip ? `🇵🇰 ${n.exit_ip}` : (n.proxy_server || '');
            return `<span class="proxy-client-chip"><strong>#${sNum} ${this.escapeHtml(n.client_name)}</strong> (${this.escapeHtml(n.client_id)}): <span class="tag ${cls}">${this.escapeHtml(st)}</span>${ipLabel ? ` <code>${this.escapeHtml(ipLabel)}</code>` : ''}${n.error_details ? ` <span class="muted">${this.escapeHtml(n.error_details)}</span>` : ''}</span>`;
          }).join('');
        }
      }

      if (extRes.status === 'fulfilled' && extRes.value && extRes.value.ok) {
        this.populateProxyForm(extRes.value.proxy);
      }
    } catch (e) {}
  },

  toggleProxyPasswordVisibility() {
    const input = document.getElementById('proxy-password');
    const btn = document.getElementById('proxy-toggle-pass-btn');
    if (!input) return;
    if (input.type === 'password') {
      input.type = 'text';
      if (btn) btn.innerText = '🔒 Hide';
    } else {
      input.type = 'password';
      if (btn) btn.innerText = '👁 Show';
    }
  },

  async parseQuickProxyInput() {
    const raw = (document.getElementById('proxy-quick-paste')?.value || '').trim();
    if (!raw) {
      this.toast('Paste a host:port:username:password string first.', 'error');
      return;
    }
    const resp = await this.sendExtensionMsg({ action: 'PROXY_PARSE_STRING', raw });
    if (!resp || !resp.ok || !resp.parsed) {
      this.showProxyFeedback('Could not recognize format. Use host:port:user:pass or http://user:pass@host:port', true);
      return;
    }
    const p = resp.parsed;
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = v;
    };
    setVal('proxy-host', p.host);
    setVal('proxy-port', p.port);
    if (p.username) setVal('proxy-username', p.username);
    if (p.password) setVal('proxy-password', p.password);
    if (p.country) setVal('proxy-country', p.country);
    if (p.city) setVal('proxy-city', p.city);
    if (p.sessionDuration) setVal('proxy-sticky-min', p.sessionDuration);
    this.showProxyFeedback(`Parsed ${p.host}:${p.port}. Click "Save & Enable Chrome Proxy" or "Save to Isolated Client(s)".`, false);
  },

  async saveAndApplyChromeProxy(enableProxy = true) {
    const cfg = this.readProxyFormValues();
    if (!cfg.username) {
      this.toast('Enter Proxy Username first.', 'error');
      return;
    }
    const resp = await this.sendExtensionMsg({
      action: 'PROXY_SAVE_APPLY',
      config: { ...cfg, enabled: enableProxy }
    });
    if (!resp || !resp.ok) {
      this.showProxyFeedback(`✖ ${resp?.error || 'Failed to apply Chrome proxy'}`, true);
      this.toast(resp?.error || 'Proxy apply failed', 'error');
      return;
    }
    const passEl = document.getElementById('proxy-password');
    if (passEl) passEl.value = '';
    this.populateProxyForm(resp.proxy);
    this.toast(enableProxy ? 'Chrome Proxy enabled! Testing live IP...' : 'Proxy saved & turned OFF.', 'success');
    await this.saveProxyToBackendClients(true, resp.proxy);
    if (enableProxy) await this.testChromeProxyLive();
  },

  async toggleChromeProxyOff() {
    return this.toggleDecodoMasterProxy(false);
  },

  async loadSettingsProxyState() {
    try {
      const res = await this.apiFetch('/api/settings');
      if (!res.ok) return;
      const cfg = await res.json();
      const enabled = String(cfg.proxy_enabled || 'false').toLowerCase() === 'true';
      const chk = document.getElementById('settings-backend-proxy-toggle');
      const lbl = document.getElementById('settings-backend-proxy-state');
      if (chk) chk.checked = enabled;
      if (lbl) {
        lbl.className = enabled ? 'tag tag-success' : 'tag tag-info';
        lbl.innerText = enabled ? 'ON (Active)' : 'OFF (Direct)';
      }
    } catch (_) {}
  },

  async setBackendProxyEnabled(enabled, silent = false) {
    try {
      const res = await this.apiFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proxy_enabled: enabled ? 'true' : 'false' })
      });
      if (!res.ok) throw new Error('Failed to update backend proxy switch');
      await this.loadSettingsProxyState();
      if (!silent) {
        const msg = enabled
          ? '✔ Isolated Playwright session proxy turned ON.'
          : '✔ Isolated Playwright session proxy turned OFF (direct connection).';
        this.showProxyFeedback(msg, false, 'settings-proxy-feedback');
        this.toast(msg, 'info');
      }
    } catch (e) {
      if (!silent) {
        this.showProxyFeedback(`✖ ${e.message}`, true, 'settings-proxy-feedback');
        this.toast(e.message, 'error');
      }
    }
  },

  async toggleDecodoMasterProxy(enable) {
    if (!enable) {
      const resp = await this.sendExtensionMsg({ action: 'PROXY_TOGGLE', enabled: false });
      await this.setBackendProxyEnabled(false, true);
      if (resp && resp.ok) {
        this.populateProxyForm(resp.proxy);
        const msg = '✔ Decodo Proxy turned OFF — Direct internet active (all websites & dashboard.decodo.com open).';
        this.showProxyFeedback(msg, false, 'proxy-feedback-msg');
        this.showProxyFeedback(msg, false, 'settings-proxy-feedback');
        this.toast('Decodo Proxy turned OFF (Direct Internet)', 'info');
      } else {
        const errMsg = resp?.error || 'Could not disable proxy.';
        this.showProxyFeedback(errMsg, true, 'proxy-feedback-msg');
        this.showProxyFeedback(errMsg, true, 'settings-proxy-feedback');
      }
      return;
    }

    this.showProxyFeedback('Enabling Decodo Proxy & verifying connection...', false, 'settings-proxy-feedback');
    const toggleResp = await this.sendExtensionMsg({ action: 'PROXY_TOGGLE', enabled: true });
    if (!toggleResp || !toggleResp.ok) {
      const errMsg = toggleResp?.error || 'Proxy credentials missing. Configure Host/User/Pass in Multi-Client Sessions first.';
      this.showProxyFeedback(`✖ ${errMsg}`, true, 'settings-proxy-feedback');
      this.toast(errMsg, 'error');
      this.populateProxyForm(toggleResp?.proxy || { ...(this.lastProxyState || {}), enabled: false });
      return;
    }
    this.populateProxyForm(toggleResp.proxy);

    const ipResp = await this.sendExtensionMsg({ action: 'PROXY_TEST_IP', autoDisableOnFail: true });
    if (ipResp && ipResp.proxy) this.populateProxyForm(ipResp.proxy);
    if (ipResp && ipResp.ok && ipResp.ipInfo) {
      await this.setBackendProxyEnabled(true, true);
      const ip = ipResp.ipInfo;
      const msg = `✔ Decodo Proxy ON! Exit IP: ${ip.ip} (${ip.city || ''}, ${ip.country || ''}) • ${ip.latencyMs}ms`;
      this.showProxyFeedback(msg, false, 'settings-proxy-feedback');
      this.showProxyFeedback(msg, false, 'proxy-feedback-msg');
      this.toast(`Decodo Proxy ON (${ip.ip})`, 'success');
    } else {
      const errMsg = ipResp?.error || 'Decodo Proxy failed live check.';
      this.showProxyFeedback(`✖ ${errMsg}`, true, 'settings-proxy-feedback');
      this.showProxyFeedback(`✖ ${errMsg}`, true, 'proxy-feedback-msg');
      this.toast(errMsg, 'error');
    }
  },

  async updateProxyRoutingScope(routingMode) {
    const mode = routingMode === 'all' ? 'all' : 'vfs_only';
    const resp = await this.sendExtensionMsg({
      action: 'PROXY_SAVE_APPLY',
      config: { routingMode: mode },
      preserveEnabled: true
    });
    if (resp && resp.ok) {
      this.populateProxyForm(resp.proxy);
      const label = mode === 'vfs_only'
        ? 'Routing set to VFS Japan Portal Only (other websites stay Direct).'
        : 'Routing set to All Websites (dashboard.decodo.com bypassed).';
      this.showProxyFeedback(`✔ ${label}`, false, 'settings-proxy-feedback');
      this.toast(label, 'info');
    }
  },

  async testSettingsProxyLive() {
    return this.testChromeProxyLive('settings-proxy-feedback');
  },

  handleHeaderProxyPillClick() {
    if (this.lastProxyState && this.lastProxyState.enabled) {
      this.toggleDecodoMasterProxy(false);
    } else {
      this.navigate('settings');
    }
  },

  async saveProxyToBackendClients(silent = false, proxySnapshot = null) {
    const formVals = this.readProxyFormValues();
    const targetVal = document.getElementById('proxy-target-client')?.value || '__ALL_READY__';
    if (!formVals.username) {
      if (!silent) this.toast('Enter Proxy Username first.', 'error');
      return;
    }

    try {
      const cRes = await this.apiFetch('/api/clients?limit=100');
      if (!cRes.ok) throw new Error('Backend offline');
      const data = await cRes.json();
      const clients = Array.isArray(data.clients) ? data.clients : [];
      const targets = targetVal === '__ALL_READY__'
        ? clients.filter((c) => c.application_status === 'Ready')
        : clients.filter((c) => c.id === targetVal);

      if (!targets.length) {
        if (!silent) this.toast('No matching backend clients found.', 'error');
        return;
      }

      let snapshot = proxySnapshot;
      if (!snapshot || !snapshot.effectiveUsername) {
        const extSave = await this.sendExtensionMsg({
          action: 'PROXY_SAVE_APPLY',
          preserveEnabled: true,
          config: formVals
        });
        if (extSave && extSave.ok && extSave.proxy) {
          snapshot = extSave.proxy;
          this.populateProxyForm(snapshot);
        }
      }
      const effUser = (snapshot && snapshot.effectiveUsername) ? snapshot.effectiveUsername : formVals.username;

      const pkHost = formVals.host && formVals.host.toLowerCase().endsWith('decodo.com') ? 'pk.decodo.com' : formVals.host;
      for (let idx = 0; idx < targets.length; idx++) {
        const c = targets[idx];
        const seriesNum = Number(c.series_number) || (idx + 1);
        const clientPort = pkHost === 'pk.decodo.com' ? (10000 + seriesNum) : (Number(formVals.port) || 10001);
        let clientUser = effUser;
        if (clientUser.includes('-session-')) {
          clientUser = clientUser.replace(/-session-[a-zA-Z0-9_]+/, `-session-gvcpk${seriesNum}`);
        }
        const payload = {
          proxy_server: `http://${pkHost}:${clientPort}`,
          proxy_username: clientUser,
          proxy_password: formVals.password || ''
        };
        const r = await this.apiFetch(`/api/network/configs/${encodeURIComponent(c.id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!r.ok) throw new Error(`Failed saving config for ${c.id}`);
      }
      await this.apiFetch('/api/network/reindex', { method: 'POST' });

      if (!silent) {
        const portNote = targets.length > 1
          ? `PK Series 1-${targets.length} (ports 10001-${10000 + targets.length})`
          : `${pkHost}:${10000 + (Number(targets[0].series_number) || 1)}`;
        this.showProxyFeedback(`✔ Saved Pakistan-only proxy (${portNote}) for ${targets.length} client(s).`, false);
        this.toast(`Saved Pakistan proxy series for ${targets.length} client(s).`, 'success');
      }
      await this.loadClients();
      await this.loadProxyGateway();
    } catch (e) {
      if (!silent) this.showProxyFeedback(`⚠ Backend save skipped: ${e.message}`, true);
    }
  },

  async rotateProxySession() {
    this.showProxyFeedback('Rotating Pakistan sticky IP...', false);
    const resp = await this.sendExtensionMsg({ action: 'PROXY_ROTATE_SESSION' });
    if (!resp || !resp.ok) {
      this.showProxyFeedback(`✖ ${resp?.error || 'Rotation failed'}`, true);
      return;
    }
    this.populateProxyForm(resp.proxy);
    const ip = resp.ipResult && resp.ipResult.ok ? resp.ipResult.ipInfo : null;
    if (ip) {
      this.showProxyFeedback(`✔ Rotated! New IP: ${ip.ip} (${ip.city}, ${ip.country} • ${ip.org}) [${ip.latencyMs}ms]`, false);
      this.toast(`New IP: ${ip.ip} (${ip.city})`, 'success');
    } else {
      this.showProxyFeedback(`✔ Session rotated to ${resp.proxy.sessionId}. Turn Chrome Proxy ON to test live IP.`, false);
    }
  },

  async testChromeProxyLive(targetId = 'proxy-feedback-msg') {
    this.showProxyFeedback('Testing Chrome live exit IP via ipinfo.io...', false, targetId);
    const resp = await this.sendExtensionMsg({ action: 'PROXY_TEST_IP' });
    if (resp && resp.proxy) this.populateProxyForm(resp.proxy);
    if (resp && resp.ok && resp.ipInfo) {
      const ip = resp.ipInfo;
      const isPk = (ip.country || '').toUpperCase() === 'PK';
      this.showProxyFeedback(
        `${isPk ? '✔' : '⚠'} Chrome Live IP: ${ip.ip} — ${ip.city || 'Unknown'}, ${ip.country || ''} (${ip.org || 'ISP'}) • ${ip.latencyMs}ms`,
        !isPk,
        targetId
      );
      this.toast(`Chrome IP: ${ip.ip} (${ip.city}, ${ip.country})`, isPk ? 'success' : 'error');
    } else {
      this.showProxyFeedback(`✖ ${resp?.error || 'Live IP check failed'}`, true, targetId);
      this.toast(resp?.error || 'Live IP check failed', 'error');
    }
  },

  async testBackendClientProxy() {
    const sel = document.getElementById('proxy-target-client');
    const selectedVal = sel ? sel.value : '';
    let targetIds = [];
    if (!selectedVal || selectedVal === '__ALL_READY__') {
      if (!this.clientsCache.length) await this.loadClients();
      targetIds = this.clientsCache
        .filter((c) => c.application_status === 'Ready')
        .map((c) => c.id);
      if (!targetIds.length && this.clientsCache[0]) targetIds = [this.clientsCache[0].id];
    } else {
      targetIds = [selectedVal];
    }

    this.showProxyFeedback(`Testing isolated browser proxy for ${targetIds.length} client(s)...`, false);
    try {
      const results = [];
      const batchSize = 4;
      for (let i = 0; i < targetIds.length; i += batchSize) {
        const chunk = targetIds.slice(i, i + batchSize);
        const batchRes = await Promise.all(
          chunk.map(async (cid) => {
            const res = await this.apiFetch(`/api/network/configs/${encodeURIComponent(cid)}/test`, { method: 'POST' }, 30000);
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || `Test failed for ${cid}`);
            return data;
          })
        );
        results.push(...batchRes);
      }
      const allHealthy = results.every((r) => r.connection_status === 'HEALTHY');
      const summary = results
        .map((r) => `${r.connection_status === 'HEALTHY' ? '✔' : '✖'} ${r.client_name || r.client_id} (${r.proxy_server}): ${r.error_details || r.connection_status}`)
        .join(' | ');
      this.showProxyFeedback(summary, !allHealthy);
      await this.loadProxyGateway();
    } catch (e) {
      this.showProxyFeedback(`✖ Backend test failed: ${e.message}`, true);
    }
  },

  // -------------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------------
  toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerText = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  },

  escapeHtml(str) {
    if (str === undefined || str === null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  safeSlug(str) {
    return String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }
};

window.App = App;

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => App.init());
} else {
  App.init();
}
