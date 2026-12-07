// content.js - Japan VFS Global Multi-Client Auto-Fill Content Script (MV3)

(function () {
  'use strict';

  if (!window.location.hostname.includes('vfsglobal.com')) return;
  if (window.top !== window) return;

  let lastUrl = window.location.origin + window.location.pathname;
  let loginFilledForUrl = '';
  let bookingFilledForClientKey = '';
  let genderAttemptedForKey = '';
  let searchClickedForKey = '';
  let navigated = false;
  let isRunning = false;

  function setVal(el, val) {
    if (!el || val === undefined || val === null || val === '') return false;
    const strVal = String(val);
    if (el.value === strVal) return false;

    try {
      el.focus();
      const proto = el.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : el.tagName === 'TEXTAREA'
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) {
        desc.set.call(el, strVal);
      } else {
        el.value = strVal;
      }

      if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
        el._valueTracker.setValue('');
      }

      if ((el.type || '').toLowerCase() !== 'password') {
        el.setAttribute('value', strVal);
      }

      ['input', 'change', 'blur'].forEach((evt) => {
        el.dispatchEvent(new Event(evt, { bubbles: true, cancelable: true }));
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function showBanner(msg, color, actionBtn) {
    if (!document.body) return;
    let b = document.getElementById('gvc-ext-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'gvc-ext-banner';
      Object.assign(b.style, {
        position: 'fixed',
        top: '12px',
        right: '12px',
        zIndex: '2147483647',
        padding: '10px 16px',
        borderRadius: '8px',
        fontSize: '13px',
        fontWeight: '700',
        color: '#ffffff',
        fontFamily: 'Segoe UI, -apple-system, sans-serif',
        boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
        transition: 'opacity 0.3s ease',
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        maxWidth: '460px'
      });
      document.body.appendChild(b);
    }
    b.style.backgroundColor = color || '#059669';
    b.innerHTML = '';

    const textSpan = document.createElement('span');
    textSpan.textContent = msg;
    b.appendChild(textSpan);

    if (actionBtn && actionBtn.label && typeof actionBtn.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = actionBtn.label;
      Object.assign(btn.style, {
        background: 'rgba(255,255,255,0.22)',
        color: '#ffffff',
        border: '1px solid rgba(255,255,255,0.45)',
        borderRadius: '5px',
        padding: '3px 9px',
        fontSize: '12px',
        fontWeight: '700',
        cursor: 'pointer',
        whiteSpace: 'nowrap'
      });
      btn.addEventListener('click', actionBtn.onClick);
      b.appendChild(btn);
    }

    b.style.opacity = '1';
    clearTimeout(b._timer);
    if (!actionBtn || !actionBtn.sticky) {
      b._timer = setTimeout(() => {
        b.style.opacity = '0';
      }, 9000);
    }
  }

  function toFormDate(dateStr, inputEl) {
    if (!dateStr) return '';
    const trimmed = String(dateStr).trim();
    const isHtmlDate = inputEl && (inputEl.type || '').toLowerCase() === 'date';

    if (isHtmlDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
      const slash = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (slash) return `${slash[3]}-${slash[2]}-${slash[1]}`;
      return trimmed;
    }

    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const dash = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dash) return `${dash[3]}/${dash[2]}/${dash[1]}`;
    return trimmed;
  }

  async function getClientData() {
    const empty = {
      id: '',
      surname: '',
      name: '',
      dob: '',
      passport: '',
      expiry: '',
      gender: 'Male',
      nationality: 'Pakistan',
      email: '',
      phone: '',
      preferred_appointment_time: 'ANY',
      location: '',
      visa_category: '',
      portal_user: '',
      portal_pass: '',
      extensionActive: true
    };

    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        return empty;
      }
      const stored = await chrome.storage.local.get(['activeClient', 'portalCredentials', 'extensionActive']);
      empty.extensionActive = stored.extensionActive !== false;

      if (stored.activeClient) {
        const c = stored.activeClient;
        empty.id = c.id || '';
        empty.surname = c.surname || '';
        empty.name = c.name || '';
        empty.dob = c.dob || '';
        empty.passport = c.passport || '';
        empty.expiry = c.expiry || '';
        empty.gender = c.gender || 'Male';
        empty.nationality = c.nationality || 'Pakistan';
        empty.location = c.location || c.center || '';
        empty.visa_category = c.visa_category || '';
        empty.email = c.email || '';
        empty.phone = c.phone || '';
        empty.preferred_appointment_time = c.preferred_appointment_time || 'ANY';
      }
      if (stored.portalCredentials) {
        empty.portal_user = stored.portalCredentials.u || '';
        empty.portal_pass = stored.portalCredentials.p || '';
      }
    } catch (e) {}

    return empty;
  }

  function findClientTable() {
    const tables = Array.from(document.querySelectorAll('table'));
    return tables.find((t) => {
      const text = (t.textContent || '').toLowerCase();
      return text.includes('surname') && (text.includes('passport') || text.includes('date of birth'));
    }) || null;
  }

  function isBookingPage() {
    return !!findClientTable();
  }

  function isLoginPage() {
    if (window.location.pathname.includes('/your-details') || window.location.pathname.includes('/application-detail')) {
      return false;
    }
    return !!Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible) && !isBookingPage();
  }

  function isVisible(el) {
    if (!el || !el.isConnected || el.disabled) return false;
    if (el.getClientRects().length === 0) return false;
    let cur = el;
    while (cur && cur !== document.documentElement) {
      if (cur.hasAttribute?.('hidden') || cur.getAttribute?.('aria-hidden') === 'true') return false;
      const st = window.getComputedStyle(cur);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) {
        return false;
      }
      if ((st.overflow === 'hidden' || st.overflowY === 'hidden') && cur.getBoundingClientRect().height <= 1) {
        return false;
      }
      cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  async function fillLogin() {
    const urlKey = window.location.href;
    if (loginFilledForUrl === urlKey) return;
    if (!isLoginPage()) return;

    const passInput = Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible);
    if (!passInput) return;

    const userCandidates = [
      '#email',
      'input[formcontrolname="username"]',
      'input[formcontrolname="email"]',
      '#username',
      'input[name="username"]',
      'input[name*="user" i]',
      'input[name*="email" i]',
      'input[placeholder*="email" i]',
      'input[placeholder*="e-mail" i]',
      'input[placeholder*="username" i]',
      'input[type="email"]'
    ];
    let userInput = null;
    for (const sel of userCandidates) {
      const cand = Array.from(document.querySelectorAll(sel)).find((el) => el !== passInput && isVisible(el));
      if (cand) {
        userInput = cand;
        break;
      }
    }
    if (!userInput) {
      userInput = Array.from(document.querySelectorAll('input')).find((el) => {
        const t = (el.type || 'text').toLowerCase();
        return (t === 'text' || t === 'email') && el !== passInput && isVisible(el);
      });
    }
    if (!userInput) return;

    const client = await getClientData();
    if (!client.extensionActive || !client.portal_user || !client.portal_pass) return;

    const uChanged = setVal(userInput, client.portal_user);
    const pChanged = setVal(passInput, client.portal_pass);

    loginFilledForUrl = urlKey;
    if (uChanged || pChanged) {
      showBanner(`VFS Japan login filled for ${client.portal_user}. Complete verification & Sign in.`, '#059669');
    }
  }

  function isDateLikeInput(el) {
    if (!el) return false;
    const type = (el.type || '').toLowerCase();
    if (type === 'date' || type === 'datetime-local') return true;
    const meta = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.className || ''}`.toLowerCase();
    if (type === 'email' || type === 'tel' || meta.includes('mail') || meta.includes('phone') || meta.includes('mobile')) {
      return false;
    }
    if (meta.includes('date') || meta.includes('appoint') || meta.includes('calendar') || meta.includes('birth') || meta.includes('expir')) {
      return true;
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test((el.value || '').trim())) return true;

    const nextSib = el.nextElementSibling;
    if (nextSib && (nextSib.matches('[class*="calendar" i], .ui-datepicker-trigger, button.cal-btn') || nextSib.querySelector('[class*="calendar" i], .fa-calendar'))) {
      return true;
    }
    const parent = el.parentElement;
    if (parent && parent.querySelectorAll('input:not([type="hidden"])').length === 1 &&
        parent.querySelector('[class*="calendar" i], .ui-datepicker-trigger, button.cal-btn')) {
      return true;
    }
    return false;
  }

  function findInputOutsideTableByLabel(table, labelPatterns, inputSelectors) {
    const isCandidateInput = (i) => {
      if (!i || (table && table.contains(i)) || !isVisible(i)) return false;
      if (i.classList.contains('select2-search__field')) return false;
      const t = (i.type || 'text').toLowerCase();
      if (!['text', 'email', 'tel', 'number', ''].includes(t)) return false;
      if (isDateLikeInput(i)) return false;
      return true;
    };

    // 1. Direct attribute selectors first (most reliable)
    for (const sel of inputSelectors) {
      const cand = Array.from(document.querySelectorAll(sel)).find(isCandidateInput);
      if (cand) return cand;
    }

    // 2. Label association + strict DOM-order search before the next label
    const allLabels = Array.from(document.querySelectorAll('label'));
    const allInputs = Array.from(document.querySelectorAll('input')).filter(isCandidateInput);

    for (let li = 0; li < allLabels.length; li++) {
      const lbl = allLabels[li];
      if (table && table.contains(lbl)) continue;
      const txt = (lbl.textContent || '').trim().toLowerCase();
      if (!labelPatterns.some((re) => re.test(txt))) continue;

      const forId = lbl.getAttribute('for');
      if (forId) {
        const target = document.getElementById(forId);
        if (isCandidateInput(target)) return target;
      }

      const nextLabel = allLabels[li + 1] || null;
      const matchAfterLabel = allInputs.find((inp) => {
        const afterCurr = Boolean(lbl.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING);
        const beforeNext = !nextLabel || Boolean(inp.compareDocumentPosition(nextLabel) & Node.DOCUMENT_POSITION_FOLLOWING);
        return afterCurr && beforeNext;
      });
      if (matchAfterLabel) return matchAfterLabel;
    }

    return null;
  }

  // =========================================================================
  // NEXT-MONTH WEEKDAY APPOINTMENT SCANNER HELPERS (1st to 30th, Mon-Fri)
  // =========================================================================
  const SCAN_STATE_KEY = 'gvc_slot_scan_v8';

  function getNextMonthWeekdays(baseDate = new Date()) {
    const nextMonthIdx = (baseDate.getMonth() + 1) % 12;
    const nextYear = baseDate.getFullYear() + (baseDate.getMonth() === 11 ? 1 : 0);
    const daysInMonth = new Date(nextYear, nextMonthIdx + 1, 0).getDate();
    const maxDay = Math.min(30, daysInMonth);
    const dates = [];

    for (let day = 1; day <= maxDay; day++) {
      const d = new Date(nextYear, nextMonthIdx, day);
      const dow = d.getDay(); // 0 = Sun, 6 = Sat
      if (dow === 0 || dow === 6) continue;
      const dd = String(day).padStart(2, '0');
      const mm = String(nextMonthIdx + 1).padStart(2, '0');
      dates.push(`${dd}/${mm}/${nextYear}`);
    }
    return dates;
  }

  function loadScanState(clientKey) {
    try {
      const raw = sessionStorage.getItem(SCAN_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.clientKey === clientKey && Array.isArray(parsed.dates) && parsed.dates.length > 0) {
          return parsed;
        }
      }
    } catch (e) {}

    const fresh = {
      clientKey,
      dates: getNextMonthWeekdays(),
      idx: 0,
      paused: false,
      waitingResult: false,
      foundDate: null,
      foundSlot: null,
      completedAll: false
    };
    saveScanState(fresh);
    return fresh;
  }

  function saveScanState(state) {
    try {
      sessionStorage.setItem(SCAN_STATE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function findAppointmentDateInput(table) {
    const allLabels = Array.from(document.querySelectorAll('label'));
    const allInputs = Array.from(document.querySelectorAll('input')).filter(
      (i) => (!table || !table.contains(i)) && isVisible(i) && !i.classList.contains('select2-search__field')
    );

    for (let li = 0; li < allLabels.length; li++) {
      const lbl = allLabels[li];
      if (table && table.contains(lbl)) continue;
      const txt = (lbl.textContent || '').trim().toLowerCase();
      if (!/appointment\s*date/.test(txt)) continue;

      const forId = lbl.getAttribute('for');
      if (forId) {
        const byFor = document.getElementById(forId);
        if (byFor && (!table || !table.contains(byFor)) && isVisible(byFor)) return byFor;
      }

      const nextLabel = allLabels[li + 1] || null;
      const match = allInputs.find((inp) => {
        const afterCurr = Boolean(lbl.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING);
        const beforeNext = !nextLabel || Boolean(inp.compareDocumentPosition(nextLabel) & Node.DOCUMENT_POSITION_FOLLOWING);
        return afterCurr && beforeNext;
      });
      if (match) return match;
    }

    return allInputs.find((i) => {
      const meta = `${i.name || ''} ${i.id || ''}`.toLowerCase();
      return meta.includes('appt') || (meta.includes('appointment') && meta.includes('date')) || /^\d{2}\/\d{2}\/\d{4}$/.test((i.value || '').trim());
    }) || null;
  }

  function findSearchButton() {
    return Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], a')).find((b) => {
      if (!isVisible(b)) return false;
      const txt = (b.textContent || b.value || '').trim().toLowerCase();
      return txt === 'search' || (txt.includes('search') && txt.length < 16);
    }) || null;
  }

  function isSecurityBlockPage() {
    const bodyTxt = (document.body ? document.body.textContent : '').toLowerCase();
    const titleTxt = (document.title || '').toLowerCase();
    if (titleTxt.includes('attention required') && bodyTxt.includes('cloudflare')) return true;
    if (/sorry,\s*you\s+have\s+been\s+blocked/.test(bodyTxt)) return true;
    return /access\s*denied/.test(bodyTxt) && (/error\s*17/.test(bodyTxt) || /imperva|incapsula|blocked\s+by\s+our\s+security/.test(bodyTxt));
  }

  function detectOtpOrCaptcha(table, { ignoreInlineOtp = false } = {}) {
    if (isSecurityBlockPage()) {
      return 'Security Block (Error 17 / Imperva) detected! Automation stopped.';
    }

    const isActuallyOnScreen = (el) => {
      if (!el || !el.isConnected) return false;
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const st = window.getComputedStyle(cur);
        if (!st || st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
          return false;
        }
        cur = cur.parentElement;
      }
      const r = el.getBoundingClientRect();
      return (
        r.width > 150 &&
        r.height > 150 &&
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < window.innerHeight &&
        r.left < window.innerWidth
      );
    };

    const visibleCaptchaChallenge = Array.from(
      document.querySelectorAll('iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com"], iframe[src*="turnstile"]')
    ).find(isActuallyOnScreen);
    if (visibleCaptchaChallenge) {
      return 'CAPTCHA challenge active. Please complete verification.';
    }

    if (ignoreInlineOtp) {
      return null;
    }

    const otpInput = Array.from(
      document.querySelectorAll('input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i], input[placeholder*="otp" i]')
    ).find((el) => (!table || !table.contains(el)) && isVisible(el));
    if (otpInput) return 'OTP verification required! Enter OTP to complete booking.';

    const bodyTxt = (document.body ? document.body.textContent : '').toLowerCase();
    if (/enter\s+(the\s+)?otp|one[- ]time\s+password|verification\s+code\s+sent/.test(bodyTxt)) {
      return 'OTP step reached! Enter OTP in browser to confirm appointment.';
    }
    return null;
  }

  function extractRgbColors(cssVal) {
    const str = String(cssVal || '');
    const out = [];
    const rgbRe = /rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/gi;
    let m;
    while ((m = rgbRe.exec(str)) !== null) {
      const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
      if (!Number.isNaN(alpha) && alpha <= 0.05) continue;
      out.push({ r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) });
    }
    const srgbRe = /color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/gi;
    while ((m = srgbRe.exec(str)) !== null) {
      const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
      if (!Number.isNaN(alpha) && alpha <= 0.05) continue;
      out.push({
        r: Math.round(Number(m[1]) * 255),
        g: Math.round(Number(m[2]) * 255),
        b: Math.round(Number(m[3]) * 255)
      });
    }
    return out;
  }

  function isGreenRgb(c) {
    return c.g >= c.r + 10 && c.g > c.b + 4 && c.g >= 75;
  }

  function isRedBrownRgb(c) {
    return c.r >= c.g + 8 && c.r >= c.b && c.r >= 55;
  }

  function isGreyBgRgb(c) {
    const spread = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    return spread <= 18 && c.r >= 100 && c.r <= 238;
  }

  function inspectSlotNodeStyle(node) {
    const cls = `${node.className || ''} ${node.getAttribute?.('aria-label') || ''}`.toLowerCase();
    const bookedAttr = Boolean(
      node.disabled ||
      node.getAttribute?.('aria-disabled') === 'true' ||
      /\b(booked|reserved|unavailable|occupied|taken|disabled|danger|booked-slot|full)\b/.test(cls)
    );
    const availAttr = /\b(available|open|free|success|green)\b/.test(cls) && !bookedAttr;

    const st = window.getComputedStyle(node);
    const opacityVal = parseFloat(st.opacity);
    const bookedAttrFinal = Boolean(bookedAttr || (!Number.isNaN(opacityVal) && opacityVal < 0.85));
    const blockedCursor = st.pointerEvents === 'none' || st.cursor === 'not-allowed';

    const styleStrings = [
      st.borderColor,
      st.borderTopColor,
      st.borderRightColor,
      st.borderBottomColor,
      st.borderLeftColor,
      st.outlineColor,
      st.color,
      st.boxShadow,
      st.backgroundColor
    ];

    let hasGreen = false;
    let hasRedBrown = false;
    for (const val of styleStrings) {
      for (const c of extractRgbColors(val)) {
        if (isGreenRgb(c)) hasGreen = true;
        if (isRedBrownRgb(c)) hasRedBrown = true;
      }
    }

    let hasGreyBg = false;
    let hasSolidGreenBg = false;
    for (const c of extractRgbColors(st.backgroundColor)) {
      if (isGreyBgRgb(c)) hasGreyBg = true;
      if (isGreenRgb(c)) hasSolidGreenBg = true;
    }

    return {
      bookedAttr: bookedAttrFinal,
      availAttr,
      blockedCursor,
      hasGreen,
      hasSolidGreenBg,
      hasRedBrown,
      hasGreyBg
    };
  }

  function isSlotContainerBoundary(node, depth) {
    if (!node || node === document.body) return true;
    if (depth > 0 && /^(table|tbody|thead|tfoot|tr|ul|ol|form|section)$/i.test(node.tagName)) {
      return true;
    }
    const txt = (node.textContent || node.value || '').trim();
    if (depth > 0 && /available\s+appointments|booked\s+appointments/i.test(txt)) {
      return true;
    }
    const timeMatches = txt.match(/\b\d{1,2}:\d{2}\b/g) || [];
    return depth > 0 && (timeMatches.length > 2 || txt.length > 40);
  }

  function collectSlotSignals(el) {
    const agg = {
      hasBookedSignal: false,
      hasAvailSignal: false,
      hasGreen: false,
      hasSolidGreenBg: false,
      hasRedBrown: false,
      hasGreyBg: false
    };
    const absorb = (sig) => {
      if (sig.bookedAttr || sig.blockedCursor) agg.hasBookedSignal = true;
      if (sig.availAttr) agg.hasAvailSignal = true;
      if (sig.hasGreen) agg.hasGreen = true;
      if (sig.hasSolidGreenBg) agg.hasSolidGreenBg = true;
      if (sig.hasRedBrown) agg.hasRedBrown = true;
      if (sig.hasGreyBg) agg.hasGreyBg = true;
    };

    let cur = el;
    for (let depth = 0; depth < 4 && cur && cur !== document.body; depth++) {
      if (isSlotContainerBoundary(cur, depth)) break;
      absorb(inspectSlotNodeStyle(cur));
      cur = cur.parentElement;
    }

    if (el && typeof el.querySelectorAll === 'function') {
      const children = Array.from(el.querySelectorAll('*')).slice(0, 12);
      for (const ch of children) {
        const chSt = window.getComputedStyle(ch);
        if (chSt && (chSt.display === 'none' || chSt.visibility === 'hidden')) continue;
        absorb(inspectSlotNodeStyle(ch));
      }
    }

    return agg;
  }

  function classifySlotElement(el, strictGreenOnly = false, sigOverride = null) {
    const sig = sigOverride || collectSlotSignals(el);
    if (sig.hasBookedSignal && !sig.hasGreen) return 'booked';
    if (!sig.hasGreen && (sig.hasRedBrown || sig.hasGreyBg)) return 'booked';
    if (strictGreenOnly) return sig.hasGreen ? 'available' : 'neutral';
    if (sig.hasGreen || sig.hasAvailSignal) return 'available';
    return 'neutral';
  }

  function dedupeSlotCandidates(elements) {
    const scoreNode = (el) => {
      let score = 0;
      if (el.matches('button, a, label, input[type="button"], input[type="submit"]')) score += 4;
      const sig = collectSlotSignals(el);
      if (sig.hasGreen || sig.hasRedBrown || sig.hasGreyBg) score += 2;
      if (window.getComputedStyle(el).cursor === 'pointer') score += 1;
      return score;
    };

    const chosen = [];
    for (const el of elements) {
      const idx = chosen.findIndex((other) => other.contains(el) || el.contains(other));
      if (idx === -1) {
        chosen.push(el);
      } else if (scoreNode(el) > scoreNode(chosen[idx])) {
        chosen[idx] = el;
      }
    }
    return chosen;
  }

  function pickPreferredSlot(slots, preferredTime) {
    if (!slots || !slots.length) return null;
    const pref = String(preferredTime || '').trim().toLowerCase();
    if (!pref || pref === 'any') return slots[0];

    const exactMatch = pref.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (!pref.includes('-') && exactMatch) {
      const exactStr = `${exactMatch[1].padStart(2, '0')}:${exactMatch[2]}`;
      const match = slots.find((el) => (el.textContent || '').includes(exactStr));
      if (match) return match;
    }

    const rangeMatch = pref.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (rangeMatch) {
      const minMins = Number(rangeMatch[1]) * 60 + Number(rangeMatch[2]);
      const maxMins = Number(rangeMatch[3]) * 60 + Number(rangeMatch[4]);
      const inRange = slots.find((el) => {
        const m = (el.textContent || '').match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
        if (!m) return false;
        const mins = Number(m[1]) * 60 + Number(m[2]);
        return mins >= minMins && mins <= maxMins;
      });
      if (inRange) return inRange;
    }

    return slots[0];
  }

  function playSlotAlertSound() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [880, 1174, 1568].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const t = ctx.currentTime + i * 0.11;
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.18);
      });
    } catch (e) {}
  }

  function isTimeSlotPromptVisible() {
    if (!document.body) return false;
    const rawText = (document.body.innerText || '').toLowerCase();
    return /please\s+select\s+time\s+slot\s+to\s+proceed/i.test(rawText);
  }

  function acceptTermsCheckboxIfPresent(table) {
    const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]:not([disabled])'));
    for (const cb of checkboxes) {
      if (table && table.contains(cb)) continue;
      const ctx = (
        cb.closest('label, div, p, li, tr')?.textContent ||
        cb.name ||
        cb.id ||
        ''
      ).toLowerCase();
      if (/terms|privacy|accept|policy|agree|conditions/.test(ctx)) {
        const wasChecked = Boolean(cb.checked);
        if (!wasChecked) {
          cb.click();
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return { checked: true, checkboxEl: cb, newlyChecked: !wasChecked };
      }
    }
    return { checked: false, checkboxEl: null, newlyChecked: false };
  }

  function triggerInteractiveClick(el) {
    if (!el) return;
    const clickTarget = el.matches('button, a, label, input')
      ? el
      : (el.closest('button, a, label') || el);
    ['mousedown', 'mouseup'].forEach((evtName) => {
      try {
        clickTarget.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true }));
      } catch (e) {}
    });
    if (typeof clickTarget.click === 'function') {
      clickTarget.click();
    } else {
      clickTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    if (clickTarget.tagName === 'INPUT' && clickTarget.type === 'radio') {
      if (!clickTarget.checked) clickTarget.checked = true;
      clickTarget.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (clickTarget.tagName === 'LABEL') {
      const forId = clickTarget.getAttribute('for');
      const linked = forId
        ? document.getElementById(forId)
        : clickTarget.querySelector('input[type="radio"], input[type="checkbox"]');
      if (linked && !linked.disabled) {
        if (!linked.checked) linked.checked = true;
        linked.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }

  function findVisibleWeekDayTabs(table) {
    const banner = document.getElementById('gvc-ext-banner');
    const dayRegex = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i;
    const candidates = Array.from(
      document.querySelectorAll('td, th, button, a, li, div, span')
    ).filter((el) => {
      if (!el || (table && table.contains(el)) || (banner && banner.contains(el))) return false;
      if (el.closest('#ui-datepicker-div, .ui-datepicker')) return false;
      if (!isVisible(el)) return false;
      const txt = (el.textContent || '').trim();
      return dayRegex.test(txt);
    });

    const deduped = [];
    for (const el of candidates) {
      const idx = deduped.findIndex((other) => other.contains(el) || el.contains(other));
      if (idx === -1) {
        deduped.push(el);
      } else if (deduped[idx].contains(el)) {
        // Keep innermost/clickable cell unless outer is an explicit link/button
        if (!deduped[idx].matches('a, button')) deduped[idx] = el;
      }
    }

    const distinctNames = new Set(deduped.map((el) => (el.textContent || '').trim().toLowerCase()));
    if (distinctNames.size < 5) return [];

    return deduped.map((el) => {
      const st = window.getComputedStyle(el);
      const bgs = extractRgbColors(st.backgroundColor);
      const isDarkSelected = bgs.some((c) => c.r < 75 && c.g < 75 && c.b < 75) ||
        /\b(active|selected)\b/i.test(el.className || '');
      return {
        el,
        label: (el.textContent || '').trim(),
        key: (el.textContent || '').trim().toLowerCase(),
        isDarkSelected
      };
    });
  }

  function findAndPickAvailableSlot(table, preferredTime = 'ANY') {
    const isOutside = (el) => {
      const banner = document.getElementById('gvc-ext-banner');
      return el && (!table || !table.contains(el)) && (!banner || !banner.contains(el));
    };
    const pureTimeRegex = /^\d{1,2}:\d{2}(\s*(am|pm))?$/i;
    const pageTxtLow = (document.body ? document.body.textContent : '').toLowerCase();
    const hasSlotLegendOrPrompt =
      (pageTxtLow.includes('available appointments') && pageTxtLow.includes('booked appointments')) ||
      pageTxtLow.includes('please select time slot to proceed');
    const promptWasVisible = isTimeSlotPromptVisible();

    // 1. Classify enabled radio inputs representing time slots (respect booked brown/grey/opacity styles)
    const availRadios = [];
    const neutralRadios = [];
    let bookedRadioCount = 0;

    Array.from(document.querySelectorAll('input[type="radio"]:not([disabled])')).forEach((r) => {
      if (!isOutside(r) || !isVisible(r) || r.getAttribute('data-gvc-rejected') === '1') return;
      const lbl = r.closest('label') || (r.id ? document.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null);
      const labelTxt = (lbl ? lbl.textContent : r.value || '').trim();
      const meta = `${r.name || ''} ${r.id || ''} ${r.value || ''} ${r.closest('label, tr, div')?.textContent || ''}`.toLowerCase();
      if (meta.includes('booking as') || meta.includes('individual') || meta.includes('allocation')) return;
      if (hasSlotLegendOrPrompt && !pureTimeRegex.test(labelTxt)) return;
      if (!(/\d{1,2}:\d{2}|slot|time|am|pm/.test(meta) || meta.includes('book'))) return;

      const visualEl = lbl || r.parentElement || r;
      const rSig = collectSlotSignals(visualEl);
      const rCls = classifySlotElement(visualEl, hasSlotLegendOrPrompt, rSig);
      if (rCls === 'booked') {
        bookedRadioCount++;
        return;
      }
      if (rCls === 'available') {
        availRadios.push({ radio: r, labelText: labelTxt || 'Time Slot', visualEl, wasSolidGreenBg: rSig.hasSolidGreenBg });
      } else if (!hasSlotLegendOrPrompt) {
        neutralRadios.push({ radio: r, labelText: labelTxt || 'Time Slot', visualEl });
      }
    });

    if (availRadios.length > 0) {
      const unselectedFirst = availRadios.filter((item) => !item.wasSolidGreenBg);
      const radioPool = unselectedFirst.length > 0 ? unselectedFirst : availRadios;
      const pickedRadio = radioPool[0];
      triggerInteractiveClick(pickedRadio.radio);
      const termsRes = acceptTermsCheckboxIfPresent(table);
      return {
        found: true,
        label: pickedRadio.labelText,
        termsChecked: termsRes.checked,
        termsRes,
        targetEl: pickedRadio.radio,
        wasSolidGreenBg: pickedRadio.wasSolidGreenBg,
        promptWasVisible,
        debugSource: 'radio-green',
        bookedCount: bookedRadioCount,
        greenCount: availRadios.length
      };
    }

    // 2. GVC time-slot boxes (green outline/text/fill = available, brown/maroon/grey = booked)
    const slotTextRegex = /^\d{1,2}:\d{2}(\s*(am|pm))?(\s*[-–]\s*\d{1,2}:\d{2}(\s*(am|pm))?)?(\s*(\(\d+\)|slots?|avail(able)?|free|open))?$/i;
    const rawMatched = Array.from(
      document.querySelectorAll('button, input[type="button"], input[type="submit"], a, div, span, label, td, li, p, strong')
    ).filter((el) => {
      if (!isOutside(el) || !isVisible(el) || el.getAttribute('data-gvc-rejected') === '1') return false;
      if (el.closest('#ui-datepicker-div, .ui-datepicker')) return false;
      if (/^(table|tbody|thead|tfoot|tr|ul|ol|form|section)$/i.test(el.tagName)) return false;
      const txt = (el.tagName === 'INPUT' ? (el.value || '') : (el.textContent || el.value || '')).trim();
      if (!txt || txt.length > 28) return false;
      const low = txt.toLowerCase();
      if (low === 'search' || low.includes('book your appointment') || low.includes('birth') || low.includes('expir')) return false;
      const parentTxt = (el.parentElement ? el.parentElement.textContent : '').toLowerCase();
      if (parentTxt.includes('you have chosen') || parentTxt.includes('chosen to book')) return false;
      if (slotTextRegex.test(txt)) return true;
      return (!hasSlotLegendOrPrompt && el.matches('button, a, .slot, .time-slot, [data-slot]') && /book\s*now|select\s*slot/i.test(txt));
    });

    const rawCandidates = dedupeSlotCandidates(rawMatched);
    const outlineGreenSlots = [];
    const solidGreenSlots = [];
    const neutralSlots = [];
    let bookedCount = bookedRadioCount;

    for (const el of rawCandidates) {
      const sig = collectSlotSignals(el);
      const cls = classifySlotElement(el, hasSlotLegendOrPrompt, sig);
      if (cls === 'booked') {
        bookedCount++;
        continue;
      }
      if (cls === 'available') {
        if (sig.hasSolidGreenBg) {
          solidGreenSlots.push(el);
        } else {
          outlineGreenSlots.push(el);
        }
      } else {
        neutralSlots.push(el);
      }
    }

    const greenSlots = outlineGreenSlots.length > 0 ? outlineGreenSlots : solidGreenSlots;
    const totalGreenCount = outlineGreenSlots.length + solidGreenSlots.length;

    // Never fall back to neutralSlots/neutralRadios when GVC booked slots or legend UI are visible
    const hasBookedGridSignals = bookedCount > 0 || hasSlotLegendOrPrompt;
    if (totalGreenCount === 0 && !hasBookedGridSignals && neutralRadios.length > 0) {
      const pickedRadio = neutralRadios[0];
      triggerInteractiveClick(pickedRadio.radio);
      const termsRes = acceptTermsCheckboxIfPresent(table);
      return {
        found: true,
        label: pickedRadio.labelText,
        termsChecked: termsRes.checked,
        termsRes,
        targetEl: pickedRadio.radio,
        wasSolidGreenBg: false,
        promptWasVisible,
        debugSource: 'radio-neutral',
        bookedCount: 0,
        greenCount: neutralRadios.length
      };
    }

    const pickedPool = greenSlots.length > 0
      ? greenSlots
      : (hasBookedGridSignals ? [] : neutralSlots);

    if (pickedPool.length > 0) {
      const target = pickPreferredSlot(pickedPool, preferredTime) || pickedPool[0];
      const wasSolidGreenBg = collectSlotSignals(target).hasSolidGreenBg;
      triggerInteractiveClick(target);
      const termsRes = acceptTermsCheckboxIfPresent(table);
      const otpInput = document.querySelector('input[placeholder*="otp" i], input[name*="otp" i], input[id*="otp" i]');
      if (otpInput && isVisible(otpInput)) {
        try {
          otpInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
          otpInput.focus();
        } catch (e) {}
      }
      return {
        found: true,
        label: (target.tagName === 'INPUT' ? (target.value || 'Slot') : (target.textContent || 'Slot')).trim(),
        termsChecked: termsRes.checked,
        termsRes,
        targetEl: target,
        wasSolidGreenBg,
        promptWasVisible,
        debugSource: totalGreenCount > 0 ? (outlineGreenSlots.length > 0 ? 'green-outline' : 'green-solid') : 'neutral',
        bookedCount,
        greenCount: totalGreenCount
      };
    }

    // 3. Time-slot <select> dropdown outside client table (only when NOT on GVC's visual slot-grid page)
    if (!hasSlotLegendOrPrompt) {
      const timeRegex = /\b([01]?\d|2[0-3]):[0-5]\d\b/;
      const slotSelect = Array.from(document.querySelectorAll('select')).find((sel) => {
        if (!isOutside(sel) || !isVisible(sel) || sel.getAttribute('data-gvc-rejected') === '1') return false;
        return Array.from(sel.options).some((o) => !o.disabled && o.value && timeRegex.test(o.textContent || ''));
      });
      if (slotSelect) {
        const matchOpt = Array.from(slotSelect.options).find((o) => !o.disabled && o.value && timeRegex.test(o.textContent || ''));
        if (matchOpt) {
          slotSelect.value = matchOpt.value;
          slotSelect.dispatchEvent(new Event('change', { bubbles: true }));
          const termsRes = acceptTermsCheckboxIfPresent(table);
          return {
            found: true,
            label: matchOpt.textContent.trim(),
            termsChecked: termsRes.checked,
            termsRes,
            targetEl: slotSelect,
            promptWasVisible,
            debugSource: 'select',
            bookedCount,
            greenCount: 1
          };
        }
      }
    }

    return { found: false, bookedCount, greenCount: greenSlots.length };
  }

  function hasNoSlotsMessage() {
    const banner = document.getElementById('gvc-ext-banner');
    const containers = Array.from(document.querySelectorAll('.alert, .error, .no-slots, .toast, .message, .swal2-html-container, .modal-body, p, div, span')).filter((el) => {
      if (banner && banner.contains(el)) return false;
      if (el.children.length > 4) return false;
      return isVisible(el);
    });
    return containers.some((el) => {
      const txt = (el.textContent || '').toLowerCase();
      return /no\s+(appointment|available|slot|slots|timeslot|dates?|openings?)|not\s+available|fully\s+booked|no\s+results|none\s+available|no\s+open\s+slots|select\s+another\s+date/.test(txt);
    });
  }

  function dismissNoSlotsModalIfPresent() {
    const modal = Array.from(document.querySelectorAll('.swal2-popup, .modal.show, .modal.in, [role="dialog"]')).find((m) => {
      if (!isVisible(m)) return false;
      const txt = (m.textContent || '').toLowerCase();
      return /no\s+(appointment|available|slot|slots|dates?)|not\s+available|fully\s+booked|no\s+results/.test(txt);
    });
    if (!modal) return false;
    const okBtn = Array.from(modal.querySelectorAll('button, a')).find((b) => {
      if (!isVisible(b)) return false;
      const t = (b.textContent || '').trim().toLowerCase();
      return ['ok', 'close', 'cancel', 'dismiss'].includes(t);
    });
    if (okBtn) {
      okBtn.click();
      return true;
    }
    return false;
  }

  let scanPollTimer = null;

  function startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime = 'ANY') {
    clearTimeout(scanPollTimer);
    const state = loadScanState(clientKey);
    if (state.paused) {
      showBanner(`Auto-Search Paused (${state.dates[state.idx] || ''})`, '#d97706', {
        label: '▶ Resume',
        sticky: true,
        onClick: () => {
          state.paused = false;
          state.waitingResult = false;
          saveScanState(state);
          startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime);
        }
      });
      return;
    }

    if (state.foundDate) {
      showBanner(`✔ SLOT FOUND on ${state.foundDate} (${state.foundSlot})! Complete OTP to confirm.`, '#059669', {
        label: '↻ Scan Again',
        sticky: true,
        onClick: () => {
          sessionStorage.removeItem(SCAN_STATE_KEY);
          startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime);
        }
      });
      return;
    }

    if (state.completedAll || state.idx >= state.dates.length) {
      showBanner(`Checked all ${state.dates.length} weekdays (1–30 Next Month) — no slots found.`, '#b45309', {
        label: '↻ Scan Again',
        sticky: true,
        onClick: () => {
          sessionStorage.removeItem(SCAN_STATE_KEY);
          startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime);
        }
      });
      return;
    }

    const finalizeSlotPicked = (dateStr, picked) => {
      const st = loadScanState(clientKey);
      st.foundDate = dateStr || '';
      st.foundSlot = picked.label;
      st.waitingResult = false;
      saveScanState(st);
      playSlotAlertSound();
      try {
        if (!document.title.startsWith('🔔')) {
          document.title = `🔔 SLOT ${picked.label}! ${document.title}`;
        }
      } catch (e) {}
      const termsTxt = picked.termsChecked ? ' + Terms ticked' : '';
      const srcTag = picked.debugSource ? ` [${picked.debugSource}]` : '';
      showBanner(
        `✔ SLOT SELECTED (${picked.label}${dateStr ? ` on ${dateStr}` : ''})${termsTxt}! Enter GERRYS OTP, tick 'I am not a robot', then click 'Book your appointment'.${srcTag}`,
        '#059669',
        {
          label: '↻ Scan Again',
          sticky: true,
          onClick: () => {
            sessionStorage.removeItem(SCAN_STATE_KEY);
            startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime);
          }
        }
      );
    };

    const hasChosenTimeOnPage = () => {
      const txt = (document.body ? document.body.innerText : '').toLowerCase();
      return /chosen\s+to\s+book\s+appointment.*?\bat\s+\d{1,2}:\d{2}/i.test(txt.replace(/\s+/g, ' '));
    };

    const isSlotConfirmedSelected = (picked) => {
      if (!picked.promptWasVisible || !isTimeSlotPromptVisible() || hasChosenTimeOnPage()) {
        return true;
      }
      const el = picked.targetEl;
      if (!el || !el.isConnected) return false;
      const cls = `${el.className || ''}`.toLowerCase();
      if (/\b(active|selected|chosen|checked)\b/.test(cls) ||
          el.getAttribute?.('aria-selected') === 'true' ||
          el.getAttribute?.('aria-pressed') === 'true') {
        return true;
      }
      if (el.tagName === 'INPUT' && el.checked) return true;
      const radio = el.querySelector?.('input[type="radio"]');
      if (radio && radio.checked) return true;
      if (!picked.wasSolidGreenBg && collectSlotSignals(el).hasSolidGreenBg) {
        return true;
      }
      return false;
    };

    const handleSlotPicked = (dateStr, picked, onRejectedResume) => {
      if (isSlotConfirmedSelected(picked)) {
        finalizeSlotPicked(dateStr, picked);
        return;
      }
      // Poll up to 2600ms for GVC AJAX click response before treating as unselectable
      const confirmStart = Date.now();
      const pollConfirm = () => {
        const stNow = loadScanState(clientKey);
        if (stNow.paused || stNow.foundDate || stNow.completedAll) return;
        if (isSlotConfirmedSelected(picked)) {
          finalizeSlotPicked(dateStr, picked);
          return;
        }
        if (Date.now() - confirmStart < 2600) {
          scanPollTimer = setTimeout(pollConfirm, 250);
          return;
        }
        try {
          console.warn('[GVC Ext] Click rejected by portal (prompt still visible):', picked.label, picked.debugSource);
          if (picked.targetEl && picked.targetEl.isConnected) {
            picked.targetEl.setAttribute('data-gvc-rejected', '1');
          }
          if (picked.termsRes && picked.termsRes.newlyChecked && picked.termsRes.checkboxEl && picked.termsRes.checkboxEl.checked) {
            picked.termsRes.checkboxEl.click();
            picked.termsRes.checkboxEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } catch (e) {}
        if (typeof onRejectedResume === 'function') onRejectedResume();
      };
      scanPollTimer = setTimeout(pollConfirm, 250);
    };

    const visitedPreSearchDays = new Set();

    const waitUntilReadyAndSearch = (retriesLeft, forceStart = false) => {
      const liveState = loadScanState(clientKey);
      if (liveState.paused || liveState.foundDate || liveState.completedAll) return;

      // Check slots FIRST (GVC slot page also renders OTP box below slots)
      const immediateSlot = findAndPickAvailableSlot(table, preferredTime);
      if (immediateSlot.found) {
        handleSlotPicked(liveState.dates[liveState.idx], immediateSlot, () => waitUntilReadyAndSearch(retriesLeft, forceStart));
        return;
      }

      // If a GVC week table (Monday..Sunday) is already visible before search advances, check its other day tabs once
      if (!liveState.waitingResult) {
        const preTabs = findVisibleWeekDayTabs(table);
        if (preTabs.length >= 5) {
          preTabs.filter((t) => t.isDarkSelected).forEach((t) => visitedPreSearchDays.add(t.key));
          const nextPreTab = preTabs.find((t) => !visitedPreSearchDays.has(t.key));
          if (nextPreTab) {
            visitedPreSearchDays.add(nextPreTab.key);
            triggerInteractiveClick(nextPreTab.el);
            scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(retriesLeft, forceStart), 550);
            return;
          }
        }
      }

      const stillOnSearchForm = Boolean(findAppointmentDateInput(table) && findSearchButton());
      const interrupt = detectOtpOrCaptcha(table, { ignoreInlineOtp: stillOnSearchForm });
      if (interrupt) {
        liveState.paused = true;
        saveScanState(liveState);
        showBanner(interrupt, '#059669', { label: '▶ Resume', sticky: true, onClick: () => { liveState.paused = false; saveScanState(liveState); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
        return;
      }

      dismissNoSlotsModalIfPresent();

      // If previous Search just finished with no slots (post-reload or AJAX), advance date index first
      if (liveState.waitingResult) {
        liveState.waitingResult = false;
        liveState.idx += 1;
        if (liveState.idx >= liveState.dates.length) {
          liveState.idx = 0; // loop gently after full month cycle
          saveScanState(liveState);
          showBanner(`All ${liveState.dates.length} weekdays checked — retrying from ${liveState.dates[0]} in 10s...`, '#b45309', {
            label: '⏸ Pause',
            sticky: true,
            onClick: () => {
              liveState.paused = true;
              saveScanState(liveState);
              clearTimeout(scanPollTimer);
              showBanner('Auto-Search Paused', '#d97706', { label: '▶ Resume', sticky: true, onClick: () => { liveState.paused = false; saveScanState(liveState); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
            }
          });
          scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(4), 10000);
          return;
        }
        saveScanState(liveState);
      }

      const allRequiredFilled =
        (!emailEl || (emailEl.value || '').includes('@')) &&
        (!phoneEl || (phoneEl.value || '').replace(/\D/g, '').length >= 7);

      const genderCell = tds[headerTexts.findIndex((h) => h.includes('gender') || h.includes('sex'))];
      const genderSelect2 = genderCell && genderCell.querySelector('.select2-selection');
      const genderNative = genderCell && genderCell.querySelector('select');
      const genderPending = genderSelect2
        ? (genderSelect2.textContent || '').toLowerCase().includes('select an option')
        : (genderNative ? !genderNative.value : false);

      if (!forceStart && (!allRequiredFilled || genderPending)) {
        if (retriesLeft > 0) {
          scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(retriesLeft - 1, false), 350);
          return;
        }
        const missingParts = [];
        if (emailEl && !(emailEl.value || '').includes('@')) missingParts.push('Email');
        if (phoneEl && (phoneEl.value || '').replace(/\D/g, '').length < 7) missingParts.push('Phone');
        if (genderPending) missingParts.push('Gender');
        showBanner(
          `Waiting for: ${missingParts.join(', ')}`,
          '#d97706',
          {
            label: '▶ Start Scan',
            sticky: true,
            onClick: () => waitUntilReadyAndSearch(0, true)
          }
        );
        return;
      }

      const apptInput = findAppointmentDateInput(table);
      const searchBtn = findSearchButton();
      const targetDate = liveState.dates[liveState.idx];
      if (!apptInput || !searchBtn || !targetDate) {
        showBanner(
          `Scanner waiting: ${!apptInput ? 'Appointment Date box not found ' : ''}${!searchBtn ? 'Search button not found' : ''}`,
          '#dc2626',
          { sticky: true }
        );
        return;
      }

      if (apptInput.hasAttribute('readonly')) {
        apptInput.removeAttribute('readonly');
      }
      setVal(apptInput, targetDate);
      try {
        apptInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        apptInput.blur();
      } catch (e) {}
      liveState.waitingResult = true;
      saveScanState(liveState);

      showBanner(`🔍 Searching ${targetDate} (${liveState.idx + 1}/${liveState.dates.length})...`, '#0284c7', {
        label: '⏸ Pause',
        sticky: true,
        onClick: () => {
          const st = loadScanState(clientKey);
          st.paused = true;
          saveScanState(st);
          clearTimeout(scanPollTimer);
          showBanner(`Auto-Search Paused at ${targetDate}`, '#d97706', {
            label: '▶ Resume',
            sticky: true,
            onClick: () => {
              st.paused = false;
              st.waitingResult = false;
              saveScanState(st);
              startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime);
            }
          });
        }
      });

      let hadNoSlotsBefore = hasNoSlotsMessage();
      searchBtn.click();

      // Poll AJAX response and check week-table day tabs before advancing to next date
      const pollStart = Date.now();
      const visitedDayTabs = new Set();
      let lastTabClickAt = 0;

      const checkOutcome = () => {
        const st = loadScanState(clientKey);
        if (st.paused || st.foundDate || st.completedAll) return;

        // Always try picking available green slot BEFORE pausing on inline OTP/reCAPTCHA widgets
        const picked = findAndPickAvailableSlot(table, preferredTime);
        if (picked.found) {
          handleSlotPicked(targetDate, picked, checkOutcome);
          return;
        }

        const errMsg = detectOtpOrCaptcha(table, { ignoreInlineOtp: Boolean(findAppointmentDateInput(table) && findSearchButton()) });
        if (errMsg) {
          st.paused = true;
          saveScanState(st);
          showBanner(errMsg, '#059669', { label: '▶ Resume', sticky: true, onClick: () => { st.paused = false; saveScanState(st); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
          return;
        }

        const dismissed = dismissNoSlotsModalIfPresent();
        const elapsed = Date.now() - pollStart;
        const noSlotsNow = hasNoSlotsMessage();
        if (!noSlotsNow) hadNoSlotsBefore = false;
        const freshNoSlotsMsg = noSlotsNow && (!hadNoSlotsBefore || elapsed >= 1600);
        const pageLow = (document.body ? document.body.textContent : '').toLowerCase();
        const chosenMatch = pageLow.match(/chosen\s+to\s+book\s+appointment(?:\(s\))?\s+on\s+(\d{2}\/\d{2}\/\d{4})/i);
        const shownGridDate = chosenMatch ? chosenMatch[1] : '';
        const isStaleOtherDateGrid = Boolean(shownGridDate && shownGridDate !== targetDate.toLowerCase());
        const dateGridReady =
          !isStaleOtherDateGrid &&
          (picked.bookedCount > 0 || pageLow.includes('available appointments')) &&
          picked.greenCount === 0 &&
          elapsed >= 1100;

        // If GVC loaded a Monday..Sunday week grid for the active search date and current day has 0 green slots, check remaining weekday tabs first
        if (!dismissed && !freshNoSlotsMsg && !isStaleOtherDateGrid && (dateGridReady || elapsed >= 1500) && (!lastTabClickAt || Date.now() - lastTabClickAt >= 420)) {
          const weekTabs = findVisibleWeekDayTabs(table);
          if (weekTabs.length >= 5) {
            if (visitedDayTabs.size === 0) {
              weekTabs.filter((t) => t.isDarkSelected).forEach((t) => visitedDayTabs.add(t.key));
            }
            const nextDay = weekTabs.find((t) => !visitedDayTabs.has(t.key));
            if (nextDay) {
              visitedDayTabs.add(nextDay.key);
              lastTabClickAt = Date.now();
              triggerInteractiveClick(nextDay.el);
              showBanner(`🔍 Checking ${nextDay.label} (${targetDate})...`, '#0284c7', {
                label: '⏸ Pause',
                sticky: true,
                onClick: () => {
                  const pst = loadScanState(clientKey);
                  pst.paused = true;
                  saveScanState(pst);
                  clearTimeout(scanPollTimer);
                  showBanner('Auto-Search Paused', '#d97706', { label: '▶ Resume', sticky: true, onClick: () => { pst.paused = false; saveScanState(pst); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
                }
              });
              scanPollTimer = setTimeout(checkOutcome, 450);
              return;
            }
          }
        }

        const weekTabsAfter = findVisibleWeekDayTabs(table);
        const allWeekTabsDone = isStaleOtherDateGrid || weekTabsAfter.length < 5 || weekTabsAfter.every((t) => visitedDayTabs.has(t.key));
        const dateGridOnlyBooked = dateGridReady && elapsed >= 1400 && allWeekTabsDone;
        const staleDateTimedOut = isStaleOtherDateGrid && elapsed >= 2200;

        if (dismissed || freshNoSlotsMsg || dateGridOnlyBooked || staleDateTimedOut || (elapsed >= 3500 && allWeekTabsDone)) {
          st.waitingResult = false;
          st.idx += 1;
          if (st.idx >= st.dates.length) {
            st.idx = 0;
            saveScanState(st);
            showBanner(`All ${st.dates.length} weekdays checked — retrying from ${st.dates[0]} in 10s...`, '#b45309', {
              label: '⏸ Pause',
              sticky: true,
              onClick: () => {
                st.paused = true;
                saveScanState(st);
                clearTimeout(scanPollTimer);
                showBanner('Auto-Search Paused', '#d97706', { label: '▶ Resume', sticky: true, onClick: () => { st.paused = false; saveScanState(st); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
              }
            });
            scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(4), 10000);
            return;
          }
          saveScanState(st);
          const statusPrefix = (!isStaleOtherDateGrid && picked.bookedCount > 0) ? `All ${picked.bookedCount} slots booked` : 'No slots';
          showBanner(`${statusPrefix} on ${targetDate} — next: ${st.dates[st.idx]}...`, '#0284c7', {
            label: '⏸ Pause',
            sticky: true,
            onClick: () => {
              st.paused = true;
              saveScanState(st);
              clearTimeout(scanPollTimer);
              showBanner('Auto-Search Paused', '#d97706', { label: '▶ Resume', sticky: true, onClick: () => { st.paused = false; saveScanState(st); startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, preferredTime); } });
            }
          });
          scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(4), 1200);
          return;
        }

        scanPollTimer = setTimeout(checkOutcome, 450);
      };

      scanPollTimer = setTimeout(checkOutcome, 700);
    };

    scanPollTimer = setTimeout(() => waitUntilReadyAndSearch(5), 550);
  }

  async function fillBookingForm(forceRefill = false) {
    const table = findClientTable();
    if (!table) return;

    const client = await getClientData();
    if (!client.extensionActive) return;
    if (!client.surname && !client.name && !client.passport) return;

    const clientKey = `${client.id}|${client.passport}|${client.surname}|${client.name}`;
    if (!forceRefill && bookingFilledForClientKey === clientKey) return;

    let filledCount = 0;

    // 1. Table fields matched strictly by header text -> same column td index
    const headerRow = table.querySelector('thead tr') || table.querySelector('tr');
    const ths = headerRow ? Array.from(headerRow.querySelectorAll('th, td')) : Array.from(table.querySelectorAll('th'));
    const headerTexts = ths.map((th) => (th.textContent || '').trim().toLowerCase());

    const dataRows = Array.from(table.querySelectorAll('tbody tr')).filter((r) => r.querySelectorAll('input, select').length > 0);
    const firstRow = dataRows[0] || Array.from(table.querySelectorAll('tr')).find((r) => r !== headerRow && r.querySelectorAll('input, select').length > 0);
    if (!firstRow) return;

    const tds = Array.from(firstRow.querySelectorAll('td'));

    headerTexts.forEach((header, idx) => {
      const td = tds[idx];
      if (!td) return;

      const input = td.querySelector(
        'input[type="text"], input[type="date"], input:not([type]):not([type="hidden"]), input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"])'
      );

      if (header.includes('surname')) {
        if (input && client.surname && setVal(input, client.surname)) filledCount++;
      } else if (header.includes('name') && !header.includes('surname')) {
        if (input && client.name && setVal(input, client.name)) filledCount++;
      } else if (header.includes('date of birth') || header.includes('birth') || header.includes('dob')) {
        const dobVal = toFormDate(client.dob, input);
        if (input && dobVal && setVal(input, dobVal)) filledCount++;
      } else if (header.includes('passport') && !header.includes('expir')) {
        const cleanPassport = (client.passport || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 9);
        if (input && cleanPassport && setVal(input, cleanPassport)) filledCount++;
      } else if (header.includes('expir') || header.includes('expiration')) {
        const expVal = toFormDate(client.expiry, input);
        if (input && expVal && setVal(input, expVal)) filledCount++;
      } else if (header.includes('gender') || header.includes('sex')) {
        const genderVal = (client.gender || 'Male').trim();
        const select = td.querySelector('select');
        if (select) {
          const opt = Array.from(select.options).find((o) => o.text.trim().toLowerCase() === genderVal.toLowerCase());
          if (opt && select.value !== opt.value) {
            select.value = opt.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            filledCount++;
          }
        }

        const select2Container = td.querySelector('.select2-container');
        if (
          select2Container &&
          (select2Container.textContent || '').toLowerCase().includes('select an option') &&
          genderAttemptedForKey !== clientKey
        ) {
          genderAttemptedForKey = clientKey;
          const selection = select2Container.querySelector('.select2-selection');
          if (selection) {
            setTimeout(() => {
              selection.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
              setTimeout(() => {
                const options = Array.from(document.querySelectorAll('.select2-results__option'));
                const match = options.find((o) => (o.textContent || '').trim().toLowerCase() === genderVal.toLowerCase());
                if (match) {
                  match.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                  match.click();
                }
              }, 160);
            }, 150);
          }
        }
      } else if (header.includes('national')) {
        const select = td.querySelector('select');
        if (select && client.nationality) {
          const natTarget = client.nationality.trim().toLowerCase();
          const opt = Array.from(select.options).find((o) => o.text.trim().toLowerCase().includes(natTarget));
          if (opt && select.value !== opt.value) {
            select.value = opt.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            filledCount++;
          }
        }
      }
    });

    // 2. Email outside the table
    let emailEl = null;
    if (client.email) {
      emailEl = findInputOutsideTableByLabel(
        table,
        [/e-?mail/],
        ['input[type="email"]', 'input[name*="email" i]', 'input[id*="email" i]', 'input[placeholder*="email" i]']
      );
      if (emailEl && setVal(emailEl, client.email)) filledCount++;
    }

    // 3. Phone outside the table
    let phoneEl = null;
    if (client.phone) {
      phoneEl = findInputOutsideTableByLabel(
        table,
        [/phone/],
        ['input[name*="phone" i]', 'input[id*="phone" i]', 'input[name*="mobile" i]', 'input[type="tel"]']
      );
      if (phoneEl) {
        let phoneNum = String(client.phone).replace(/[^0-9]/g, '');
        if (phoneNum.startsWith('92') && phoneNum.length > 10) phoneNum = phoneNum.slice(2);
        if (phoneNum.startsWith('0') && phoneNum.length > 9) phoneNum = phoneNum.slice(1);
        if (phoneNum && setVal(phoneEl, phoneNum)) filledCount++;
      }
    }

    bookingFilledForClientKey = clientKey;
    const label = `${client.name} ${client.surname}`.trim() || client.passport;
    if (filledCount > 0) {
      showBanner(`Auto-filled ${filledCount} fields for ${label}`, '#0284c7');
    }

    // 4. Start next-month weekday (1–30, skipping Sat/Sun) slot scanner
    if (searchClickedForKey !== clientKey) {
      searchClickedForKey = clientKey;
      startDateSlotScanner(table, clientKey, emailEl, phoneEl, tds, headerTexts, client.preferred_appointment_time || 'ANY');
    }
  }

  // =========================================================================
  // VFS GLOBAL JAPAN (visa.vfsglobal.com) HELPERS & AUTO-FILL
  // =========================================================================

  function getVfsFieldText(el) {
    if (!el) return '';
    const formField = el.closest('mat-form-field, .form-group, .mat-form-field');
    const labelEl = formField ? formField.querySelector('mat-label, label, .mat-form-field-label') : null;
    const parts = [
      labelEl ? labelEl.textContent : '',
      el.getAttribute('formcontrolname') || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('name') || '',
      el.id || ''
    ];
    return parts.join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function findVfsInput(patterns) {
    const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="password"])')).filter(isVisible);
    for (const pat of patterns) {
      const match = inputs.find((el) => pat.test(getVfsFieldText(el)));
      if (match) return match;
    }
    return null;
  }

  function findVfsMatSelect(patterns) {
    const selects = Array.from(document.querySelectorAll('mat-select, select')).filter(isVisible);
    for (const pat of patterns) {
      const match = selects.find((el) => pat.test(getVfsFieldText(el)));
      if (match) return match;
    }
    return null;
  }

  async function selectVfsDropdown(el, optionPatterns) {
    if (!el) return false;
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options || []);
      for (const pat of optionPatterns) {
        const hit = opts.find((o) => pat.test((o.textContent || '').trim().toLowerCase()));
        if (hit && el.value !== hit.value) {
          el.value = hit.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
      return false;
    }

    const currentText = (el.textContent || '').trim().toLowerCase();
    if (optionPatterns.some((pat) => pat.test(currentText))) return false;

    el.click();
    await new Promise((r) => setTimeout(r, 220));
    const options = Array.from(document.querySelectorAll('.cdk-overlay-pane mat-option, mat-option'));
    for (const pat of optionPatterns) {
      const hit = options.find((o) => pat.test((o.textContent || '').trim().toLowerCase()));
      if (hit) {
        hit.click();
        await new Promise((r) => setTimeout(r, 120));
        return true;
      }
    }
    // Close overlay if no option matched
    document.body.click();
    return false;
  }

  function formatVfsDate(dateStr, inputEl) {
    if (!dateStr) return '';
    const ph = ((inputEl && inputEl.getAttribute('placeholder')) || '').toLowerCase();
    if (ph.includes('mm/dd/yyyy')) {
      const dmy = String(dateStr).trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (dmy) return `${dmy[2]}/${dmy[1]}/${dmy[3]}`;
      const ymd = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (ymd) return `${ymd[2]}/${ymd[3]}/${ymd[1]}`;
    }
    return toFormDate(dateStr, inputEl);
  }

  function splitPhoneForVfs(rawPhone) {
    const digits = String(rawPhone || '').replace(/\D+/g, '');
    if (!digits) return { code: '92', number: '' };
    if (digits.startsWith('92') && digits.length >= 11) {
      return { code: '92', number: digits.slice(2) };
    }
    if (digits.startsWith('0') && digits.length >= 10) {
      return { code: '92', number: digits.slice(1) };
    }
    return { code: '92', number: digits };
  }

  function isVfsApplicationDetailPage() {
    if (window.location.pathname.includes('/application-detail')) return true;
    const bodyTxt = (document.body ? document.body.textContent : '').toLowerCase();
    return bodyTxt.includes('application details') && bodyTxt.includes('application centre') && bodyTxt.includes('appointment category');
  }

  function getJapanCategoryPatterns(visaCategory) {
    const raw = String(visaCategory || '').toLowerCase();
    if (!raw) return [];
    if (raw.includes('premium lounge')) return [/premium\s*lounge/];
    if (raw.includes('prime time')) return [/prime\s*time/];
    if (raw.includes('tourism') || raw.includes('sightseeing')) return [/touris|sightseeing/, /temporary\s*visitor/];
    if (raw.includes('relative') || raw.includes('friend')) return [/relative|friend|acquaintance/, /temporary\s*visitor/];
    if (raw.includes('business')) return [/business/, /temporary\s*visitor/];
    if (raw.includes('student')) return [/student/, /certificate\s*of\s*eligibility|\bcoe\b|long[\s-]*term/];
    if (raw.includes('work') || raw.includes('employment')) return [/work|employ/, /certificate\s*of\s*eligibility|\bcoe\b|long[\s-]*term/];
    if (raw.includes('dependent') || raw.includes('spouse') || raw.includes('family')) return [/dependent|spouse|family/, /certificate\s*of\s*eligibility|\bcoe\b|long[\s-]*term/];
    if (raw.includes('coe') || raw.includes('long-term')) return [/certificate\s*of\s*eligibility|\bcoe\b|long[\s-]*term/];
    if (raw.includes('transit')) return [/transit/];
    if (raw.includes('official') || raw.includes('diplomatic')) return [/official|diplomatic/];
    if (raw.includes('medical')) return [/medical/];
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [new RegExp(escaped)];
  }

  let appDetailAttemptedForKey = '';

  async function fillVfsApplicationDetails(forceRefill = false) {
    const client = await getClientData();
    if (!client.extensionActive) return;

    const key = `${client.id || ''}|${client.location || ''}|${client.visa_category || ''}|${window.location.pathname}`;
    if (!forceRefill && appDetailAttemptedForKey === key) return;

    const centerSel = findVfsMatSelect([/application\s*cent(re|er)|visa\s*application\s*cent(re|er)/]);
    const catSel = findVfsMatSelect([/appointment\s*category|visa\s*category|\bcategory\b/]);
    const subCatSel = findVfsMatSelect([/sub[\s-]*category|visa\s*type|purpose\s*of\s*travel/]);
    if (!centerSel && !catSel && !subCatSel) return;

    let selected = 0;
    if (centerSel && client.location) {
      const loc = client.location.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (await selectVfsDropdown(centerSel, [new RegExp(loc)])) selected++;
    }

    const catPatterns = getJapanCategoryPatterns(client.visa_category);
    if (catPatterns.length > 0) {
      if (catSel && await selectVfsDropdown(catSel, catPatterns)) selected++;
      if (subCatSel && await selectVfsDropdown(subCatSel, catPatterns)) selected++;
    }

    appDetailAttemptedForKey = key;
    if (selected > 0) {
      showBanner(`✔ VFS Japan: Selected ${selected} application detail(s) (${client.visa_category || 'Category'})`, '#0284c7');
    }
  }

  function isVfsYourDetailsPage() {
    if (window.location.pathname.includes('/your-details')) return true;
    const bodyTxt = (document.body ? document.body.textContent : '').toLowerCase();
    return bodyTxt.includes('applicant details') && (bodyTxt.includes('passport number') || bodyTxt.includes('first name'));
  }

  function isVfsBookAppointmentPage() {
    return window.location.pathname.includes('/book-appointment');
  }

  let vfsAlertedForUrl = '';

  async function fillVfsYourDetails(forceRefill = false) {
    const client = await getClientData();
    if (!client.extensionActive) return;

    const clientKey = `${client.id || ''}|${client.passport || ''}|${client.name || ''}|${client.surname || ''}|${window.location.pathname}`;
    if (!forceRefill && bookingFilledForClientKey === clientKey) return;

    const firstNameEl = findVfsInput([/first\s*name|given\s*name|firstname/]);
    const lastNameEl = findVfsInput([/last\s*name|surname|family\s*name|lastname/]);
    const passportEl = findVfsInput([/passport\s*(no|number)|passportnumber/]);
    if (!firstNameEl && !lastNameEl && !passportEl) return;

    let filled = 0;
    if (setVal(firstNameEl, client.name)) filled++;
    if (setVal(lastNameEl, client.surname)) filled++;
    if (setVal(passportEl, client.passport)) filled++;

    const dobEl = findVfsInput([/date\s*of\s*birth|birth\s*date|\bdob\b/]);
    if (dobEl && setVal(dobEl, formatVfsDate(client.dob, dobEl))) filled++;

    const expEl = findVfsInput([/passport\s*expir|expiry\s*date|date\s*of\s*expir/]);
    if (expEl && setVal(expEl, formatVfsDate(client.expiry, expEl))) filled++;

    const emailEl = findVfsInput([/e-?mail/]);
    if (emailEl && setVal(emailEl, client.email)) filled++;

    const phoneParts = splitPhoneForVfs(client.phone);
    const dialEl = findVfsInput([/dial\s*code|country\s*code|isd/]);
    if (dialEl && setVal(dialEl, phoneParts.code)) filled++;

    const phoneEl = findVfsInput([/contact\s*number|mobile|phone/]);
    if (phoneEl && setVal(phoneEl, phoneParts.number || client.phone)) filled++;

    if (genderAttemptedForKey !== clientKey) {
      genderAttemptedForKey = clientKey;
      const genderSel = findVfsMatSelect([/\bgender\b|\bsex\b/]);
      if (genderSel) {
        const gLow = (client.gender || 'Male').toLowerCase();
        const gPats = gLow.startsWith('f') ? [/^female$/] : [/^male$/];
        if (await selectVfsDropdown(genderSel, gPats)) filled++;
      }

      const natSel = findVfsMatSelect([/nationality|citizenship/]);
      if (natSel) {
        const nat = (client.nationality || 'Pakistan').trim().toLowerCase();
        if (await selectVfsDropdown(natSel, [new RegExp(`^${nat}$`), new RegExp(nat)])) filled++;
      }
    }

    bookingFilledForClientKey = clientKey;
    const label = `${client.name} ${client.surname}`.trim() || client.passport || 'Client';
    if (filled > 0) {
      showBanner(`✔ VFS Japan: Auto-filled ${filled} fields for ${label}`, '#0284c7');
    } else if (forceRefill) {
      showBanner(`VFS Japan: Fields already up to date for ${label}`, '#059669');
    }
  }

  function checkVfsBookAppointmentPage() {
    const urlKey = window.location.href;
    if (vfsAlertedForUrl === urlKey) return;

    const bodyTxt = (document.body ? document.body.textContent : '').toLowerCase();
    const hasAvailCell = Boolean(
      document.querySelector('.date-availiable, td.available, .fc-daygrid-day:not(.fc-day-disabled) .fc-daygrid-day-number')
    );
    const hasEarliest = /earliest\s+available\s+slot/i.test(bodyTxt) && !/no\s+appointment\s+slots/i.test(bodyTxt);

    if (hasAvailCell || hasEarliest) {
      vfsAlertedForUrl = urlKey;
      playSlotAlertSound();
      showBanner('✔ VFS Japan: Appointment slot available! Select date & time in browser.', '#16a34a', { sticky: true });
    } else if (/no\s+appointment\s+slots\s+are\s+currently\s+available/i.test(bodyTxt)) {
      vfsAlertedForUrl = urlKey;
      showBanner('VFS Japan: No appointment slots currently available.', '#64748b');
    }
  }

  function autoNavigate() {
    if (navigated) return;
    if (isVfsApplicationDetailPage() || isVfsYourDetailsPage() || isVfsBookAppointmentPage() || isBookingPage() || isLoginPage()) return;

    const path = window.location.pathname.toLowerCase();
    if (path.includes('/dashboard')) {
      const startBtn = Array.from(document.querySelectorAll('button, a')).find((el) =>
        isVisible(el) && /start\s+new\s+booking/i.test((el.textContent || '').trim())
      );
      if (startBtn) {
        navigated = true;
        showBanner('VFS Japan Dashboard ready — click "Start New Booking" to begin.', '#0284c7');
      }
    }
  }

  async function runCheck(forceRefill = false) {
    if (isRunning) return;
    isRunning = true;
    try {
      if (isSecurityBlockPage()) {
        clearTimeout(scanPollTimer);
        observer.disconnect();
        showBanner('Access Denied / Security Block detected — Automation paused. Wait or switch connection before retrying.', '#dc2626', {
          sticky: true
        });
        return;
      }

      const curBaseUrl = window.location.origin + window.location.pathname;
      if (curBaseUrl !== lastUrl) {
        lastUrl = curBaseUrl;
        loginFilledForUrl = '';
        bookingFilledForClientKey = '';
        genderAttemptedForKey = '';
        searchClickedForKey = '';
        vfsAlertedForUrl = '';
        appDetailAttemptedForKey = '';
      }

      if (isLoginPage()) {
        await fillLogin();
      } else if (isVfsApplicationDetailPage()) {
        await fillVfsApplicationDetails(forceRefill);
      } else if (isVfsYourDetailsPage()) {
        await fillVfsYourDetails(forceRefill);
      } else if (isVfsBookAppointmentPage()) {
        checkVfsBookAppointmentPage();
      } else if (isBookingPage()) {
        await fillBookingForm(forceRefill);
      } else {
        autoNavigate();
      }
    } finally {
      isRunning = false;
    }
  }

  let debounceTimer = null;
  function scheduleCheck(forceRefill = false) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runCheck(forceRefill), 250);
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.activeClient || changes.portalCredentials)) {
        loginFilledForUrl = '';
        bookingFilledForClientKey = '';
        genderAttemptedForKey = '';
        searchClickedForKey = '';
        appDetailAttemptedForKey = '';
        scheduleCheck(true);
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === 'REFILL_ACTIVE_CLIENT') {
        loginFilledForUrl = '';
        bookingFilledForClientKey = '';
        genderAttemptedForKey = '';
        searchClickedForKey = '';
        appDetailAttemptedForKey = '';
        runCheck(true).then(() => sendResponse({ ok: true }));
        return true;
      }
      return false;
    });
  }

  const observer = new MutationObserver(() => {
    scheduleCheck(false);
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  setTimeout(() => runCheck(false), 350);
})();
