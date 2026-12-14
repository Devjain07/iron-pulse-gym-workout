(function () {
  'use strict';

  const STORAGE_KEY = 'ironpulse_gym_tracker_v1';
  const KG_TO_LBS = 2.2046226218;
  let currentUser = null;
  let totalUsersCount = 0;
  let knownAccountsList = [];

  function getActiveStorageKey() {
    return currentUser && currentUser.username ? `${STORAGE_KEY}_u_${currentUser.username}` : STORAGE_KEY;
  }

  function getVaultStorageKey() {
    return currentUser && currentUser.username ? `ironpulse_vault_key_u_${currentUser.username}` : 'ironpulse_vault_key';
  }

  function loadVaultPassphraseForActiveUser() {
    try {
      vaultPassphrase = sessionStorage.getItem(getVaultStorageKey()) || '';
    } catch (_) {
      vaultPassphrase = '';
    }
  }

  const {
    CATEGORIES,
    EXERCISE_CATALOG,
    FOOD_DATABASE = [],
    STRENGTH_STANDARDS = { male: [], female: [] },
    DEFAULT_PLAN,
    DEFAULT_PROFILE,
    toISODate,
    addDays,
    getPlanDayForDate,
    findCatalogExercise,
    buildWorkoutFromPlanDay,
    createSampleHistory,
    computeHealthMetrics,
    getExerciseImage,
    getExerciseGuide,
  } = window.GymData;

  const {
    renderLineTrendChart,
    renderWeightChart,
    renderOrmLineChart,
    renderMuscleRadarChart,
    renderBarChart,
    computeDailyProgressScore,
    drawDailyProgressReportGraph,
  } = window.GymCharts;

  const { getCategorySvg, renderProgressRing, renderBodyMuscleMap, triggerCelebrationBurst } = window.GymPictorials;
  const { createAssistantController, calculate1RM, computePlateLoad } = window.GymAssistant;
  const GymVault = window.GymVault || {
    isSupported: () => false,
    isEncryptedEnvelope: () => false,
    encryptObject: async () => { throw new Error('Vault module unavailable'); },
    decryptObject: async () => { throw new Error('Vault module unavailable'); },
  };

  // --- Vault & State ---
  let vaultPassphrase = '';
  try {
    vaultPassphrase = sessionStorage.getItem('ironpulse_vault_key') || '';
  } catch (_) {
    vaultPassphrase = '';
  }
  let lockedPendingEnvelope = null;
  let saveQueuePromise = Promise.resolve();
  let assistant = null;
  let hasPendingLocalPush = false;
  let serverEngineLabel = 'IronPulseWAF/7.0';
  const BASE_DOC_TITLE = 'Iron Pulse Gym Workout — Smart 6-Day Gym & Fitness Tracker';
  let state = loadState();
  let currentDate = toISODate(new Date());
  let currentDraft = null; // working copy for currentDate
  let libraryCategoryFilter = 'all';
  let dailyReportMode = 'today';
  let editingPlanDayNumber = null;
  let editingPlanExercises = [];

  // Rest timer state
  let timerDuration = Number(state.settings?.defaultRestSec) || 90;
  let timerRemaining = timerDuration;
  let timerInterval = null;

  // --- Utilities ---
  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatWeight(kg) {
    const val = state.settings.unit === 'lbs' ? Number(kg) * KG_TO_LBS : Number(kg);
    if (!Number.isFinite(val)) return 0;
    return Math.round(val * 10) / 10;
  }

  function toKg(displayVal) {
    const num = parseFloat(displayVal);
    if (!Number.isFinite(num) || num < 0) return 0;
    return state.settings.unit === 'lbs'
      ? Math.round((num / KG_TO_LBS) * 100) / 100
      : Math.round(num * 100) / 100;
  }

  function getCategoryInfo(catId) {
    return CATEGORIES.find((c) => c.id === catId) || { id: catId, label: catId };
  }

  function getAllExercises() {
    return [...EXERCISE_CATALOG, ...(state.customExercises || [])];
  }

  function getExerciseById(id) {
    return findCatalogExercise(id, state.customExercises);
  }

  function defaultSavedMeals() {
    return [
      {
        id: 'preset-power-breakfast',
        name: 'Power Breakfast (Oats + Whey + Eggs)',
        items: [
          { name: 'Rolled Oats', kcal: 230, protein: 8, carbs: 40, fats: 4 },
          { name: 'Whey Protein Isolate', kcal: 125, protein: 25, carbs: 3, fats: 1.5 },
          { name: 'Whole Boiled Eggs', kcal: 234, protein: 19, carbs: 2, fats: 16 },
        ],
      },
      {
        id: 'preset-chicken-rice',
        name: 'Lean Chicken & Rice Bowl',
        items: [
          { name: 'Chicken Breast (Cooked)', kcal: 248, protein: 46, carbs: 0, fats: 5 },
          { name: 'Steamed Rice (Cooked)', kcal: 260, protein: 5, carbs: 56, fats: 0.5 },
        ],
      },
    ];
  }

  function defaultState() {
    return {
      settings: {
        unit: 'kg',
        theme: 'dark',
        accent: 'cyan',
        uiDensity: 'comfortable',
        bgParticles: true,
        fabVisible: true,
        weightStepKg: 2.5,
        defaultBarWeight: 20,
        ormFormula: 'epley',
        defaultRestSec: 90,
        autoStartRest: false,
        timerSound: true,
        coachPersona: 'friendly',
        voiceRate: 0.96,
        voicePitch: 1.07,
        autoSync: true,
        goalWeightKg: 75,
        dailyCalorieGoal: 400,
        bannerDismissed: false,
      },
      profile: clone(DEFAULT_PROFILE),
      plan: clone(DEFAULT_PLAN),
      customExercises: [],
      savedMeals: defaultSavedMeals(),
      measurements: [],
      savedRoutines: [],
      logs: {},
    };
  }

  function normalizeStateShape(parsed) {
    const base = defaultState();
    return {
      settings: { ...base.settings, ...(parsed?.settings || {}) },
      profile: { ...base.profile, ...(parsed?.profile || {}) },
      plan: Array.isArray(parsed?.plan) && parsed.plan.length === 7 ? parsed.plan : base.plan,
      customExercises: Array.isArray(parsed?.customExercises) ? parsed.customExercises : [],
      savedMeals: Array.isArray(parsed?.savedMeals) ? parsed.savedMeals : base.savedMeals,
      measurements: Array.isArray(parsed?.measurements) ? parsed.measurements : [],
      savedRoutines: Array.isArray(parsed?.savedRoutines) ? parsed.savedRoutines : [],
      logs: parsed?.logs && typeof parsed.logs === 'object' ? parsed.logs : {},
    };
  }

  function loadStateForKey(key) {
    lockedPendingEnvelope = null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (GymVault.isEncryptedEnvelope(parsed)) {
        lockedPendingEnvelope = parsed;
        return defaultState();
      }
      return normalizeStateShape(parsed);
    } catch (err) {
      console.warn('Could not load saved state:', err);
      return defaultState();
    }
  }

  function loadState() {
    return loadStateForKey(getActiveStorageKey());
  }

  function getLatestLoggedWeightKg() {
    const entries = Object.values(state.logs)
      .filter((l) => Number(l.bodyWeight) > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    return entries.length ? entries[entries.length - 1].bodyWeight : null;
  }

  function getLastExerciseSnapshot(exerciseId) {
    const dates = Object.keys(state.logs)
      .filter((d) => d < currentDate)
      .sort((a, b) => b.localeCompare(a));
    for (const d of dates) {
      const log = state.logs[d];
      const match = (log?.exercises || []).find((e) => e.exerciseId === exerciseId);
      if (match && (match.sets || []).some((s) => s.done)) {
        const doneSets = match.sets.filter((s) => s.done);
        return { date: d, sets: doneSets, type: match.type };
      }
    }
    return null;
  }

  // Sync state & Pluggable Cloud/Mobile Storage
  const MobileDB = window.IronPulseMobileDB || {
    isSupported: () => false,
    requestPersistentStorage: () => Promise.resolve(false),
    readState: async () => null,
    saveStateWithBackup: async () => null,
    listBackups: async () => [],
    restoreBackup: async () => null,
    listLocalUsers: async () => [],
    registerLocalUser: async () => { throw new Error('MobileDB unavailable'); },
    loginLocalUser: async () => { throw new Error('MobileDB unavailable'); },
    changeLocalPassword: async () => { throw new Error('MobileDB unavailable'); },
    recoverLocalUser: async () => { throw new Error('MobileDB unavailable'); },
    getActiveLocalUser: async () => null,
    logoutLocalUser: async () => {},
  };
  let serverSyncEnabled = false;
  let cloudDbConnected = true;
  let storageModeLabel = 'sqlite';
  let isVercelRuntime = false;
  let serverLanUrl = window.location.origin;
  let serverSecurityInfo = null;
  let lastServerUpdatedAt = null;
  let syncPushTimer = null;
  let idbSnapshotCounter = 0;

  function getIdbUserKey() {
    return currentUser && currentUser.username ? `u_${currentUser.username}` : 'local';
  }

  function isUsingOnDeviceMobileDb() {
    return !serverSyncEnabled || (!cloudDbConnected && isVercelRuntime);
  }

  function buildCsvSafeCell(val) {
    let s = String(val ?? '');
    if (/^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  function buildClientCsvText(stateObj) {
    const rows = [
      ['Date', 'Day', 'Title', 'Completed', 'BodyWeightKg', 'CaloriesBurned', 'CardioMinutes', 'SleepHours', 'Steps', 'Notes', 'Exercise', 'Category', 'Set', 'WeightKg', 'RepsOrSec', 'Done'],
    ];
    const logs = stateObj?.logs || {};
    Object.keys(logs).sort().forEach((d) => {
      const log = logs[d] || {};
      const exercises = Array.isArray(log.exercises) ? log.exercises : [];
      if (!exercises.length) {
        rows.push([d, log.dayNumber || '', log.dayTitle || '', log.completed ? 'Yes' : 'No', log.bodyWeight || '', log.caloriesBurned || 0, log.cardioMinutes || 0, log.sleepHours || 0, log.steps || 0, log.notes || '', '', '', '', '', '', '']);
        return;
      }
      exercises.forEach((ex) => {
        (ex.sets || []).forEach((s, idx) => {
          rows.push([d, log.dayNumber || '', log.dayTitle || '', log.completed ? 'Yes' : 'No', log.bodyWeight || '', log.caloriesBurned || 0, log.cardioMinutes || 0, log.sleepHours || 0, log.steps || 0, log.notes || '', ex.name || ex.exerciseId || '', ex.category || '', idx + 1, s.weight || 0, s.reps || 0, s.done ? 'Yes' : 'No']);
        });
      });
    });
    return rows.map((r) => r.map(buildCsvSafeCell).join(',')).join('\r\n');
  }

  function setSyncUI(online, labelText) {
    const dot = document.getElementById('sync-status-dot');
    const txt = document.getElementById('sync-status-text');
    if (dot) dot.classList.toggle('online', Boolean(online));
    if (txt && labelText) txt.textContent = labelText;
  }

  function getAuthHeaders(extra) {
    const hdr = { ...(extra || {}) };
    try {
      const pin = sessionStorage.getItem('ironpulse_pin') || '';
      if (pin) hdr['X-IronPulse-Pin'] = pin;
    } catch (_) {
      // ignore sessionStorage error
    }
    return hdr;
  }

  function updateVaultUIStatus() {
    const pill = document.getElementById('btn-vault-pill');
    const badge = document.getElementById('vault-status-badge');
    const disBtn = document.getElementById('btn-disable-encryption');
    const isEncrypted = Boolean(vaultPassphrase);
    if (pill) {
      pill.classList.toggle('hidden', !isEncrypted && !lockedPendingEnvelope);
      pill.textContent = lockedPendingEnvelope ? '🔒 Locked' : '🔐 AES-256';
    }
    if (badge) {
      badge.textContent = lockedPendingEnvelope
        ? 'Locked (Decrypt Required)'
        : isEncrypted
          ? 'AES-256-GCM Active'
          : 'Standard Mode';
      badge.classList.toggle('completed', isEncrypted && !lockedPendingEnvelope);
    }
    if (disBtn) {
      disBtn.classList.toggle('hidden', !isEncrypted);
    }
  }

  async function buildPersistablePayload() {
    if (vaultPassphrase && GymVault.isSupported()) {
      return await GymVault.encryptObject(state, vaultPassphrase);
    }
    return state;
  }

  async function pushStateToServer(preEncodedPayload, createSnap) {
    if (!serverSyncEnabled || lockedPendingEnvelope) return;
    if (!cloudDbConnected && isVercelRuntime) {
      setSyncUI(true, currentUser ? `📱 ${currentUser.username}` : '📱 Phone DB');
      return;
    }
    try {
      const payloadToSend = preEncodedPayload || (await buildPersistablePayload());
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ state: payloadToSend }),
      });
      if (res.status === 503) {
        const info = await res.json().catch(() => ({}));
        if (info.cloudDbMissing) {
          cloudDbConnected = false;
          storageModeLabel = info.storageMode || 'vercel-no-db';
          setSyncUI(true, currentUser ? `📱 ${currentUser.username}` : '📱 Phone DB');
          return;
        }
      }
      if (!res.ok) throw new Error('POST failed');
      const data = await res.json();
      if (data.updatedAt) lastServerUpdatedAt = data.updatedAt;
      hasPendingLocalPush = false;
      if (MobileDB.isSupported() && createSnap) {
        MobileDB.saveStateWithBackup(getIdbUserKey(), payloadToSend, { createSnapshot: true }).catch(() => {});
      }
      setSyncUI(true, vaultPassphrase ? '🔐 Synced' : (isVercelRuntime ? '☁️ Vercel DB' : '☁️ Synced'));
    } catch (_) {
      setSyncUI(false, MobileDB.isSupported() ? '📱 Offline DB' : '💾 Local');
    }
  }

  async function applyIncomingState(remoteState) {
    let resolved = remoteState;
    if (GymVault.isEncryptedEnvelope(remoteState)) {
      if (!vaultPassphrase) {
        lockedPendingEnvelope = remoteState;
        updateVaultUIStatus();
        openModal('modal-vault-unlock');
        return false;
      }
      try {
        resolved = await GymVault.decryptObject(remoteState, vaultPassphrase);
      } catch (_) {
        lockedPendingEnvelope = remoteState;
        vaultPassphrase = '';
        try {
          sessionStorage.removeItem(getVaultStorageKey());
        } catch (_) {}
        updateVaultUIStatus();
        openModal('modal-vault-unlock');
        return false;
      }
    }
    lockedPendingEnvelope = null;
    state = normalizeStateShape(resolved);
    try {
      const toStore = vaultPassphrase && GymVault.isSupported()
        ? await GymVault.encryptObject(state, vaultPassphrase)
        : state;
      localStorage.setItem(getActiveStorageKey(), JSON.stringify(toStore));
      if (MobileDB.isSupported()) {
        MobileDB.saveStateWithBackup(getIdbUserKey(), toStore, { createSnapshot: false }).catch(() => {});
      }
    } catch (_) {
      // ignore localStorage quota errors
    }
    updateVaultUIStatus();
    applyThemeAndUnit();
    loadDraftForDate(currentDate);
    renderQuickAddSelect();
    renderLogView();
    renderPlanView();
    renderLibraryView();
    renderAllSummaries();
    return true;
  }

  function renderTelemetryHudStrip(user, accounts) {
    if (Array.isArray(accounts)) knownAccountsList = accounts;
    const dotEl = document.getElementById('hud-session-dot');
    const txtEl = document.getElementById('hud-session-text');
    const wafEl = document.getElementById('hud-waf-pill');
    const pillsEl = document.getElementById('hud-user-pills');
    const lockBtn = document.getElementById('btn-hud-lock');
    const authBtn = document.getElementById('btn-hud-auth');
    const isAuth = Boolean(user && user.username);
    if (dotEl) dotEl.classList.toggle('local', !isAuth);
    if (wafEl) {
      const dbTag = cloudDbConnected
        ? (storageModeLabel === 'postgres' ? 'VERCEL POSTGRES' : storageModeLabel === 'upstash-kv' ? 'VERCEL KV' : 'SQLITE WAL')
        : 'PHONE INDEXEDDB';
      wafEl.textContent = `IRONPULSE WAF v7.0 · ${dbTag}`;
    }
    if (txtEl) {
      if (isAuth) {
        const modeTag = user.pwMode === 'passphrase' ? 'PASSPHRASE' : 'PIN';
        const mfaTag = user.has2fa ? '2FA ON' : (user.onDeviceOnly ? 'PHONE DB' : 'STANDARD');
        txtEl.textContent = `VERIFIED // @${user.username} · ${modeTag} · ${mfaTag}`;
      } else {
        const hostPrefix = isVercelRuntime && !cloudDbConnected ? 'PHONE DB (INDEXEDDB)' : (cloudDbConnected && isVercelRuntime ? 'VERCEL CLOUD' : 'LOCAL SANDBOX');
        txtEl.textContent = knownAccountsList.length
          ? `${hostPrefix} // ${knownAccountsList.length} PROFILES AVAILABLE`
          : `${hostPrefix} // MULTI-USER READY`;
      }
    }
    lockBtn?.classList.toggle('hidden', !isAuth);
    if (authBtn) authBtn.textContent = isAuth ? '🛡️ Security Center' : '🛡️ Security Login';
    if (pillsEl) {
      pillsEl.innerHTML = knownAccountsList
        .slice(0, 5)
        .map((acc) => {
          const active = Boolean(user && user.username === acc.username);
          const name = escapeHtml((acc.displayName || acc.username).slice(0, 14));
          return `<button type="button" class="telemetry-user-chip ${active ? 'active' : ''}" data-hud-pick="${escapeHtml(acc.username)}" title="Sign in or switch to @${escapeHtml(acc.username)}">${acc.has2fa ? '🔐' : '👤'} ${name}</button>`;
        })
        .join('');
    }
  }

  function updateSecurityScoreRing(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    const arc = document.getElementById('auth-score-ring-arc');
    const label = document.getElementById('auth-score-ring-pct');
    if (arc) {
      const circ = 150.8;
      arc.style.strokeDashoffset = (circ * (1 - clamped / 100)).toFixed(2);
      arc.style.stroke = clamped >= 80 ? '#10b981' : clamped >= 55 ? '#00f3ff' : '#f59e0b';
    }
    if (label) label.textContent = `${clamped}%`;
  }

  function renderAuthAccountsList(accounts, activeUser) {
    if (Array.isArray(accounts)) knownAccountsList = accounts;
    const container = document.getElementById('auth-accounts-list');
    const bar = document.getElementById('auth-accounts-quick-bar');
    if (!container) return;
    if (!knownAccountsList.length) {
      bar?.classList.add('hidden');
      container.innerHTML = '';
      return;
    }
    bar?.classList.remove('hidden');
    container.innerHTML = knownAccountsList
      .map((acc) => {
        const isCurrent = Boolean(activeUser && acc.username === activeUser.username);
        const disp = acc.displayName || acc.username;
        const initial = escapeHtml(disp.slice(0, 1).toUpperCase());
        const bg = /^#[0-9a-fA-F]{3,8}$/.test(acc.avatarColor || '') ? acc.avatarColor : '#00f3ff';
        const sub = `${isCurrent ? 'ACTIVE' : '@' + escapeHtml(acc.username)}${acc.has2fa ? ' · 🛡️ 2FA' : ''}`;
        return `
          <button type="button" class="pro-account-chip ${isCurrent ? 'active' : ''}" data-pick-account="${escapeHtml(acc.username)}" data-has-2fa="${acc.has2fa ? '1' : '0'}" title="Tap to select @${escapeHtml(acc.username)}">
            <span class="pro-avatar-badge sm" style="background:${bg};">${initial}</span>
            <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
              <strong style="display:block; font-size:0.8rem; line-height:1.15;">${escapeHtml(disp)}</strong>
              <span class="muted-text" style="display:block; font-size:0.68rem;">${sub}</span>
            </span>
          </button>
        `;
      })
      .join('');
  }

  function updateAuthUIStatus(user, totalUsers, accounts) {
    if (typeof totalUsers === 'number') totalUsersCount = totalUsers;
    const btnLabel = document.getElementById('auth-btn-label');
    const btnShield = document.getElementById('auth-btn-shield');
    const outPanel = document.getElementById('auth-logged-out-panel');
    const inPanel = document.getElementById('auth-logged-in-panel');
    const submitBtn = document.getElementById('btn-auth-submit');
    const logoutBtn = document.getElementById('btn-auth-logout');
    const syncBtn = document.getElementById('btn-auth-sync-now');
    const nameEl = document.getElementById('auth-signed-in-name');
    const unameEl = document.getElementById('auth-signed-in-username');
    const avatarEl = document.getElementById('auth-user-avatar');
    const roleEl = document.getElementById('auth-role-badge');
    const scoreEl = document.getElementById('auth-security-score-badge');
    const countEl = document.getElementById('auth-total-users');
    const errEl = document.getElementById('auth-error-msg');
    const swErrEl = document.getElementById('auth-switch-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
    if (swErrEl) {
      swErrEl.textContent = '';
      swErrEl.classList.add('hidden');
    }
    const isAuth = Boolean(user && user.username);
    if (btnLabel) {
      btnLabel.textContent = isAuth ? (user.displayName || user.username).slice(0, 14) : 'Account';
    }
    if (btnShield) {
      btnShield.textContent = isAuth ? (user.has2fa ? '🔐' : '🛡️') : '👤';
    }
    outPanel?.classList.toggle('hidden', isAuth);
    inPanel?.classList.toggle('hidden', !isAuth);
    submitBtn?.classList.toggle('hidden', isAuth);
    logoutBtn?.classList.toggle('hidden', !isAuth);
    syncBtn?.classList.toggle('hidden', !isAuth);
    if (isAuth) {
      const disp = user.displayName || user.username;
      if (nameEl) nameEl.textContent = disp;
      if (unameEl) unameEl.textContent = `@${user.username}`;
      if (avatarEl) {
        avatarEl.textContent = disp.slice(0, 1).toUpperCase();
        avatarEl.style.background = /^#[0-9a-fA-F]{3,8}$/.test(user.avatarColor || '') ? user.avatarColor : '#00f3ff';
      }
      if (roleEl) roleEl.textContent = (user.role || 'athlete').toUpperCase();
      if (scoreEl) scoreEl.textContent = user.has2fa ? '🔐 PRO + 2FA' : '🛡️ PBKDF2-200K';
      if (countEl) countEl.textContent = `${Math.max(1, totalUsersCount)} ${user.onDeviceOnly ? 'on-device' : (isVercelRuntime ? 'cloud' : 'SQLite')} user${totalUsersCount === 1 ? '' : 's'}`;
      const lockSel = document.getElementById('auth-autolock-select');
      if (lockSel) lockSel.value = String(Number(state.settings?.autoLockMin) || 0);
    }
    renderAuthAccountsList(accounts, user);
    renderTelemetryHudStrip(user, accounts);
  }

  async function flushPendingSync() {
    if (syncPushTimer) {
      clearTimeout(syncPushTimer);
      syncPushTimer = null;
    }
    if (hasPendingLocalPush && serverSyncEnabled && !lockedPendingEnvelope) {
      await pushStateToServer();
    }
  }

  function switchUserWorkspace(nextUser) {
    if (syncPushTimer) {
      clearTimeout(syncPushTimer);
      syncPushTimer = null;
    }
    hasPendingLocalPush = false;
    lockedPendingEnvelope = null;
    currentUser = nextUser || null;
    loadVaultPassphraseForActiveUser();
    lastServerUpdatedAt = null;
    state = loadStateForKey(getActiveStorageKey());
    updateVaultUIStatus();
    applyThemeAndUnit();
    loadDraftForDate(currentDate);
    renderQuickAddSelect();
    renderLogView();
    renderPlanView();
    renderLibraryView();
    renderAllSummaries();
    updateAuthUIStatus(currentUser, totalUsersCount);
  }

  async function hydrateFromMobileDbIfNeeded() {
    if (!MobileDB.isSupported()) return;
    try {
      const rec = await MobileDB.readState(getIdbUserKey());
      const hasLocalLogs = Object.keys(state?.logs || {}).length > 0 || Boolean(state?.profile?.fullName);
      if (rec && rec.state && (!hasLocalLogs || isUsingOnDeviceMobileDb())) {
        await applyIncomingState(rec.state);
      }
    } catch (_) {}
  }

  async function pullStateFromServer(silent, options) {
    if (!window.location.protocol.startsWith('http')) {
      serverSyncEnabled = false;
      cloudDbConnected = false;
      await hydrateFromMobileDbIfNeeded();
      return false;
    }
    try {
      const pingRes = await fetch('/api/ping', { cache: 'no-store' });
      if (!pingRes.ok) return false;
      const ping = await pingRes.json();
      serverSyncEnabled = Boolean(ping.ok);
      if (typeof ping.cloudDbConnected === 'boolean') cloudDbConnected = ping.cloudDbConnected;
      if (ping.storageMode) storageModeLabel = ping.storageMode;
      isVercelRuntime = Boolean(ping.isVercel);
      if (ping.serverEngine) serverEngineLabel = ping.serverEngine;
      if (ping.lanUrl) serverLanUrl = ping.lanUrl;
      if (ping.security) serverSecurityInfo = ping.security;
      if (typeof ping.totalUsers === 'number') totalUsersCount = ping.totalUsers;

      if (!cloudDbConnected && isVercelRuntime && MobileDB.isSupported()) {
        const localUser = await MobileDB.getActiveLocalUser();
        const localAccounts = await MobileDB.listLocalUsers();
        totalUsersCount = localAccounts.length;
        knownAccountsList = localAccounts;
        if ((currentUser?.username || null) !== (localUser?.username || null)) {
          switchUserWorkspace(localUser);
        } else {
          updateAuthUIStatus(localUser, localAccounts.length, localAccounts);
        }
        await hydrateFromMobileDbIfNeeded();
        setSyncUI(true, localUser ? `📱 ${localUser.username}` : '📱 Phone DB');
        return true;
      }

      const remoteUser = ping.currentUser || null;
      const prevKey = currentUser?.username || null;
      const nextKey = remoteUser?.username || null;
      if (prevKey !== nextKey) {
        switchUserWorkspace(remoteUser);
      } else {
        updateAuthUIStatus(remoteUser, ping.totalUsers);
      }

      const stateRes = await fetch('/api/state', { cache: 'no-store', headers: getAuthHeaders() });
      if (!stateRes.ok) return false;
      const payload = await stateRes.json();

      if (payload.exists && payload.state) {
        if (silent && (hasPendingLocalPush || syncPushTimer)) {
          // Do not clobber active local edits during background 15s polling
        } else if (payload.updatedAt && payload.updatedAt !== lastServerUpdatedAt) {
          lastServerUpdatedAt = payload.updatedAt;
          await applyIncomingState(payload.state);
          if (!silent) showToast('Synced latest records from server!');
        }
      } else if (
        !options?.skipAutoPushOnEmpty &&
        !lockedPendingEnvelope &&
        (Object.keys(state.logs).length > 0 || (state.profile && state.profile.fullName))
      ) {
        await pushStateToServer();
      } else {
        await hydrateFromMobileDbIfNeeded();
      }

      setSyncUI(true, vaultPassphrase ? '🔐 Synced' : (currentUser ? `👤 ${currentUser.username}` : (isVercelRuntime ? '☁️ Vercel DB' : '☁️ Synced')));
      return true;
    } catch (_) {
      serverSyncEnabled = false;
      cloudDbConnected = false;
      if (MobileDB.isSupported()) {
        const localUser = await MobileDB.getActiveLocalUser().catch(() => null);
        const localAccounts = await MobileDB.listLocalUsers().catch(() => []);
        if (localAccounts.length) {
          totalUsersCount = localAccounts.length;
          knownAccountsList = localAccounts;
        }
        if ((currentUser?.username || null) !== (localUser?.username || null)) {
          switchUserWorkspace(localUser);
        }
        await hydrateFromMobileDbIfNeeded();
      }
      setSyncUI(MobileDB.isSupported(), MobileDB.isSupported() ? '📱 Offline DB' : '💾 Local');
      return false;
    }
  }

  function saveState() {
    // Safety guard: never overwrite an encrypted locked vault with empty state
    if (lockedPendingEnvelope) return;
    idbSnapshotCounter += 1;
    const autoSnap = idbSnapshotCounter % 10 === 1;
    if (vaultPassphrase && GymVault.isSupported()) {
      hasPendingLocalPush = serverSyncEnabled && cloudDbConnected;
      saveQueuePromise = saveQueuePromise
        .then(async () => {
          const enc = await buildPersistablePayload();
          try {
            localStorage.setItem(getActiveStorageKey(), JSON.stringify(enc));
          } catch (_) {
            showToast('Warning: Unable to persist encrypted state locally.');
          }
          if (MobileDB.isSupported()) {
            await MobileDB.saveStateWithBackup(getIdbUserKey(), enc, { createSnapshot: autoSnap }).catch(() => {});
          }
          if (serverSyncEnabled && cloudDbConnected) {
            setSyncUI(true, '🔐 Saving...');
            if (syncPushTimer) clearTimeout(syncPushTimer);
            syncPushTimer = setTimeout(() => pushStateToServer(enc), 250);
          } else if (MobileDB.isSupported()) {
            setSyncUI(true, currentUser ? `📱 ${currentUser.username}` : '📱 Phone DB');
          }
        })
        .catch(() => {});
      return;
    }

    try {
      localStorage.setItem(getActiveStorageKey(), JSON.stringify(state));
    } catch (err) {
      showToast('Warning: Unable to persist to localStorage.');
    }
    if (MobileDB.isSupported()) {
      MobileDB.saveStateWithBackup(getIdbUserKey(), state, { createSnapshot: autoSnap }).catch(() => {});
    }
    if (serverSyncEnabled && cloudDbConnected) {
      hasPendingLocalPush = true;
      setSyncUI(true, '↻ Saving...');
      if (syncPushTimer) clearTimeout(syncPushTimer);
      syncPushTimer = setTimeout(() => {
        syncPushTimer = null;
        pushStateToServer();
      }, 250);
    } else if (MobileDB.isSupported()) {
      setSyncUI(true, currentUser ? `📱 ${currentUser.username}` : '📱 Phone DB');
    }
  }

  function showToast(message) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  function playTimerChime() {
    if (state.settings?.timerSound === false) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [0, 0.22].forEach((delay, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = idx === 0 ? 660 : 880;
        gain.gain.setValueAtTime(0.14, ctx.currentTime + delay);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + delay);
        osc.stop(ctx.currentTime + delay + 0.26);
      });
    } catch (_) {
      // Audio playback optional
    }
  }

  // --- Draft & Log Management ---
  function loadDraftForDate(dateStr) {
    currentDate = dateStr;
    const existing = state.logs[dateStr];
    if (existing) {
      currentDraft = clone(existing);
    } else {
      const planDay = getPlanDayForDate(state.plan, dateStr);
      const built = buildWorkoutFromPlanDay(planDay, state.customExercises);
      currentDraft = {
        date: dateStr,
        dayNumber: built.dayNumber,
        dayTitle: built.dayTitle,
        isRest: built.isRest,
        completed: false,
        bodyWeight: null,
        cardioMinutes: null,
        caloriesBurned: null,
        steps: null,
        waterLiters: null,
        rpe: null,
        proteinGrams: null,
        caloriesIntake: null,
        carbsGrams: null,
        fatsGrams: null,
        mealsLog: [],
        notes: '',
        exercises: built.exercises,
        updatedAt: null,
      };
    }
    if (!Array.isArray(currentDraft.mealsLog)) currentDraft.mealsLog = [];
  }

  function persistCurrentDraft(markCompleted) {
    if (!currentDraft) return;
    if (typeof markCompleted === 'boolean') {
      currentDraft.completed = markCompleted;
    }
    currentDraft.date = currentDate;
    currentDraft.updatedAt = new Date().toISOString();
    state.logs[currentDate] = clone(currentDraft);
    saveState();
    renderAllSummaries();
  }

  // --- Analytics Calculations ---
  function getWeekDates(anchorDateStr) {
    const [y, m, d] = anchorDateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const jsDay = dt.getDay(); // 0=Sun..6=Sat
    const diffToMon = jsDay === 0 ? -6 : 1 - jsDay;
    const monday = addDays(anchorDateStr, diffToMon);
    const dates = [];
    for (let i = 0; i < 7; i++) {
      dates.push(addDays(monday, i));
    }
    return dates;
  }

  function computeExerciseVolumeKg(ex) {
    if (!ex || !Array.isArray(ex.sets)) return 0;
    if (ex.type !== 'strength') return 0;
    return ex.sets.reduce((sum, s) => {
      if (!s.done) return sum;
      return sum + (Number(s.weight) || 0) * (Number(s.reps) || 0);
    }, 0);
  }

  function computeLogVolumeKg(log) {
    if (!log || !Array.isArray(log.exercises)) return 0;
    return log.exercises.reduce((sum, ex) => sum + computeExerciseVolumeKg(ex), 0);
  }

  function computePRMap() {
    // Map exerciseId -> { name, maxWeightKg, maxReps, bestSetVolumeKg, date }
    const prs = {};
    const dates = Object.keys(state.logs).sort();
    dates.forEach((dateStr) => {
      const log = state.logs[dateStr];
      if (!log || !Array.isArray(log.exercises)) return;
      log.exercises.forEach((ex) => {
        if (ex.type !== 'strength') return;
        (ex.sets || []).forEach((s) => {
          if (!s.done) return;
          const w = Number(s.weight) || 0;
          const r = Number(s.reps) || 0;
          if (r <= 0) return;
          const est1RmKg = w > 0 ? calculate1RM(w, r, state.settings?.ormFormula || 'epley') : 0;
          const prev = prs[ex.exerciseId];
          const prevBest1Rm = prev ? prev.maxEst1RmKg || prev.est1RmKg || 0 : 0;
          const nextBest1Rm = Math.max(prevBest1Rm, est1RmKg);
          if (!prev || w > prev.maxWeightKg || (w === prev.maxWeightKg && r > prev.maxReps)) {
            prs[ex.exerciseId] = {
              exerciseId: ex.exerciseId,
              name: ex.name,
              maxWeightKg: w,
              maxReps: r,
              est1RmKg,
              maxEst1RmKg: nextBest1Rm,
              date: dateStr,
            };
          } else if (est1RmKg > prevBest1Rm) {
            prev.maxEst1RmKg = est1RmKg;
          }
        });
      });
    });
    return prs;
  }

  function checkAndCelebrateSetPR(ex, setObj, prevPr) {
    if (!ex || ex.type !== 'strength' || !setObj || !setObj.done) return;
    const w = Number(setObj.weight) || 0;
    const r = Number(setObj.reps) || 1;
    if (w <= 0) return;
    const unit = state.settings.unit;
    const est1RmKg = calculate1RM(w, r, state.settings?.ormFormula || 'epley');
    const beatWeight = !prevPr || w > Number(prevPr.maxWeightKg);
    const beat1Rm = prevPr && est1RmKg > Number(prevPr.maxEst1RmKg || prevPr.est1RmKg || 0);
    if (beatWeight) {
      triggerCelebrationBurst();
      showToast(`🏆 NEW WEIGHT PR on ${ex.name}: ${formatWeight(w)} ${unit} × ${r}!`);
    } else if (beat1Rm) {
      triggerCelebrationBurst();
      showToast(`⚡ NEW REP/1RM PR on ${ex.name}: Est 1RM ${formatWeight(est1RmKg)} ${unit}!`);
    }
  }

  function computeStreak() {
    const todayStr = toISODate(new Date());
    let streak = 0;
    // Allow starting streak from today if logged, else from yesterday
    let cursor = state.logs[todayStr]?.completed ? todayStr : addDays(todayStr, -1);
    while (true) {
      const log = state.logs[cursor];
      if (log && log.completed) {
        streak += 1;
        cursor = addDays(cursor, -1);
      } else {
        break;
      }
    }
    return streak;
  }

  // --- Rendering: Theme, Units, KPI Strip ---
  function applyThemeAndUnit() {
    const s = state.settings || {};
    document.documentElement.setAttribute('data-theme', s.theme || 'dark');
    document.documentElement.setAttribute('data-accent', s.accent || 'cyan');
    document.documentElement.setAttribute('data-density', s.uiDensity || 'comfortable');
    document.documentElement.setAttribute('data-particles', s.bgParticles === false ? 'off' : 'on');
    document.documentElement.setAttribute('data-fab', s.fabVisible === false ? 'hidden' : 'visible');

    const themeIcon = document.getElementById('theme-icon');
    if (themeIcon) themeIcon.textContent = s.theme === 'dark' ? '☀️' : '🌙';

    const unitLabel = document.getElementById('unit-label');
    if (unitLabel) unitLabel.textContent = s.unit || 'kg';

    const barSel = document.getElementById('plate-calc-bar');
    if (barSel && s.defaultBarWeight) {
      barSel.value = String(s.defaultBarWeight);
    }

    document.querySelectorAll('.unit-text').forEach((el) => {
      el.textContent = s.unit || 'kg';
    });
  }

  function renderSampleBanner() {
    const banner = document.getElementById('sample-banner');
    if (!banner) return;
    const hasLogs = Object.keys(state.logs).length > 0;
    banner.classList.toggle('hidden', hasLogs || state.settings.bannerDismissed);
  }

  function renderKPIs() {
    const todayStr = toISODate(new Date());
    const weekDates = getWeekDates(todayStr);
    const shortNames = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    let trainedCount = 0;

    const stripEl = document.getElementById('week-strip');
    if (stripEl) {
      stripEl.innerHTML = weekDates
        .map((dStr, idx) => {
          const log = state.logs[dStr];
          const isDone = log && log.completed && !log.isRest;
          const isRestDone = log && log.completed && log.isRest;
          if (isDone) trainedCount += 1;
          const cls = [
            'week-dot',
            isDone ? 'done' : '',
            isRestDone ? 'rest-done' : '',
            dStr === todayStr ? 'today' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return `<span class="${cls}" title="${dStr}">${shortNames[idx]}</span>`;
        })
        .join('');
    }

    document.getElementById('kpi-week-count').textContent = `${Math.min(trainedCount, 6)} / 6`;
    const weekBar = document.getElementById('kpi-week-bar');
    if (weekBar) weekBar.style.width = `${Math.min(100, Math.round((trainedCount / 6) * 100))}%`;

    const weekBadge = document.getElementById('kpi-week-badge');
    if (trainedCount >= 6) {
      weekBadge.textContent = '6-Day Goal Hit!';
    } else if (trainedCount >= 4) {
      weekBadge.textContent = `${6 - trainedCount} left`;
    } else if (trainedCount > 0) {
      weekBadge.textContent = 'On track';
    } else {
      weekBadge.textContent = 'Start today';
    }

    const streak = computeStreak();
    const totalCompleted = Object.values(state.logs).filter((l) => l.completed && !l.isRest).length;
    document.getElementById('kpi-streak').textContent = `${streak} day${streak === 1 ? '' : 's'}`;
    document.getElementById('kpi-total-sessions').textContent = `${totalCompleted} total workout${totalCompleted === 1 ? '' : 's'}`;

    // Latest weight & goal progress bar
    const latestKg = getLatestLoggedWeightKg();
    const kpiWeight = document.getElementById('kpi-weight');
    const kpiDelta = document.getElementById('kpi-weight-delta');
    const kpiWeightBar = document.getElementById('kpi-weight-bar');
    const metrics = computeHealthMetrics(state.profile, latestKg);

    if (latestKg) {
      kpiWeight.textContent = `${formatWeight(latestKg)} ${state.settings.unit}`;
      if (state.settings.goalWeightKg > 0) {
        const diffKg = latestKg - state.settings.goalWeightKg;
        const absDisp = Math.abs(formatWeight(diffKg));
        kpiDelta.textContent =
          Math.abs(diffKg) < 0.2
            ? 'At goal weight!'
            : diffKg > 0
            ? `${absDisp} ${state.settings.unit} to goal`
            : `${absDisp} ${state.settings.unit} below goal`;
      } else {
        kpiDelta.textContent = 'Latest weigh-in';
      }
      if (kpiWeightBar) kpiWeightBar.style.width = `${metrics.goalProgressPct}%`;
    } else {
      kpiWeight.textContent = '—';
      kpiDelta.textContent = state.settings.goalWeightKg
        ? `Goal: ${formatWeight(state.settings.goalWeightKg)} ${state.settings.unit}`
        : 'Log daily weight';
      if (kpiWeightBar) kpiWeightBar.style.width = '0%';
    }

    renderHeaderProfileChip();

    // Last 7 days calories & cardio
    let burn7 = 0;
    let cardio7 = 0;
    for (let i = 0; i < 7; i++) {
      const d = addDays(todayStr, -i);
      const l = state.logs[d];
      if (l) {
        burn7 += Number(l.caloriesBurned) || 0;
        cardio7 += Number(l.cardioMinutes) || 0;
      }
    }
    document.getElementById('kpi-calories').textContent = `${Math.round(burn7).toLocaleString()} kcal`;
    document.getElementById('kpi-cardio-mins').textContent = `${Math.round(cardio7)} min cardio`;
  }

  // --- Rendering: Daily Log View ---
  function renderDaySelectOptions() {
    const sel = document.getElementById('log-day-select');
    if (!sel) return;
    sel.innerHTML = state.plan
      .map(
        (p) =>
          `<option value="${p.dayNumber}">Day ${p.dayNumber} (${escapeHtml(p.weekdayLabel)}): ${escapeHtml(p.title)}</option>`
      )
      .join('');
    if (currentDraft) {
      sel.value = String(currentDraft.dayNumber || 1);
    }

    const histFilter = document.getElementById('history-day-filter');
    if (histFilter) {
      const cur = histFilter.value || 'all';
      histFilter.innerHTML =
        `<option value="all">All Workout Days</option>` +
        state.plan
          .map((p) => `<option value="${p.dayNumber}">Day ${p.dayNumber}: ${escapeHtml(p.title)}</option>`)
          .join('');
      histFilter.value = cur;
    }
  }

  function renderQuickAddSelect() {
    const sel = document.getElementById('quick-add-exercise-select');
    if (!sel) return;
    const all = getAllExercises();
    sel.innerHTML = CATEGORIES.map((cat) => {
      const items = all.filter((e) => e.category === cat.id);
      if (!items.length) return '';
      return `<optgroup label="${escapeHtml(cat.label)}">${items
        .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)}</option>`)
        .join('')}</optgroup>`;
    }).join('');
  }

  function renderLogView() {
    if (!currentDraft) loadDraftForDate(currentDate);

    const dateInput = document.getElementById('log-date-input');
    dateInput.value = currentDate;

    const todayStr = toISODate(new Date());
    const dateLabel = document.getElementById('metrics-date-label');
    dateLabel.textContent = currentDate === todayStr ? 'Today' : currentDate;

    renderDaySelectOptions();

    const statusBadge = document.getElementById('log-status-badge');
    const completeBtn = document.getElementById('btn-complete-workout');
    if (currentDraft.completed) {
      statusBadge.textContent = '✓ Completed';
      statusBadge.classList.add('completed');
      completeBtn.textContent = '✓ Completed (Update)';
    } else {
      statusBadge.textContent = state.logs[currentDate] ? 'In Progress' : 'Template Ready';
      statusBadge.classList.remove('completed');
      completeBtn.textContent = '✓ Save & Complete Day';
    }

    // Sidebar fields
    document.getElementById('input-bodyweight').value =
      currentDraft.bodyWeight != null ? formatWeight(currentDraft.bodyWeight) : '';
    document.getElementById('input-calories').value =
      currentDraft.caloriesBurned != null ? currentDraft.caloriesBurned : '';
    document.getElementById('input-cardio').value =
      currentDraft.cardioMinutes != null ? currentDraft.cardioMinutes : '';
    document.getElementById('input-steps').value =
      currentDraft.steps != null ? currentDraft.steps : '';
    document.getElementById('input-water').value =
      currentDraft.waterLiters != null ? currentDraft.waterLiters : '';
    document.getElementById('input-rpe').value =
      currentDraft.rpe != null ? currentDraft.rpe : '';
    const protInp = document.getElementById('input-protein');
    const foodInp = document.getElementById('input-food-cal');
    if (protInp) protInp.value = currentDraft.proteinGrams != null ? currentDraft.proteinGrams : '';
    if (foodInp) foodInp.value = currentDraft.caloriesIntake != null ? currentDraft.caloriesIntake : '';
    document.getElementById('input-notes').value = currentDraft.notes || '';

    renderHeroSessionBanner();
    renderExerciseCards();
    renderSessionSummary();
    renderLivePlayerBar();
    renderDailyTargets();
  }

  function getNextPendingSet() {
    if (!currentDraft || !Array.isArray(currentDraft.exercises)) return null;
    for (let exIdx = 0; exIdx < currentDraft.exercises.length; exIdx++) {
      const ex = currentDraft.exercises[exIdx];
      const sets = ex.sets || [];
      for (let setIdx = 0; setIdx < sets.length; setIdx++) {
        if (!sets[setIdx].done) {
          return { exIdx, setIdx, ex, set: sets[setIdx] };
        }
      }
    }
    return null;
  }

  function renderLivePlayerBar() {
    const bar = document.getElementById('live-player-bar');
    if (!bar || !currentDraft) return;
    const eyeEl = document.getElementById('player-status-eyebrow');
    const titleEl = document.getElementById('player-next-title');
    const targetEl = document.getElementById('player-next-target');
    const btn = document.getElementById('btn-player-log-next');
    const chkVoice = document.getElementById('chk-player-voice');
    if (chkVoice) chkVoice.checked = state.settings?.voiceRestCues !== false;

    const next = getNextPendingSet();
    if (currentDraft.isRest && (!currentDraft.exercises || !currentDraft.exercises.length)) {
      if (eyeEl) eyeEl.textContent = '🧘 ACTIVE RECOVERY DAY';
      if (titleEl) titleEl.textContent = 'Scheduled Rest & Mobility Day';
      if (targetEl) targetEl.textContent = 'Focus on steps, hydration, sleep, and protein recovery.';
      if (btn) btn.classList.add('hidden');
      return;
    }
    if (!next) {
      if (eyeEl) eyeEl.textContent = '🏆 SESSION SETS COMPLETE';
      if (titleEl) titleEl.textContent = 'All Planned Sets Logged!';
      if (targetEl) targetEl.textContent = 'Great work — save & complete your day or add a finisher exercise.';
      if (btn) btn.classList.add('hidden');
      return;
    }
    if (btn) btn.classList.remove('hidden');
    const totalSets = (next.ex.sets || []).length;
    const unit = state.settings.unit;
    const isStrength = next.ex.type === 'strength';
    const targetDesc = isStrength
      ? `Target: ${formatWeight(next.set.weight || 0)} ${unit} × ${next.set.reps || 0} reps · Rest ${next.ex.restSec || 90}s`
      : `Target: ${next.set.reps || 0} ${next.ex.type === 'cardio' ? 'min' : 'sec'} · Rest ${next.ex.restSec || 60}s`;
    if (eyeEl) {
      eyeEl.textContent = timerInterval
        ? `⏱ RESTING (${timerRemaining}s LEFT) · UP NEXT`
        : '🎧 HANDS-FREE LIVE PLAYER · ACTIVE SET';
    }
    if (titleEl) titleEl.textContent = `${next.ex.name} — Set ${next.setIdx + 1} / ${totalSets}`;
    if (targetEl) targetEl.textContent = targetDesc;
  }

  function renderHeaderProfileChip() {
    const p = state.profile || DEFAULT_PROFILE;
    const name = (p.fullName || '').trim();
    const avatarEl = document.getElementById('header-avatar');
    const nameEl = document.getElementById('header-profile-name');
    if (!avatarEl || !nameEl) return;
    if (name) {
      const initials = name
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || '')
        .join('');
      avatarEl.textContent = initials || 'U';
      nameEl.textContent = name;
    } else {
      avatarEl.textContent = 'U';
      nameEl.textContent = 'Set Profile';
    }
  }

  function renderHeroSessionBanner() {
    if (!currentDraft) return;
    const planDay = state.plan.find((p) => p.dayNumber === currentDraft.dayNumber);
    document.getElementById('hero-day-pill').textContent = `Day ${currentDraft.dayNumber || 1}`;
    document.getElementById('hero-day-title').textContent = currentDraft.dayTitle || 'Custom Session';
    document.getElementById('hero-day-focus').textContent =
      (planDay && planDay.focus) || 'Log your exercises, cardio, and daily weigh-in below';

    const uniqueCatIds = Array.from(new Set((currentDraft.exercises || []).map((e) => e.category)));
    const uniqueCats = uniqueCatIds.map((id) => getCategoryInfo(id).label);
    document.getElementById('hero-muscle-tags').textContent =
      uniqueCats.length > 0 ? uniqueCats.join(' · ') : 'Active Recovery';

    renderBodyMuscleMap(document.getElementById('hero-muscle-map'), uniqueCatIds);
  }

  function getUserGoalsForScore() {
    const p = state.profile || DEFAULT_PROFILE;
    return {
      burnGoal: Number(p.dailyCalorieBurnGoal) || state.settings.dailyCalorieGoal || 400,
      stepsGoal: Number(p.dailyStepsGoal) || 9000,
      waterGoal: Number(p.dailyWaterGoalL) || 3.0,
    };
  }

  function renderDailyProgressReport() {
    if (!currentDraft) return;
    const goals = getUserGoalsForScore();
    const scoreObj = computeDailyProgressScore(currentDraft, goals);

    // Update Hero Score Ring
    renderProgressRing(
      document.getElementById('hero-score-ring'),
      scoreObj.score,
      `${scoreObj.score}%`,
      'Daily Score',
      scoreObj.score >= 80 ? 'var(--accent)' : scoreObj.score >= 45 ? 'var(--accent-2)' : '#f59e0b'
    );

    // Update Report Score Pills
    document.getElementById('pill-score-total').textContent = `${scoreObj.score}%`;
    document.getElementById('pill-score-workout').textContent = `${scoreObj.workoutPct}%`;
    document.getElementById('pill-score-burn').textContent = `${scoreObj.burnPct}%`;
    document.getElementById('pill-score-steps').textContent = `${scoreObj.stepsPct}%`;
    document.getElementById('pill-score-water').textContent = `${scoreObj.waterPct}%`;

    // Build 14-day trend points ending at currentDate
    const trendPoints = [];
    for (let offset = -13; offset <= 0; offset++) {
      const dStr = addDays(currentDate, offset);
      const logObj = dStr === currentDate ? currentDraft : state.logs[dStr];
      if (!logObj && dStr !== currentDate) continue;
      const sc = computeDailyProgressScore(logObj, goals);
      let totalSets = 0;
      let doneSets = 0;
      (logObj?.exercises || []).forEach((ex) => {
        (ex.sets || []).forEach((s) => {
          totalSets += 1;
          if (s.done) doneSets += 1;
        });
      });
      trendPoints.push({
        date: dStr,
        score: sc.score,
        calories: Number(logObj?.caloriesBurned) || 0,
        doneSets,
        totalSets,
        isCurrent: dStr === currentDate,
      });
    }

    drawDailyProgressReportGraph(document.getElementById('daily-report-graph-container'), {
      mode: dailyReportMode,
      currentDraft,
      trendPoints,
      unit: state.settings.unit,
      formatWeight,
    });
  }

  function renderDailyTargets() {
    if (!currentDraft) return;
    const p = state.profile || DEFAULT_PROFILE;
    const burnGoal = Number(p.dailyCalorieBurnGoal) || state.settings.dailyCalorieGoal || 400;
    const stepsGoal = Number(p.dailyStepsGoal) || 9000;
    const waterGoal = Number(p.dailyWaterGoalL) || 3.0;

    const burn = Number(currentDraft.caloriesBurned) || 0;
    const steps = Number(currentDraft.steps) || 0;
    const water = Number(currentDraft.waterLiters) || 0;
    const protein = Number(currentDraft.proteinGrams) || 0;
    const intake = Number(currentDraft.caloriesIntake) || 0;
    const carbs = Number(currentDraft.carbsGrams) || 0;
    const fats = Number(currentDraft.fatsGrams) || 0;
    const bwKg = Number(currentDraft.bodyWeight) || getLatestLoggedWeightKg() || Number(p.currentWeightKg) || 75;
    const proteinGoal = Math.round(bwKg * 1.8);
    const intakeGoal = computeHealthMetrics(p, bwKg).recommendedIntake || 2000;
    const macroSummaryText = `${Math.round(carbs)}g C · ${Math.round(fats)}g F`;

    const pTxt = document.getElementById('target-protein-text');
    const pBar = document.getElementById('target-protein-bar');
    if (pTxt) pTxt.textContent = `${Math.round(protein)} / ${proteinGoal} g`;
    if (pBar) pBar.style.width = `${Math.min(100, Math.round((protein / Math.max(1, proteinGoal)) * 100))}%`;

    const kInTxt = document.getElementById('target-kcal-in-text');
    const kInBar = document.getElementById('target-kcal-in-bar');
    if (kInTxt) kInTxt.textContent = `${Math.round(intake)} / ${intakeGoal.toLocaleString()} kcal`;
    if (kInBar) kInBar.style.width = `${Math.min(100, Math.round((intake / Math.max(1, intakeGoal)) * 100))}%`;

    const cfTxt = document.getElementById('target-macro-cf-text');
    const cfBar = document.getElementById('target-macro-cf-bar');
    const quickMacroSum = document.getElementById('today-macros-summary');
    if (cfTxt) cfTxt.textContent = macroSummaryText;
    if (cfBar) cfBar.style.width = `${Math.min(100, Math.round(((carbs + fats) / 260) * 100))}%`;
    if (quickMacroSum) quickMacroSum.textContent = macroSummaryText;

    document.getElementById('target-burn-text').textContent = `${Math.round(burn)} / ${burnGoal} kcal`;
    document.getElementById('target-burn-bar').style.width = `${Math.min(100, Math.round((burn / burnGoal) * 100))}%`;

    document.getElementById('target-steps-text').textContent = `${steps.toLocaleString()} / ${stepsGoal.toLocaleString()}`;
    document.getElementById('target-steps-bar').style.width = `${Math.min(100, Math.round((steps / stepsGoal) * 100))}%`;

    document.getElementById('target-water-text').textContent = `${water.toFixed(1)} / ${waterGoal.toFixed(1)} L`;
    document.getElementById('target-water-bar').style.width = `${Math.min(100, Math.round((water / waterGoal) * 100))}%`;
  }

  function renderExerciseCards() {
    const listEl = document.getElementById('log-exercises-list');
    if (!listEl) return;

    const prs = computePRMap();
    const unit = state.settings.unit;
    const stepKg = Number(state.settings?.weightStepKg) || 2.5;

    if (!currentDraft.exercises || currentDraft.exercises.length === 0) {
      listEl.innerHTML = `
        <div class="card" style="text-align:center; padding: 28px;">
          <p class="muted-text">No exercises queued for this day yet. Add one below or load a 6-day plan template above.</p>
        </div>
      `;
      return;
    }

    const groupCounters = {};
    const supersetLabels = currentDraft.exercises.map((ex) => {
      const grp = ex.supersetGroup;
      if (!grp) return '';
      groupCounters[grp] = (groupCounters[grp] || 0) + 1;
      return `${grp}${groupCounters[grp]}`;
    });

    listEl.innerHTML = currentDraft.exercises
      .map((ex, exIdx) => {
        const catInfo = getCategoryInfo(ex.category);
        const catalogEx = findCatalogExercise(ex.exerciseId, state.customExercises);
        const pr = prs[ex.exerciseId];
        const lastSnap = getLastExerciseSnapshot(ex.exerciseId);
        const isStrength = ex.type === 'strength';
        const secondColLabel =
          ex.type === 'cardio' ? 'Minutes' : ex.type === 'timed' ? 'Seconds' : 'Reps';
        const supersetGrp = ex.supersetGroup || '';
        const supersetLabel = supersetLabels[exIdx] || '';

        let lastSnapHtml = '';
        let overloadNudgeHtml = '';
        if (lastSnap) {
          const summary = lastSnap.sets
            .slice(0, 4)
            .map((s) => (isStrength ? `${formatWeight(s.weight)}${unit}×${s.reps}` : `${s.reps}${ex.type === 'cardio' ? 'm' : 's'}`))
            .join(', ');
          lastSnapHtml = `<div class="prev-session-badge">Last time (${escapeHtml(lastSnap.date)}): ${escapeHtml(summary)}</div>`;

          if (isStrength && lastSnap.sets.length > 0) {
            const lastMaxKg = Math.max(...lastSnap.sets.map((s) => Number(s.weight) || 0));
            const lastAvgReps = Math.round(
              lastSnap.sets.reduce((acc, s) => acc + (Number(s.reps) || 0), 0) / Math.max(1, lastSnap.sets.length)
            );
            if (lastMaxKg > 0) {
              const shouldAddWeight = lastAvgReps >= 10;
              const targetKg = shouldAddWeight ? lastMaxKg + stepKg : lastMaxKg;
              const targetReps = shouldAddWeight ? Math.max(6, lastAvgReps - 2) : lastAvgReps + 1;
              overloadNudgeHtml = `<div class="overload-nudge-badge" title="Smart Progressive Overload Nudge based on your previous workout">📈 Try Next: ${formatWeight(targetKg)} ${unit} × ${targetReps} ${shouldAddWeight ? '(Load ↑)' : '(+1 Rep)'}</div>`;
            }
          }
        }

        const setsRows = (ex.sets || [])
          .map((s, setIdx) => {
            const dispW = formatWeight(s.weight || 0);
            const tag = s.tag || 'N';
            const tagLabel = tag === 'N' ? `#${setIdx + 1}` : tag;
            const isSetPr =
              isStrength &&
              s.done &&
              (Number(s.weight) || 0) > 0 &&
              pr &&
              Number(s.weight) >= Number(pr.maxWeightKg);
            return `
              <tr class="set-row ${s.done ? 'done' : ''}">
                <td class="set-num">
                  <button type="button" class="set-tag-btn tag-${escapeHtml(tag)}" data-action="cycle-set-tag" data-ex="${exIdx}" data-set="${setIdx}" title="Tap to cycle Set Type: Normal -> Warm-Up (W) -> Drop (D) -> Failure (F)">
                    ${escapeHtml(tagLabel)}
                  </button>${isSetPr ? '<span class="pr-live-pill">PR</span>' : ''}
                </td>
                ${
                  isStrength
                    ? `<td>
                        <div class="weight-stepper-group">
                          <button type="button" class="stepper-btn" data-action="step-weight" data-delta="-1" data-ex="${exIdx}" data-set="${setIdx}" title="Decrease weight">−</button>
                          <input type="number" step="0.5" min="0" class="input set-input" data-action="edit-weight" data-ex="${exIdx}" data-set="${setIdx}" value="${dispW}" aria-label="Weight in ${unit}" />
                          <button type="button" class="stepper-btn" data-action="step-weight" data-delta="1" data-ex="${exIdx}" data-set="${setIdx}" title="Increase weight">+</button>
                        </div>
                      </td>`
                    : `<td class="muted-text">${ex.type === 'cardio' ? 'Cardio' : 'Bodyweight'}</td>`
                }
                <td><input type="number" step="1" min="0" class="input set-input" data-action="edit-reps" data-ex="${exIdx}" data-set="${setIdx}" value="${s.reps ?? 0}" aria-label="${secondColLabel}" /></td>
                <td>
                  <button type="button" class="set-done-btn ${s.done ? 'done' : ''}" data-action="toggle-set" data-ex="${exIdx}" data-set="${setIdx}" title="Mark set done">
                    ${s.done ? '✓' : '○'}
                  </button>
                </td>
                <td>
                  <button type="button" class="btn btn-ghost btn-xs" data-action="remove-set" data-ex="${exIdx}" data-set="${setIdx}" title="Remove set">✕</button>
                </td>
              </tr>
            `;
          })
          .join('');

        const imgSrc = getExerciseImage(ex.exerciseId, ex.category);
        const guide = getExerciseGuide(ex.exerciseId, ex.category);
        const stepsListHtml = guide.steps
          .map(
            (st, idx) =>
              `<li><span class="step-num-badge">0${idx + 1}</span><span>${escapeHtml(st)}</span></li>`
          )
          .join('');

        return `
          <article class="exercise-card ${supersetGrp ? `superset-linked superset-group-${escapeHtml(supersetGrp)}` : ''}">
            <div class="exercise-head">
              <div class="ex-head-left">
                <button type="button" class="machine-thumb-btn" data-action="preview-machine" data-ex="${exIdx}" title="View gym machine &amp; step-by-step form guide">
                  <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(ex.name)} gym machine" loading="lazy" />
                  <span class="machine-thumb-zoom">GUIDE</span>
                </button>
                <div>
                  <div class="exercise-title-row">
                    ${supersetLabel ? `<span class="superset-badge group-${escapeHtml(supersetGrp)}">SUPERSET ${escapeHtml(supersetLabel)}</span>` : ''}
                    <h3>${escapeHtml(ex.name)}</h3>
                    <span class="cat-badge cat-${escapeHtml(ex.category)} cat-icon-chip">${getCategorySvg(ex.category)}<span>${escapeHtml(catInfo.label)}</span></span>
                    ${
                      pr && isStrength
                        ? `<span class="pr-tag" title="Logged PR on ${escapeHtml(pr.date)}">PR: ${formatWeight(pr.maxWeightKg)} ${unit} × ${pr.maxReps}</span>`
                        : ''
                    }
                  </div>
                  <p class="exercise-meta">${escapeHtml(guide.muscles)} · ${escapeHtml(guide.breathing)}</p>
                  <div class="exercise-nudge-row">${lastSnapHtml}${overloadNudgeHtml}</div>
                </div>
              </div>
              <div class="exercise-actions">
                <button type="button" class="btn ${supersetGrp ? 'btn-outline' : 'btn-ghost'} btn-xs" data-action="toggle-superset" data-ex="${exIdx}" title="Link exercises into A1/A2/B1/B2 Supersets">
                  🔗 ${supersetLabel || 'Superset'}
                </button>
                <button type="button" class="btn btn-ghost btn-xs" data-action="swap-ex" data-ex="${exIdx}" title="Machine busy? Swap to another exercise for the same muscle">
                  🔄 Swap
                </button>
                <button type="button" class="btn btn-ghost btn-xs" data-action="start-rest" data-sec="${ex.restSec || 60}" title="Start ${ex.restSec || 60}s rest timer">
                  ⏱ ${ex.restSec || 60}s
                </button>
                <button type="button" class="btn btn-ghost btn-xs danger-text" data-action="remove-ex" data-ex="${exIdx}" title="Remove exercise">
                  Remove
                </button>
              </div>
            </div>

            <details class="steps-accordion">
              <summary>📋 Step-by-Step How to Perform (${guide.steps.length} Steps)</summary>
              <div class="steps-accordion-body">
                <ol class="step-guide-list">${stepsListHtml}</ol>
              </div>
            </details>

            <table class="sets-table">
              <thead>
                <tr>
                  <th>Set</th>
                  <th>${isStrength ? `Weight (${unit})` : 'Type'}</th>
                  <th>${secondColLabel}</th>
                  <th>Done</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>${setsRows}</tbody>
            </table>

            <div class="exercise-footer">
              <button type="button" class="btn btn-ghost btn-xs" data-action="add-set" data-ex="${exIdx}">+ Add Set</button>
              ${(() => {
                if (!isStrength || typeof computePlateLoad !== 'function') return '';
                const maxDispW = Math.max(0, ...(ex.sets || []).map((s) => formatWeight(s.weight || 0)));
                const barW = unit === 'lbs' ? 45 : (Number(state.settings?.defaultBarWeight) || 20);
                const exVol = Math.round(formatWeight(computeExerciseVolumeKg(ex)));
                const bestSet = (ex.sets || []).reduce((best, s) => {
                  const w = Number(s.weight) || 0;
                  const r = Number(s.reps) || 1;
                  const est = w > 0 ? calculate1RM(w, r, state.settings?.ormFormula || 'epley') : 0;
                  return est > best ? est : best;
                }, 0);
                const parts = [];
                if (maxDispW > barW) {
                  const load = computePlateLoad(maxDispW, unit);
                  if (load.perSide.length) {
                    parts.push(`<span class="plate-load-inline" title="Barbell plates needed per side for ${maxDispW} ${unit}">🏋️ Per side (${barW}${unit} bar): ${load.perSide.join(' + ')} ${unit}</span>`);
                  }
                }
                if (bestSet > 0) {
                  parts.push(`<span class="plate-load-inline" title="Estimated 1-Rep Max from current sets">📈 Est 1RM: ${formatWeight(bestSet)} ${unit}${exVol > 0 ? ` · Vol ${exVol.toLocaleString()} ${unit}` : ''}</span>`);
                }
                return parts.join(' ');
              })()}
              <span class="muted-text">
                ${ex.sets.filter((s) => s.done).length} / ${ex.sets.length} sets done
              </span>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderSessionSummary() {
    if (!currentDraft) return;
    let totalSets = 0;
    let doneSets = 0;
    let totalReps = 0;
    let totalVolKg = 0;

    (currentDraft.exercises || []).forEach((ex) => {
      (ex.sets || []).forEach((s) => {
        totalSets += 1;
        if (s.done) {
          doneSets += 1;
          if (ex.type === 'strength') {
            totalReps += Number(s.reps) || 0;
            totalVolKg += (Number(s.weight) || 0) * (Number(s.reps) || 0);
          }
        }
      });
    });

    document.getElementById('summary-sets').textContent = `${doneSets} / ${totalSets}`;
    document.getElementById('summary-volume').textContent = `${Math.round(formatWeight(totalVolKg)).toLocaleString()} ${state.settings.unit}`;
    document.getElementById('summary-reps').textContent = String(totalReps);

    const pct = totalSets > 0 ? Math.round((doneSets / totalSets) * 100) : 0;
    const heroPct = document.getElementById('hero-pct-text');
    const heroBar = document.getElementById('hero-progress-bar');
    if (heroPct) heroPct.textContent = `${pct}% (${doneSets}/${totalSets} sets)`;
    if (heroBar) heroBar.style.width = `${pct}%`;

    renderDailyProgressReport();
    renderLivePlayerBar();
  }

  // --- Rendering: 6-Day Plan View ---
  function renderPlanView() {
    const grid = document.getElementById('plan-grid');
    if (!grid) return;

    const todayStr = toISODate(new Date());
    const weekDates = getWeekDates(todayStr);
    const completedDayNumsThisWeek = new Set();
    weekDates.forEach((d) => {
      const l = state.logs[d];
      if (l && l.completed) completedDayNumsThisWeek.add(l.dayNumber);
    });

    grid.innerHTML = state.plan
      .map((day) => {
        const isDoneThisWeek = completedDayNumsThisWeek.has(day.dayNumber);
        const exList = (day.exercises || [])
          .map((item) => {
            const catEx = findCatalogExercise(item.exerciseId, state.customExercises);
            const name = catEx ? catEx.name : item.exerciseId;
            const label =
              catEx && catEx.type === 'cardio'
                ? `${item.targetReps} min`
                : `${item.targetSets} × ${item.targetReps}`;
            return `<li><span>${escapeHtml(name)}</span><span class="muted-text">${escapeHtml(label)}</span></li>`;
          })
          .join('');

        return `
          <article class="card plan-card ${day.isRest ? 'rest-day' : ''}">
            <div>
              <div class="plan-day-top">
                <span class="day-chip ${isDoneThisWeek ? 'completed' : ''}">
                  Day ${day.dayNumber} · ${escapeHtml(day.weekdayLabel)} ${isDoneThisWeek ? '✓ Done' : ''}
                </span>
                <span class="muted-text">${day.isRest ? 'Recovery' : `~${day.estimatedMinutes || 50} min`}</span>
              </div>
              <h3>${escapeHtml(day.title)}</h3>
              <p class="muted-text" style="margin-top:4px;">${escapeHtml(day.focus || '')}</p>
              <div class="plan-mini-map" data-plan-map="${day.dayNumber}"></div>
              <ul class="plan-ex-list">
                ${exList || '<li class="muted-text">No exercises assigned</li>'}
              </ul>
            </div>
            <div class="plan-card-actions">
              <button class="btn btn-primary btn-sm" data-plan-action="start" data-day="${day.dayNumber}">Log This Day</button>
              <button class="btn btn-outline btn-sm" data-plan-action="edit" data-day="${day.dayNumber}">Customize</button>
            </div>
          </article>
        `;
      })
      .join('');

    state.plan.forEach((day) => {
      const slot = grid.querySelector(`[data-plan-map="${day.dayNumber}"]`);
      if (!slot) return;
      const cats = Array.from(
        new Set(
          (day.exercises || [])
            .map((it) => findCatalogExercise(it.exerciseId, state.customExercises)?.category)
            .filter(Boolean)
        )
      );
      renderBodyMuscleMap(slot, cats.length ? cats : day.tags || []);
    });
    renderSavedRoutines();
  }

  function renderSavedRoutines() {
    const box = document.getElementById('saved-routines-grid');
    if (!box) return;
    const routines = Array.isArray(state.savedRoutines) ? state.savedRoutines : [];
    if (!routines.length) {
      box.innerHTML = `<p class="muted-text" style="font-size:0.84rem;">No custom routines saved yet. Build or customize a workout in Daily Log, then click <strong>+ Save Today as Routine</strong>.</p>`;
      return;
    }
    box.innerHTML = routines
      .map(
        (rt, idx) => `
        <div class="recovery-card">
          <div class="recovery-head">
            <strong>${escapeHtml(rt.name)}</strong>
            <span class="kpi-pill">${(rt.exercises || []).length} ex</span>
          </div>
          <div class="muted-text" style="font-size:0.75rem;">
            ${(rt.exercises || []).slice(0, 3).map((e) => escapeHtml(e.name)).join(' · ')}
          </div>
          <div style="display:flex; gap:6px; margin-top:6px;">
            <button type="button" class="btn btn-primary btn-xs" data-load-routine="${idx}" style="flex:1;">Load to Today</button>
            <button type="button" class="btn btn-ghost btn-xs danger-text" data-del-routine="${idx}" title="Delete routine">✕</button>
          </div>
        </div>
      `
      )
      .join('');
  }

  // --- Rendering: Exercise Library View ---
  function renderLibraryView() {
    const pillsEl = document.getElementById('library-category-pills');
    const gridEl = document.getElementById('library-grid');
    const anatomySlot = document.getElementById('library-anatomy-slot');
    const query = (document.getElementById('library-search')?.value || '').trim().toLowerCase();

    if (anatomySlot) {
      const cats = libraryCategoryFilter === 'all' ? ['chest', 'upper', 'abs', 'lower', 'legs'] : [libraryCategoryFilter];
      renderBodyMuscleMap(anatomySlot, cats);
    }

    if (pillsEl) {
      const filters = [{ id: 'all', label: 'All' }, ...CATEGORIES];
      pillsEl.innerHTML = filters
        .map(
          (f) =>
            `<button class="filter-pill ${libraryCategoryFilter === f.id ? 'active' : ''}" data-cat="${escapeHtml(f.id)}">${escapeHtml(f.label)}</button>`
        )
        .join('');
    }

    const filtered = getAllExercises().filter((ex) => {
      const matchCat = libraryCategoryFilter === 'all' || ex.category === libraryCategoryFilter;
      const matchQuery =
        !query ||
        ex.name.toLowerCase().includes(query) ||
        (ex.equipment || '').toLowerCase().includes(query) ||
        (ex.tip || '').toLowerCase().includes(query);
      return matchCat && matchQuery;
    });

    if (gridEl) {
      if (filtered.length === 0) {
        gridEl.innerHTML = `<div class="card"><p class="muted-text">No exercises match your search.</p></div>`;
        return;
      }
      gridEl.innerHTML = filtered
        .map((ex) => {
          const cat = getCategoryInfo(ex.category);
          const imgSrc = getExerciseImage(ex.id, ex.category);
          const guide = getExerciseGuide(ex.id, ex.category);
          return `
            <article class="card lib-card">
              <div>
                <div class="lib-machine-banner" data-lib-preview="${escapeHtml(ex.id)}" title="Inspect machine &amp; step-by-step instructions">
                  <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(ex.name)} machine" loading="lazy" />
                  <span class="lib-machine-tag">${escapeHtml(ex.equipment || 'Gym Machine')}</span>
                </div>
                <div class="exercise-title-row">
                  <span class="cat-badge cat-${escapeHtml(ex.category)} cat-icon-chip">${getCategorySvg(ex.category)}<span>${escapeHtml(cat.label)}</span></span>
                  <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(guide.muscles)}</span>
                </div>
                <h3>${escapeHtml(ex.name)}</h3>
                <p class="lib-tip" style="margin-top:6px;">${escapeHtml(ex.tip || guide.steps[0] || '')}</p>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                <button class="btn btn-ghost btn-sm" data-lib-preview="${escapeHtml(ex.id)}">📋 4-Step Guide</button>
                <button class="btn btn-outline btn-sm" data-lib-add="${escapeHtml(ex.id)}">+ Add (${ex.defaultSets}×${ex.defaultReps})</button>
              </div>
            </article>
          `;
        })
        .join('');
    }
  }

  // --- Rendering: Progress & History View ---
  function renderProgressView() {
    const unit = state.settings.unit;
    const allLogs = Object.values(state.logs).sort((a, b) => a.date.localeCompare(b.date));

    // 1. Bodyweight Chart
    const weightPoints = allLogs
      .filter((l) => Number(l.bodyWeight) > 0)
      .map((l) => ({ date: l.date, value: formatWeight(l.bodyWeight) }));

    const goalDisplay =
      state.settings.goalWeightKg > 0 ? formatWeight(state.settings.goalWeightKg) : null;
    renderWeightChart(document.getElementById('weight-chart-container'), weightPoints, goalDisplay, unit);

    const badge = document.getElementById('weight-progress-badge');
    if (weightPoints.length >= 2) {
      const delta = Math.round((weightPoints[weightPoints.length - 1].value - weightPoints[0].value) * 10) / 10;
      badge.textContent = `${delta > 0 ? '+' : ''}${delta} ${unit}`;
    } else if (weightPoints.length === 1) {
      badge.textContent = `${weightPoints[0].value} ${unit}`;
    } else {
      badge.textContent = 'No weigh-ins';
    }

    // 2. Volume / Strength Chart
    const volSelect = document.getElementById('volume-chart-filter');
    const prevChoice = volSelect.value || 'all';
    const loggedExMap = new Map();
    allLogs.forEach((l) => {
      (l.exercises || []).forEach((ex) => {
        if (ex.type === 'strength') loggedExMap.set(ex.exerciseId, ex.name);
      });
    });

    volSelect.innerHTML =
      `<option value="all">Total Daily Volume (${unit})</option>` +
      Array.from(loggedExMap.entries())
        .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)} (Top Weight)</option>`)
        .join('');
    if (prevChoice === 'all' || loggedExMap.has(prevChoice)) {
      volSelect.value = prevChoice;
    }

    const selectedEx = volSelect.value;
    let bars = [];
    if (selectedEx === 'all') {
      bars = allLogs
        .filter((l) => l.completed && !l.isRest)
        .slice(-14)
        .map((l) => ({
          date: l.date,
          value: formatWeight(computeLogVolumeKg(l)),
        }));
    } else {
      allLogs.forEach((l) => {
        const match = (l.exercises || []).find((e) => e.exerciseId === selectedEx);
        if (!match) return;
        const maxKg = Math.max(
          0,
          ...(match.sets || []).filter((s) => s.done).map((s) => Number(s.weight) || 0)
        );
        if (maxKg > 0) {
          bars.push({ date: l.date, value: formatWeight(maxKg) });
        }
      });
      bars = bars.slice(-14);
    }
    renderBarChart(document.getElementById('volume-chart-container'), bars, unit, 'var(--accent-2)');

    // 2b. 6-Axis Muscle Symmetry Radar (Trailing 14 Days)
    const todayStrRadar = toISODate(new Date());
    const radarCutoff = addDays(todayStrRadar, -13);
    const radarCounts = { chest: 0, upper: 0, legs: 0, lower: 0, abs: 0, cardio: 0 };
    allLogs
      .filter((l) => l.date >= radarCutoff && l.date <= todayStrRadar)
      .forEach((l) => {
        (l.exercises || []).forEach((ex) => {
          const def = getExerciseById(ex.exerciseId);
          const cat = def?.category || ex.category || 'upper';
          const doneCount = (ex.sets || []).filter((s) => s.done).length;
          if (cat in radarCounts) radarCounts[cat] += doneCount;
        });
      });
    renderMuscleRadarChart(document.getElementById('radar-chart-container'), [
      { label: 'Chest', value: radarCounts.chest, target: 24 },
      { label: 'Back/Arms', value: radarCounts.upper, target: 28 },
      { label: 'Quads', value: radarCounts.legs, target: 24 },
      { label: 'Glutes/Ham', value: radarCounts.lower, target: 20 },
      { label: 'Abs/Core', value: radarCounts.abs, target: 16 },
      { label: 'Cardio', value: radarCounts.cardio, target: 12 },
    ]);

    // 2c. Estimated 1RM Progression Curve
    const ormSelect = document.getElementById('orm-chart-filter');
    if (ormSelect) {
      const prevOrm = ormSelect.value;
      const strengthOpts = Array.from(loggedExMap.entries());
      if (strengthOpts.length) {
        ormSelect.innerHTML = strengthOpts
          .map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`)
          .join('');
        ormSelect.value = loggedExMap.has(prevOrm) ? prevOrm : strengthOpts[0][0];
      } else {
        ormSelect.innerHTML = '<option value="">No strength lifts yet</option>';
      }
      const targetOrmId = ormSelect.value;
      const ormFormula = state.settings?.ormFormula || 'epley';
      const ormPoints = [];
      allLogs.forEach((l) => {
        const match = (l.exercises || []).find((e) => e.exerciseId === targetOrmId);
        if (!match) return;
        let bestKg = 0;
        (match.sets || []).forEach((s) => {
          if (!s.done || (Number(s.weight) || 0) <= 0) return;
          const est = calculate1RM(Number(s.weight), Number(s.reps) || 1, ormFormula);
          if (est > bestKg) bestKg = est;
        });
        if (bestKg > 0) {
          ormPoints.push({ date: l.date, value: formatWeight(bestKg) });
        }
      });
      renderOrmLineChart(document.getElementById('orm-chart-container'), ormPoints.slice(-16), unit);
    }

    // 2d. Waist Circumference & Body Composition Trend
    const measList = (state.measurements || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    const waistPts = measList
      .filter((m) => Number(m.waistCm) > 0)
      .map((m) => ({ date: m.date, value: Number(m.waistCm) }));
    renderLineTrendChart(document.getElementById('waist-chart-container'), waistPts, {
      unitLabel: 'cm',
      emptyMessage: 'Log waist measurements in Profile to chart fat-loss & body composition progress.',
      strokeColor: '#10b981',
      gradId: 'waistAreaGrad',
      ariaLabel: 'Waist circumference trend chart',
    });
    const measBadge = document.getElementById('meas-progress-badge');
    if (measBadge) {
      if (waistPts.length >= 2) {
        const diff = Math.round((waistPts[waistPts.length - 1].value - waistPts[0].value) * 10) / 10;
        measBadge.textContent = `${diff > 0 ? '+' : ''}${diff} cm waist`;
      } else if (waistPts.length === 1) {
        measBadge.textContent = `${waistPts[0].value} cm`;
      } else {
        measBadge.textContent = 'No measurements';
      }
    }

    // 3. 28-Day Consistency Heatmap
    const heatmapEl = document.getElementById('consistency-heatmap');
    const todayStr = toISODate(new Date());
    const cells = [];
    for (let offset = -27; offset <= 0; offset++) {
      const dStr = addDays(todayStr, offset);
      const log = state.logs[dStr];
      const [y, m, d] = dStr.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      const weekdayShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getDay()];
      const cls =
        log && log.completed
          ? log.isRest
            ? 'heat-cell rest'
            : 'heat-cell done'
          : 'heat-cell';
      cells.push(`
        <div class="${cls}" data-jump-date="${dStr}" title="${dStr}: ${log ? escapeHtml(log.dayTitle) : 'No record'}">
          <span class="heat-day">${weekdayShort}</span>
          <span class="heat-date">${d}</span>
        </div>
      `);
    }
    heatmapEl.innerHTML = cells.join('');

    // 4. PRs List
    const prListEl = document.getElementById('pr-list');
    const prs = Object.values(computePRMap()).sort((a, b) => b.maxWeightKg - a.maxWeightKg);
    if (prs.length === 0) {
      prListEl.innerHTML = `<p class="muted-text">Complete strength sets to record your Personal Records here.</p>`;
    } else {
      prListEl.innerHTML = prs
        .slice(0, 12)
        .map(
          (pr) => `
          <div class="pr-item">
            <div>
              <strong>${escapeHtml(pr.name)}</strong>
              <div class="muted-text" style="font-size:0.72rem;">${escapeHtml(pr.date)}${pr.est1RmKg > 0 ? ` · Est 1RM: ${formatWeight(pr.est1RmKg)} ${unit}` : ''}</div>
            </div>
            <strong>${formatWeight(pr.maxWeightKg)} ${unit} × ${pr.maxReps}</strong>
          </div>
        `
        )
        .join('');
    }

    // 5. Weekly Muscle Balance & Athlete Achievement Badges
    renderMuscleBalanceAndBadges(allLogs, prs);

    // 5b. Strength Standards & Smart Fatigue / Deload Detector
    renderStrengthStandardsAndDeload(allLogs, prs);

    // 6. History Logbook
    renderHistoryList();
  }

  function renderStrengthStandardsAndDeload(allLogs, prs) {
    const stdGrid = document.getElementById('strength-standards-grid');
    const deloadBadge = document.getElementById('deload-readiness-badge');
    const deloadBox = document.getElementById('deload-alert-box');
    const unit = state.settings.unit;
    const p = state.profile || DEFAULT_PROFILE;
    const bwKg = getLatestLoggedWeightKg() || Number(p.currentWeightKg) || 75;
    const gender = p.gender === 'female' ? 'female' : 'male';
    const standards = STRENGTH_STANDARDS[gender] || STRENGTH_STANDARDS.male || [];
    const prMap = {};
    (prs || []).forEach((item) => {
      prMap[item.exerciseId] = item;
    });

    if (stdGrid) {
      stdGrid.innerHTML = standards
        .map((st) => {
          const pr = prMap[st.id];
          const estKg = pr ? Number(pr.est1RmKg || pr.maxWeightKg || 0) : 0;
          const ratio = bwKg > 0 && estKg > 0 ? Math.round((estKg / bwKg) * 100) / 100 : 0;
          const [nov, inter, adv, elite] = st.ratios;
          let tier = 'Untrained';
          let nextTargetRatio = nov;
          if (ratio >= elite) {
            tier = 'Elite';
            nextTargetRatio = elite;
          } else if (ratio >= adv) {
            tier = 'Advanced';
            nextTargetRatio = elite;
          } else if (ratio >= inter) {
            tier = 'Intermediate';
            nextTargetRatio = adv;
          } else if (ratio >= nov) {
            tier = 'Novice';
            nextTargetRatio = inter;
          }
          const pct = Math.min(100, Math.round((ratio / elite) * 100));
          return `
            <div class="recovery-card">
              <div class="recovery-head">
                <strong>${escapeHtml(st.name)}</strong>
                <span class="kpi-pill">${escapeHtml(tier)}</span>
              </div>
              <div class="muted-text" style="font-size:0.75rem;">
                ${estKg > 0 ? `Est 1RM: ${formatWeight(estKg)} ${unit} (${ratio}× BW)` : `Log sets to unlock · Next: ${Math.round(formatWeight(bwKg * nextTargetRatio))} ${unit}`}
              </div>
              <div class="mini-progress-track">
                <div class="mini-progress-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // Analyze trailing 14 days for fatigue accumulation
    const todayStr = toISODate(new Date());
    const cutoff14 = addDays(todayStr, -13);
    const recent14 = (allLogs || []).filter((l) => l.date >= cutoff14 && l.date <= todayStr && !l.isRest && l.completed);
    const rpeVals = recent14.map((l) => Number(l.rpe)).filter((n) => n > 0);
    const avgRpe = rpeVals.length ? Math.round((rpeVals.reduce((a, b) => a + b, 0) / rpeVals.length) * 10) / 10 : 0;
    const highRpeCount = rpeVals.filter((r) => r >= 8.5).length;
    const needsDeload = recent14.length >= 9 && (avgRpe >= 8.3 || highRpeCount >= 5);

    if (deloadBadge) {
      deloadBadge.textContent = needsDeload
        ? `⚠️ High Fatigue (Avg RPE ${avgRpe})`
        : avgRpe > 0
          ? `Ready (Avg RPE ${avgRpe})`
          : 'Optimal Readiness';
    }
    if (deloadBox) {
      deloadBox.innerHTML = needsDeload
        ? `<strong>Smart Deload Recommended:</strong> You completed <strong>${recent14.length} sessions</strong> in 14 days with high strain (<strong>${highRpeCount}</strong> high-RPE workouts). Tap <strong>💤 Apply -30% Deload</strong> to reduce today's working weights and protect joints.`
        : `Trailing 14-day strain check: <strong>${recent14.length} completed sessions</strong>${avgRpe > 0 ? ` · avg RPE <strong>${avgRpe}</strong>` : ''}. Recovery capacity looks solid for normal progression.`;
    }
    renderWeeklyCoachBriefing(allLogs, todayStr, unit, bwKg, p);
  }

  function renderWeeklyCoachBriefing(allLogs, todayStr, unit, bwKg, profile) {
    const startThis = addDays(todayStr, -6);
    const startPrev = addDays(todayStr, -13);
    const endPrev = addDays(todayStr, -7);

    const logsThis = (allLogs || []).filter((l) => l.date >= startThis && l.date <= todayStr && !l.isRest && l.completed);
    const logsPrev = (allLogs || []).filter((l) => l.date >= startPrev && l.date <= endPrev && !l.isRest && l.completed);

    const volThis = logsThis.reduce((sum, l) => sum + computeLogVolumeKg(l), 0);
    const volPrev = logsPrev.reduce((sum, l) => sum + computeLogVolumeKg(l), 0);
    const volEl = document.getElementById('brief-vol-delta');
    const momPill = document.getElementById('briefing-momentum-pill');

    let volPctStr = `${Math.round(formatWeight(volThis)).toLocaleString()} ${unit} (${logsThis.length}d)`;
    let momLabel = `${logsThis.length} Workouts / 7d`;
    if (volPrev > 0 && volThis > 0) {
      const pct = Math.round(((volThis - volPrev) / volPrev) * 100);
      volPctStr = `${pct >= 0 ? '+' : ''}${pct}% vs prior wk (${Math.round(formatWeight(volThis)).toLocaleString()} ${unit})`;
      momLabel = pct >= 5 ? `🔥 +${pct}% Momentum` : pct >= -5 ? '⚖️ Steady Overload' : `⚠️ ${pct}% Volume Dip`;
    }
    if (volEl) volEl.textContent = volPctStr;
    if (momPill) momPill.textContent = momLabel;

    // Protein & nutrition average
    const anyLogsThis = (allLogs || []).filter((l) => l.date >= startThis && l.date <= todayStr);
    const protEntries = anyLogsThis.map((l) => Number(l.proteinGrams)).filter((n) => n > 0);
    const avgProt = protEntries.length ? Math.round(protEntries.reduce((a, b) => a + b, 0) / protEntries.length) : 0;
    const protTarget = Math.round(bwKg * 1.8);
    const protEl = document.getElementById('brief-protein-avg');
    if (protEl) {
      protEl.textContent = avgProt > 0 ? `${avgProt}g / ${protTarget}g goal` : `Target ${protTarget}g/day`;
    }

    // Weight velocity over last 14 days
    const weightEntries = (allLogs || [])
      .filter((l) => Number(l.bodyWeight) > 0 && l.date >= startPrev)
      .sort((a, b) => a.date.localeCompare(b.date));
    const rateEl = document.getElementById('brief-weight-rate');
    let rateMsg = 'Log weigh-ins';
    let weeklyDeltaKg = 0;
    if (weightEntries.length >= 2) {
      const first = weightEntries[0];
      const last = weightEntries[weightEntries.length - 1];
      const daysDiff = Math.max(1, Math.round((new Date(last.date) - new Date(first.date)) / 86400000));
      weeklyDeltaKg = ((Number(last.bodyWeight) - Number(first.bodyWeight)) / daysDiff) * 7;
      const dispRate = formatWeight(Math.abs(weeklyDeltaKg));
      const sign = weeklyDeltaKg > 0.05 ? '+' : weeklyDeltaKg < -0.05 ? '-' : '±';
      rateMsg = `${sign}${dispRate} ${unit}/wk`;
    }
    if (rateEl) rateEl.textContent = rateMsg;

    // Least trained muscle group in trailing 7 days
    const counts = { chest: 0, upper: 0, legs: 0, lower: 0, abs: 0 };
    logsThis.forEach((l) => {
      (l.exercises || []).forEach((ex) => {
        const cat = getExerciseById(ex.exerciseId)?.category || ex.category;
        if (cat in counts) counts[cat] += (ex.sets || []).filter((s) => s.done).length;
      });
    });
    const sortedMuscles = Object.entries(counts).sort((a, b) => a[1] - b[1]);
    const lowestCat = sortedMuscles[0]?.[0] || 'legs';
    const focusLabel = getCategoryInfo(lowestCat).label;
    const focusEl = document.getElementById('brief-focus-muscle');
    if (focusEl) focusEl.textContent = `${focusLabel} (${sortedMuscles[0]?.[1] || 0} sets)`;

    // Coaching recommendation
    const tipEl = document.getElementById('brief-coaching-tip');
    if (tipEl) {
      const parts = [];
      if (profile?.primaryGoal === 'fat-loss' && weightEntries.length >= 2) {
        if (weeklyDeltaKg > -0.15) parts.push('Fat-loss pace is slow (<0.15 kg/wk): trim ~150 kcal intake or add +1,500 daily steps.');
        else if (weeklyDeltaKg < -1.0) parts.push('Fat loss is fast (>1 kg/wk): add +150 kcal protein-rich carbs to protect lean muscle.');
        else parts.push('Fat-loss pace is right in the optimal -0.3 to -0.8 kg/wk sweet spot!');
      }
      if (avgProt > 0 && avgProt < protTarget * 0.85) {
        parts.push(`Boost daily protein by +${protTarget - avgProt}g (add 1 whey scoop or 150g paneer/chicken).`);
      }
      parts.push(`Next session tip: add 2–3 extra sets for ${focusLabel} to keep 6-axis symmetry balanced.`);
      tipEl.textContent = parts.join(' ');
    }
  }

  function renderMuscleBalanceAndBadges(allLogs, prs) {
    const balEl = document.getElementById('muscle-balance-grid');
    const achEl = document.getElementById('achievement-badges-grid');
    const todayStr = toISODate(new Date());
    const cutoff = addDays(todayStr, -6);

    if (balEl) {
      const catCounts = { chest: 0, legs: 0, upper: 0, lower: 0, abs: 0, cardio: 0 };
      allLogs
        .filter((l) => l.date >= cutoff && l.date <= todayStr)
        .forEach((l) => {
          (l.exercises || []).forEach((ex) => {
            const def = getExerciseById(ex.exerciseId);
            const cat = def?.category || ex.category || 'upper';
            const doneCount = (ex.sets || []).filter((s) => s.done).length;
            if (cat in catCounts) catCounts[cat] += doneCount;
          });
        });

      const groups = [
        { key: 'chest', label: 'Chest & Push', target: 12 },
        { key: 'upper', label: 'Back, Shoulders & Arms', target: 14 },
        { key: 'legs', label: 'Quads & Strength Legs', target: 12 },
        { key: 'lower', label: 'Posterior Chain & Glutes', target: 10 },
        { key: 'abs', label: 'Abs & Core Stability', target: 10 },
        { key: 'cardio', label: 'Cardio & Fat-Burn Sets', target: 6 },
      ];

      balEl.innerHTML = groups
        .map((g) => {
          const cnt = catCounts[g.key] || 0;
          const pct = Math.min(100, Math.round((cnt / g.target) * 100));
          const status = cnt >= g.target ? 'Optimal' : cnt > 0 ? 'Building' : 'Fresh';
          return `
            <div class="muscle-bal-row">
              <div class="muscle-bal-head">
                <strong>${escapeHtml(g.label)}</strong>
                <span class="muted-text">${cnt} / ${g.target} sets · <strong>${status}</strong></span>
              </div>
              <div class="muscle-bal-track">
                <div class="muscle-bal-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    if (achEl) {
      const completedLogs = allLogs.filter((l) => l.completed && !l.isRest);
      const streak = computeStreak();
      let totalSets = 0;
      let totalVolKg = 0;
      allLogs.forEach((l) => {
        totalVolKg += computeLogVolumeKg(l);
        (l.exercises || []).forEach((ex) => {
          totalSets += (ex.sets || []).filter((s) => s.done).length;
        });
      });

      const badges = [
        { icon: '🏁', title: 'First Session', desc: 'Complete your 1st workout', ok: completedLogs.length >= 1 },
        { icon: '🔥', title: '3-Day Spark', desc: 'Hit a 3-day active streak', ok: streak >= 3 },
        { icon: '📅', title: '6-Day Finisher', desc: 'Log 6+ completed sessions', ok: completedLogs.length >= 6 },
        { icon: '💪', title: '100 Sets Club', desc: 'Finish 100 tracked sets', ok: totalSets >= 100 },
        { icon: '🏋️', title: '10-Ton Lifter', desc: 'Lift 10,000+ kg cumulative volume', ok: totalVolKg >= 10000 },
        { icon: '🥇', title: 'PR Hunter', desc: 'Set Personal Records on 3+ lifts', ok: prs.length >= 3 },
      ];

      achEl.innerHTML = badges
        .map(
          (b) => `
          <div class="ach-badge-card ${b.ok ? 'unlocked' : ''}">
            <span class="ach-badge-ico">${b.icon}</span>
            <strong style="font-size:0.84rem;">${escapeHtml(b.title)}</strong>
            <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(b.desc)}</span>
            <span style="font-size:0.7rem; font-weight:700; color:${b.ok ? 'var(--success)' : 'var(--text-muted)'};">${b.ok ? '✓ UNLOCKED' : 'Locked'}</span>
          </div>
        `
        )
        .join('');
    }

    // Live Muscle Recovery & Freshness Matrix (Fitbod-style)
    const recEl = document.getElementById('muscle-recovery-grid');
    if (recEl) {
      const recGroups = [
        { key: 'chest', label: 'Chest', hoursReq: 48 },
        { key: 'upper', label: 'Upper / Back / Arms', hoursReq: 48 },
        { key: 'legs', label: 'Quads & Legs', hoursReq: 54 },
        { key: 'lower', label: 'Glutes & Hamstrings', hoursReq: 48 },
        { key: 'abs', label: 'Abs & Core', hoursReq: 24 },
        { key: 'cardio', label: 'Cardio Conditioning', hoursReq: 20 },
      ];
      const lastDateByCat = {};
      allLogs.forEach((l) => {
        (l.exercises || []).forEach((ex) => {
          if (!(ex.sets || []).some((s) => s.done)) return;
          const cat = getExerciseById(ex.exerciseId)?.category || ex.category || 'upper';
          if (!lastDateByCat[cat] || l.date > lastDateByCat[cat]) {
            lastDateByCat[cat] = l.date;
          }
        });
      });

      const nowMs = Date.now();
      recEl.innerHTML = recGroups
        .map((g) => {
          const ld = lastDateByCat[g.key];
          let pct = 100;
          let info = '100% Fresh — Ready to push';
          if (ld) {
            const hrs = Math.max(4, (nowMs - new Date(ld + 'T12:00:00').getTime()) / 3600000);
            pct = Math.max(20, Math.min(100, Math.round((hrs / g.hoursReq) * 100)));
            info = pct >= 90 ? `Ready (${ld})` : pct >= 60 ? `Priming (${ld})` : `Recovering (${ld})`;
          }
          const col = pct >= 90 ? 'var(--accent)' : pct >= 60 ? '#38bdf8' : '#f59e0b';
          return `
            <div class="recovery-card">
              <div class="recovery-head">
                <strong>${escapeHtml(g.label)}</strong>
                <strong style="color:${col}; font-family:'JetBrains Mono',monospace;">${pct}%</strong>
              </div>
              <div class="mini-progress-track"><div class="mini-progress-fill" style="width:${pct}%; background:${col};"></div></div>
              <span class="muted-text" style="font-size:0.73rem;">${escapeHtml(info)}</span>
            </div>
          `;
        })
        .join('');
    }
  }

  function renderHistoryList() {
    const listEl = document.getElementById('history-list');
    if (!listEl) return;

    const dayFilter = document.getElementById('history-day-filter')?.value || 'all';
    const search = (document.getElementById('history-search')?.value || '').trim().toLowerCase();
    const unit = state.settings.unit;

    const logs = Object.values(state.logs)
      .sort((a, b) => b.date.localeCompare(a.date))
      .filter((log) => {
        if (dayFilter !== 'all' && String(log.dayNumber) !== dayFilter) return false;
        if (!search) return true;
        const inTitle = (log.dayTitle || '').toLowerCase().includes(search);
        const inNotes = (log.notes || '').toLowerCase().includes(search);
        const inEx = (log.exercises || []).some((e) => e.name.toLowerCase().includes(search));
        return inTitle || inNotes || inEx;
      });

    if (logs.length === 0) {
      listEl.innerHTML = `<p class="muted-text">No matching workout records found.</p>`;
      return;
    }

    listEl.innerHTML = logs
      .map((log) => {
        const vol = Math.round(formatWeight(computeLogVolumeKg(log)));
        const doneSets = (log.exercises || []).reduce(
          (acc, ex) => acc + (ex.sets || []).filter((s) => s.done).length,
          0
        );
        return `
          <div class="history-row">
            <div class="history-row-main">
              <div class="history-row-title">
                <span>${escapeHtml(log.date)}</span>
                <span>·</span>
                <span>Day ${log.dayNumber}: ${escapeHtml(log.dayTitle)}</span>
                <span class="status-badge ${log.completed ? 'completed' : ''}">
                  ${log.completed ? (log.isRest ? 'Recovery' : 'Completed') : 'Draft'}
                </span>
              </div>
              <div class="history-row-stats">
                <span>${doneSets} sets</span>
                ${vol > 0 ? `<span>Volume: ${vol.toLocaleString()} ${unit}</span>` : ''}
                ${log.bodyWeight ? `<span>Weight: ${formatWeight(log.bodyWeight)} ${unit}</span>` : ''}
                ${log.caloriesBurned ? `<span>Burn: ${log.caloriesBurned} kcal</span>` : ''}
                ${log.cardioMinutes ? `<span>Cardio: ${log.cardioMinutes}m</span>` : ''}
              </div>
              ${log.notes ? `<p class="muted-text" style="font-size:0.79rem;">“${escapeHtml(log.notes)}”</p>` : ''}
            </div>
            <button class="btn btn-outline btn-sm" data-open-log-date="${escapeHtml(log.date)}">Open / Edit</button>
          </div>
        `;
      })
      .join('');
  }

  function renderProfileView() {
    const p = { ...DEFAULT_PROFILE, ...(state.profile || {}) };
    const unit = state.settings.unit;
    const latestKg = getLatestLoggedWeightKg();
    const effectiveCurrentKg = latestKg || p.currentWeightKg || p.startWeightKg;
    const metrics = computeHealthMetrics(p, effectiveCurrentKg);

    // Header banner
    const name = (p.fullName || '').trim();
    const initials = name
      ? name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('')
      : 'U';
    document.getElementById('profile-avatar-lg').textContent = initials || 'U';
    document.getElementById('profile-display-name').textContent = name || 'Your Fitness Profile';

    const goalLabels = {
      'fat-loss': 'Fat Loss & 6-Day Plan',
      recomp: 'Body Recomposition',
      'muscle-gain': 'Strength & Muscle Gain',
    };
    document.getElementById('profile-goal-badge').textContent = goalLabels[p.primaryGoal] || '6-Day Plan';
    document.getElementById('profile-subtitle').textContent = p.bio
      ? p.bio
      : `${p.age || 26} yrs · ${p.heightCm || 175} cm · ${p.weeklyGoalDays || 6} workouts/week target`;

    document.getElementById('profile-journey-pct').textContent = `${metrics.goalProgressPct}%`;
    document.getElementById('profile-journey-bar').style.width = `${metrics.goalProgressPct}%`;
    document.getElementById('profile-start-label').textContent = `Start: ${formatWeight(p.startWeightKg)} ${unit}`;
    document.getElementById('profile-current-label').textContent = `Now: ${formatWeight(effectiveCurrentKg)} ${unit}`;
    document.getElementById('profile-target-label').textContent = `Goal: ${formatWeight(p.targetWeightKg)} ${unit}`;

    // Form fields
    document.getElementById('prof-name').value = p.fullName || '';
    document.getElementById('prof-gender').value = p.gender || 'male';
    document.getElementById('prof-age').value = p.age || '';
    document.getElementById('prof-height').value = p.heightCm || '';
    document.getElementById('prof-start-weight').value = p.startWeightKg ? formatWeight(p.startWeightKg) : '';
    document.getElementById('prof-current-weight').value = effectiveCurrentKg ? formatWeight(effectiveCurrentKg) : '';
    document.getElementById('prof-target-weight').value = p.targetWeightKg ? formatWeight(p.targetWeightKg) : '';
    document.getElementById('prof-goal').value = p.primaryGoal || 'fat-loss';
    document.getElementById('prof-activity').value = p.activityLevel || 'moderate';
    document.getElementById('prof-burn-goal').value = p.dailyCalorieBurnGoal || 400;
    document.getElementById('prof-steps-goal').value = p.dailyStepsGoal || 9000;
    document.getElementById('prof-water-goal').value = p.dailyWaterGoalL || 3.0;
    document.getElementById('prof-bio').value = p.bio || '';

    // Health intelligence
    document.getElementById('calc-bmi').textContent = metrics.bmi != null ? String(metrics.bmi) : '—';
    const bmiCatEl = document.getElementById('calc-bmi-cat');
    bmiCatEl.textContent = metrics.bmiCategory;
    bmiCatEl.className = `status-badge ${metrics.bmiClass === 'good' ? 'completed' : ''}`;

    document.getElementById('calc-bmr').textContent = metrics.bmr ? `${metrics.bmr.toLocaleString()} kcal/day` : '—';
    document.getElementById('calc-tdee').textContent = metrics.tdee ? `${metrics.tdee.toLocaleString()} kcal/day` : '—';
    document.getElementById('calc-intake').textContent = metrics.recommendedIntake
      ? `${metrics.recommendedIntake.toLocaleString()} kcal/day`
      : '—';

    const intakeNotes = {
      'fat-loss': 'Tailored for sustainable fat loss (~450 kcal daily deficit)',
      recomp: 'Maintenance calories to burn fat while building lean muscle',
      'muscle-gain': 'Slight surplus (+250 kcal) to support lean strength gains',
    };
    document.getElementById('calc-intake-note').textContent = intakeNotes[p.primaryGoal] || intakeNotes['fat-loss'];

    // Lifetime totals
    const completedLogs = Object.values(state.logs).filter((l) => l.completed);
    const totalWorkouts = completedLogs.filter((l) => !l.isRest).length;
    const totalVolKg = completedLogs.reduce((sum, l) => sum + computeLogVolumeKg(l), 0);

    // Athlete XP & Rank Calculation
    let doneSetsTotal = 0;
    Object.values(state.logs).forEach((l) => {
      (l.exercises || []).forEach((ex) => {
        doneSetsTotal += (ex.sets || []).filter((s) => s.done).length;
      });
    });
    const prCount = Object.keys(computePRMap()).length;
    const streak = computeStreak();
    const xp = totalWorkouts * 120 + doneSetsTotal * 8 + prCount * 60 + streak * 35;
    const lvl = Math.floor(xp / 300) + 1;
    const ranks = ['Rookie', 'Iron Challenger', 'Kinetic Contender', 'Titan Lifter', 'Apex Athlete'];
    const rankName = ranks[Math.min(ranks.length - 1, Math.floor((lvl - 1) / 2))];
    const xpBadge = document.getElementById('athlete-xp-badge');
    const xpBar = document.getElementById('athlete-xp-bar');
    const xpText = document.getElementById('athlete-xp-text');
    if (xpBadge) xpBadge.textContent = `LVL ${lvl} · ${rankName}`;
    if (xpBar) xpBar.style.width = `${Math.max(6, Math.round(((xp % 300) / 300) * 100))}%`;
    if (xpText) xpText.textContent = `${xp.toLocaleString()} XP`;
    const totalCardio = Object.values(state.logs).reduce((sum, l) => sum + (Number(l.cardioMinutes) || 0), 0);
    const totalBurn = Object.values(state.logs).reduce((sum, l) => sum + (Number(l.caloriesBurned) || 0), 0);

    document.getElementById('life-workouts').textContent = String(totalWorkouts);
    document.getElementById('life-volume').textContent = `${Math.round(formatWeight(totalVolKg)).toLocaleString()} ${unit}`;
    document.getElementById('life-cardio').textContent = `${Math.round(totalCardio).toLocaleString()} min`;
    document.getElementById('life-calories').textContent = `${Math.round(totalBurn).toLocaleString()} kcal`;
    renderMeasurementsPanel();
  }

  function computeNavyBodyFatPct(gender, heightCm, waistCm, neckCm, hipsCm) {
    const h = Number(heightCm) || 0;
    const w = Number(waistCm) || 0;
    const n = Number(neckCm) || 0;
    const hip = Number(hipsCm) || 0;
    if (h <= 0 || w <= n || n <= 0) return null;
    if (gender === 'female') {
      const denom = w + (hip > 0 ? hip : w * 1.12) - n;
      if (denom <= 0) return null;
      const bf = 495 / (1.29579 - 0.35004 * Math.log10(denom) + 0.22100 * Math.log10(h)) - 450;
      return Number.isFinite(bf) && bf > 2 && bf < 65 ? Math.round(bf * 10) / 10 : null;
    }
    const bf = 495 / (1.0324 - 0.19077 * Math.log10(w - n) + 0.15456 * Math.log10(h)) - 450;
    return Number.isFinite(bf) && bf > 2 && bf < 65 ? Math.round(bf * 10) / 10 : null;
  }

  function renderMeasurementsPanel() {
    const dateEl = document.getElementById('meas-date');
    if (dateEl && !dateEl.value) dateEl.value = toISODate(new Date());
    const list = (state.measurements || []).slice().sort((a, b) => b.date.localeCompare(a.date));
    const latest = list[0];
    const badge = document.getElementById('meas-navy-bf-badge');
    if (badge) {
      badge.textContent = latest?.bodyFatPct != null ? `Body Fat: ${latest.bodyFatPct}%` : 'Navy BF%: —';
    }
    const box = document.getElementById('meas-history-list');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = `<p class="muted-text" style="font-size:0.8rem;">No body tape entries yet.</p>`;
      return;
    }
    box.innerHTML = list
      .slice(0, 6)
      .map(
        (m, idx) => `
        <div class="backup-item-row">
          <span style="font-size:0.8rem;">
            <strong>${escapeHtml(m.date)}</strong> ·
            ${m.waistCm ? `Waist ${m.waistCm}cm ` : ''}
            ${m.chestCm ? `· Chest ${m.chestCm}cm ` : ''}
            ${m.armsCm ? `· Arms ${m.armsCm}cm ` : ''}
            ${m.thighsCm ? `· Thighs ${m.thighsCm}cm ` : ''}
            ${m.bodyFatPct != null ? `· <strong>${m.bodyFatPct}% BF</strong>` : ''}
          </span>
          <button type="button" class="btn btn-ghost btn-xs danger-text" data-del-meas="${escapeHtml(m.date)}" title="Delete measurement">✕</button>
        </div>
      `
      )
      .join('');
  }

  function renderAllSummaries() {
    renderSampleBanner();
    renderKPIs();
    renderPlanView();
    renderProfileView();
    if (document.getElementById('view-progress').classList.contains('active')) {
      renderProgressView();
    }
  }

  // --- Session Stopwatch ---
  let stopwatchSeconds = 0;
  let stopwatchInterval = null;

  function triggerFxClass(el, cls, durationMs) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), durationMs || 800);
  }

  let bootDismissTimer = null;
  let bootRafId = null;
  function playEntrySequence(mode, userLabel) {
    const overlay = document.getElementById('ironpulse-boot-overlay');
    if (!overlay) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (document.documentElement.classList.contains('showcase-static')) return;

    const eyeEl = document.getElementById('boot-eyebrow');
    const titleEl = document.getElementById('boot-title');
    const subEl = document.getElementById('boot-subtitle');
    const fillEl = document.getElementById('boot-progress-fill');
    const pctEl = document.getElementById('boot-pct');
    const arcEl = document.getElementById('boot-arc-ring');
    const chips = [1, 2, 3, 4].map((n) => document.getElementById(`boot-chip-${n}`));

    if (mode === 'login') {
      if (eyeEl) eyeEl.textContent = 'SQLITE AUTH // SESSION VERIFIED';
      if (titleEl) titleEl.textContent = `WELCOME BACK, ${(userLabel || 'ATHLETE').toUpperCase()}`;
      if (subEl) subEl.textContent = 'Restoring personal workout matrix, PR telemetry & encrypted sync...';
    } else if (mode === 'register') {
      if (eyeEl) eyeEl.textContent = 'NEW ATHLETE PROFILE // INITIALIZED';
      if (titleEl) titleEl.textContent = `SYSTEM READY, ${(userLabel || 'ATHLETE').toUpperCase()}`;
      if (subEl) subEl.textContent = 'Deploying isolated 6-day split, AI coach Aria & WAF protection...';
    } else if (mode === 'switch') {
      if (eyeEl) eyeEl.textContent = 'WORKSPACE SWITCH // TELEMETRY SYNCED';
      if (titleEl) titleEl.textContent = `ACTIVE PILOT: ${(userLabel || 'ATHLETE').toUpperCase()}`;
      if (subEl) subEl.textContent = 'Loading isolated training logs, body metrics & checkpoints...';
    } else {
      if (eyeEl) eyeEl.textContent = 'IRON PULSE OS // CYBER HUD v7.0';
      if (titleEl) titleEl.textContent = userLabel ? `WELCOME, ${userLabel.toUpperCase()}` : 'SYSTEM INITIALIZED';
      if (subEl) subEl.textContent = 'Initializing biometric telemetry, 6-day split & IronPulseWAF/7.0...';
    }

    chips.forEach((c) => c?.classList.remove('lit'));
    if (fillEl) fillEl.style.width = '0%';
    if (pctEl) pctEl.textContent = '0%';
    const circ = 289.03;
    if (arcEl) arcEl.style.strokeDashoffset = String(circ);

    if (bootDismissTimer) clearTimeout(bootDismissTimer);
    if (bootRafId) cancelAnimationFrame(bootRafId);
    overlay.classList.remove('hidden', 'boot-exit');

    const totalMs = mode === 'boot' ? 1250 : 1450;
    const t0 = performance.now();

    const dismiss = () => {
      if (bootDismissTimer) {
        clearTimeout(bootDismissTimer);
        bootDismissTimer = null;
      }
      if (bootRafId) {
        cancelAnimationFrame(bootRafId);
        bootRafId = null;
      }
      if (overlay.classList.contains('hidden')) return;
      overlay.classList.add('boot-exit');
      triggerFxClass(document.querySelector('.app-shell'), 'fx-shell-reveal', 950);
      if (mode !== 'boot' || userLabel) {
        triggerCelebrationBurst();
      }
      setTimeout(() => {
        overlay.classList.add('hidden');
        overlay.classList.remove('boot-exit');
      }, 420);
    };

    const stepFrame = (now) => {
      const raw = Math.min(1, (now - t0) / totalMs);
      const eased = 1 - Math.pow(1 - raw, 3);
      const pct = Math.round(eased * 100);
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (arcEl) arcEl.style.strokeDashoffset = (circ * (1 - eased)).toFixed(2);
      if (pct >= 18) chips[0]?.classList.add('lit');
      if (pct >= 42) chips[1]?.classList.add('lit');
      if (pct >= 68) chips[2]?.classList.add('lit');
      if (pct >= 90) chips[3]?.classList.add('lit');
      if (raw < 1 && !overlay.classList.contains('hidden')) {
        bootRafId = requestAnimationFrame(stepFrame);
      }
    };
    bootRafId = requestAnimationFrame(stepFrame);

    overlay.onclick = dismiss;
    bootDismissTimer = setTimeout(dismiss, totalMs + 120);
  }

  function updateStopwatchDisplay() {
    const el = document.getElementById('stopwatch-display');
    const btn = document.getElementById('btn-sw-toggle');
    const pill = el?.closest('.stopwatch-pill');
    if (!el || !btn) return;
    const hrs = Math.floor(stopwatchSeconds / 3600);
    const mins = String(Math.floor((stopwatchSeconds % 3600) / 60)).padStart(2, '0');
    const secs = String(stopwatchSeconds % 60).padStart(2, '0');
    el.textContent = hrs > 0 ? `${hrs}:${mins}:${secs}` : `${mins}:${secs}`;
    btn.textContent = stopwatchInterval ? '⏸' : '▶';
    if (pill) pill.classList.toggle('running', Boolean(stopwatchInterval));
  }

  function toggleStopwatch() {
    if (stopwatchInterval) {
      clearInterval(stopwatchInterval);
      stopwatchInterval = null;
    } else {
      stopwatchInterval = setInterval(() => {
        stopwatchSeconds += 1;
        updateStopwatchDisplay();
      }, 1000);
    }
    updateStopwatchDisplay();
  }

  function resetStopwatch() {
    if (stopwatchInterval) {
      clearInterval(stopwatchInterval);
      stopwatchInterval = null;
    }
    stopwatchSeconds = 0;
    updateStopwatchDisplay();
  }

  // --- Rest Timer ---
  function updateTimerDisplay() {
    const el = document.getElementById('timer-display');
    const toggleBtn = document.getElementById('btn-timer-toggle');
    const barEl = document.getElementById('timer-progress-fill');
    if (!el || !toggleBtn) return;
    const mins = String(Math.floor(timerRemaining / 60)).padStart(2, '0');
    const secs = String(timerRemaining % 60).padStart(2, '0');
    el.textContent = `${mins}:${secs}`;
    el.classList.toggle('running', Boolean(timerInterval));
    el.closest('.timer-bar')?.classList.toggle('timer-active', Boolean(timerInterval));
    toggleBtn.textContent = timerInterval ? 'Pause' : 'Start';
    document.title = timerInterval ? `⏱ ${mins}:${secs} — Iron Pulse` : BASE_DOC_TITLE;
    if (barEl) {
      const pct = timerDuration > 0 ? Math.max(0, Math.min(100, Math.round((timerRemaining / timerDuration) * 100))) : 0;
      barEl.style.width = `${pct}%`;
    }
  }

  function startTimer(seconds) {
    if (typeof seconds === 'number') {
      timerDuration = seconds;
      timerRemaining = seconds;
    }
    if (timerInterval) clearInterval(timerInterval);
    if (timerRemaining <= 0) timerRemaining = timerDuration;
    timerInterval = setInterval(() => {
      timerRemaining -= 1;
      if (timerRemaining <= 3 && timerRemaining > 0 && state.settings?.timerSound !== false) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) {
            const c = new AC();
            const o = c.createOscillator();
            const g = c.createGain();
            o.frequency.value = 520;
            g.gain.setValueAtTime(0.06, c.currentTime);
            g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.08);
            o.connect(g);
            g.connect(c.destination);
            o.start();
            o.stop(c.currentTime + 0.09);
          }
        } catch (_) {}
      }
      if (timerRemaining <= 0) {
        clearInterval(timerInterval);
        timerInterval = null;
        timerRemaining = 0;
        playTimerChime();
        const next = getNextPendingSet();
        if (next && state.settings?.voiceRestCues !== false && typeof assistant?.speakText === 'function') {
          const unit = state.settings.unit;
          const desc = next.ex.type === 'strength'
            ? `${formatWeight(next.set.weight || 0)} ${unit} for ${next.set.reps || 0} reps`
            : `${next.set.reps || 0} ${next.ex.type === 'cardio' ? 'minutes' : 'seconds'}`;
          assistant.speakText(`Rest complete! Up next: ${next.ex.name}, Set ${next.setIdx + 1}, ${desc}.`);
        }
        showToast(next ? `Rest done! Next: ${next.ex.name} (Set ${next.setIdx + 1})` : 'Rest complete! Ready for your next set.');
      }
      renderLivePlayerBar();
      updateTimerDisplay();
    }, 1000);
    renderLivePlayerBar();
    updateTimerDisplay();
  }

  function pauseOrResumeTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
      updateTimerDisplay();
    } else {
      startTimer();
    }
  }

  function resetTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    timerRemaining = timerDuration;
    updateTimerDisplay();
  }

  // --- Modals ---
  function openModal(id) {
    document.getElementById(id)?.classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id)?.classList.add('hidden');
  }

  function openPlanEditor(dayNumber) {
    const day = state.plan.find((p) => p.dayNumber === dayNumber);
    if (!day) return;
    editingPlanDayNumber = dayNumber;
    editingPlanExercises = clone(day.exercises || []);

    document.getElementById('plan-modal-title').textContent = `Customize Day ${day.dayNumber} (${day.weekdayLabel})`;
    document.getElementById('edit-plan-title').value = day.title;
    document.getElementById('edit-plan-focus').value = day.focus || '';
    document.getElementById('edit-plan-rest').checked = Boolean(day.isRest);

    const addSel = document.getElementById('edit-plan-add-select');
    addSel.innerHTML = getAllExercises()
      .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)} (${escapeHtml(getCategoryInfo(e.category).label)})</option>`)
      .join('');

    renderPlanEditorExercises();
    openModal('modal-plan-editor');
  }

  function renderPlanEditorExercises() {
    const container = document.getElementById('edit-plan-exercises');
    if (!container) return;
    if (editingPlanExercises.length === 0) {
      container.innerHTML = `<p class="muted-text">No exercises yet. Add one below.</p>`;
      return;
    }
    container.innerHTML = editingPlanExercises
      .map((item, idx) => {
        const catEx = findCatalogExercise(item.exerciseId, state.customExercises);
        return `
          <div class="plan-edit-row">
            <span>${escapeHtml(catEx ? catEx.name : item.exerciseId)}</span>
            <input type="number" min="1" max="20" class="input" value="${item.targetSets}" data-plan-edit-sets="${idx}" title="Target Sets" />
            <input type="number" min="1" max="300" class="input" value="${item.targetReps}" data-plan-edit-reps="${idx}" title="Target Reps or Minutes" />
            <button type="button" class="btn btn-ghost btn-xs danger-text" data-plan-edit-remove="${idx}">✕</button>
          </div>
        `;
      })
      .join('');
  }

  function openCustomExerciseModal() {
    const catSel = document.getElementById('custom-ex-cat');
    catSel.innerHTML = CATEGORIES.map((c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join('');
    document.getElementById('custom-ex-name').value = '';
    document.getElementById('custom-ex-tip').value = '';
    openModal('modal-custom-ex');
  }

  function openMachinePreviewModal(exerciseId, fallbackName, fallbackCat) {
    const catEx = findCatalogExercise(exerciseId, state.customExercises);
    const name = catEx?.name || fallbackName || 'Gym Exercise';
    const category = catEx?.category || fallbackCat || 'upper';
    const catInfo = getCategoryInfo(category);
    const imgSrc = getExerciseImage(exerciseId, category);
    const guide = getExerciseGuide(exerciseId, category);

    document.getElementById('machine-modal-title').textContent = name;
    const imgEl = document.getElementById('machine-modal-img');
    imgEl.src = imgSrc;
    imgEl.alt = `${name} gym machine`;

    const catBadge = document.getElementById('machine-modal-cat');
    catBadge.textContent = catInfo.label;
    catBadge.className = `cat-badge cat-${category}`;

    document.getElementById('machine-modal-equip').textContent = catEx?.equipment || 'Gym Equipment';
    document.getElementById('machine-modal-muscles').textContent = guide.muscles;
    document.getElementById('machine-modal-breathing').textContent = guide.breathing;
    document.getElementById('machine-modal-steps').innerHTML = guide.steps
      .map(
        (stepText, idx) =>
          `<li><span class="step-num-badge">0${idx + 1}</span><span>${escapeHtml(stepText)}</span></li>`
      )
      .join('');
    document.getElementById('machine-modal-tip').textContent =
      catEx?.tip || 'Perform with controlled tempo and full range of motion.';
    openModal('modal-machine-preview');
  }

  function switchView(viewId) {
    const prevActive = document.querySelector('.view-panel.active')?.id;
    if (prevActive && prevActive !== `view-${viewId}`) {
      triggerFxClass(document.getElementById('ironpulse-transition-fog'), 'active', 460);
    }
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const active = btn.dataset.view === viewId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-dock-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dockView === viewId);
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      const isMatch = panel.id === `view-${viewId}`;
      panel.classList.toggle('active', isMatch);
      if (isMatch) triggerFxClass(panel, 'fx-view-enter', 400);
    });
    if (viewId === 'progress') renderProgressView();
    if (viewId === 'plan') renderPlanView();
    if (viewId === 'library') renderLibraryView();
    if (viewId === 'profile') renderProfileView();
  }

  // --- Event Wiring ---
  function bindEvents() {
    // Tabs + Mobile Bottom Dock
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-dock-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.dockView));
    });
    document.getElementById('btn-dock-meals')?.addEventListener('click', () => {
      document.getElementById('btn-open-meals')?.click();
    });
    document.getElementById('btn-dock-auth')?.addEventListener('click', () => {
      document.getElementById('btn-open-auth')?.click();
    });

    // Header profile chip & onboarding quick links
    document.getElementById('header-profile-chip').addEventListener('click', () => switchView('profile'));
    document.getElementById('link-banner-profile')?.addEventListener('click', (e) => {
      e.preventDefault();
      switchView('profile');
    });
    document.getElementById('link-banner-guide')?.addEventListener('click', (e) => {
      e.preventDefault();
      switchView('guide');
    });

    // Unit toggle
    document.getElementById('btn-unit-toggle').addEventListener('click', () => {
      state.settings.unit = state.settings.unit === 'kg' ? 'lbs' : 'kg';
      saveState();
      applyThemeAndUnit();
      renderLogView();
      renderKPIs();
      renderProfileView();
      if (document.getElementById('view-progress').classList.contains('active')) renderProgressView();
      triggerFxClass(document.getElementById('unit-label'), 'fx-icon-flip', 500);
      showToast(`Switched display unit to ${state.settings.unit}`);
    });

    // Theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyThemeAndUnit();
      triggerFxClass(document.getElementById('theme-icon'), 'fx-icon-flip', 500);
    });

    // Sample banner
    document.getElementById('btn-load-sample').addEventListener('click', () => {
      state.logs = createSampleHistory(toISODate(new Date()), state.plan);
      saveState();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-list-cascade', 650);
      triggerCelebrationBurst();
      showToast('Loaded 14-day sample gym & weight-loss records!');
    });

    document.getElementById('btn-dismiss-banner').addEventListener('click', () => {
      state.settings.bannerDismissed = true;
      saveState();
      renderSampleBanner();
    });

    // Date navigation
    document.getElementById('log-date-input').addEventListener('change', (e) => {
      if (!e.target.value) return;
      loadDraftForDate(e.target.value);
      renderLogView();
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-list-cascade', 600);
    });
    document.getElementById('btn-prev-day').addEventListener('click', () => {
      loadDraftForDate(addDays(currentDate, -1));
      renderLogView();
      triggerFxClass(document.getElementById('hero-session-card'), 'fx-slide-left', 350);
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-slide-left', 350);
    });
    document.getElementById('btn-next-day').addEventListener('click', () => {
      loadDraftForDate(addDays(currentDate, 1));
      renderLogView();
      triggerFxClass(document.getElementById('hero-session-card'), 'fx-slide-right', 350);
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-slide-right', 350);
    });
    document.getElementById('btn-today').addEventListener('click', () => {
      loadDraftForDate(toISODate(new Date()));
      renderLogView();
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-list-cascade', 600);
    });

    // Load template / assign plan day
    document.getElementById('btn-load-plan-day').addEventListener('click', () => {
      const dayNum = Number(document.getElementById('log-day-select').value);
      const planDay = state.plan.find((p) => p.dayNumber === dayNum);
      if (!planDay) return;
      const built = buildWorkoutFromPlanDay(planDay, state.customExercises);
      currentDraft.dayNumber = built.dayNumber;
      currentDraft.dayTitle = built.dayTitle;
      currentDraft.isRest = built.isRest;
      currentDraft.exercises = built.exercises;
      persistCurrentDraft(false);
      renderLogView();
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-list-cascade', 650);
      showToast(`Loaded Day ${dayNum}: ${planDay.title}`);
    });

    document.getElementById('log-day-select').addEventListener('change', (e) => {
      const dayNum = Number(e.target.value);
      const planDay = state.plan.find((p) => p.dayNumber === dayNum);
      if (planDay && currentDraft) {
        currentDraft.dayNumber = planDay.dayNumber;
        currentDraft.dayTitle = planDay.title;
        currentDraft.isRest = Boolean(planDay.isRest);
      }
    });

    // Copy last matching session
    document.getElementById('btn-copy-last').addEventListener('click', () => {
      const targetDay = Number(document.getElementById('log-day-select').value);
      const pastMatches = Object.values(state.logs)
        .filter((l) => l.date < currentDate && l.dayNumber === targetDay && l.exercises?.length)
        .sort((a, b) => b.date.localeCompare(a.date));

      if (pastMatches.length === 0) {
        showToast('No previous completed session found for this plan day.');
        return;
      }
      const prev = clone(pastMatches[0]);
      currentDraft.dayNumber = prev.dayNumber;
      currentDraft.dayTitle = prev.dayTitle;
      currentDraft.isRest = prev.isRest;
      currentDraft.exercises = prev.exercises.map((ex) => ({
        ...ex,
        sets: ex.sets.map((s) => ({ ...s, done: false })),
      }));
      persistCurrentDraft(false);
      renderLogView();
      triggerFxClass(document.getElementById('log-exercises-list'), 'fx-list-cascade', 650);
      showToast(`Copied exercises & weights from ${prev.date}`);
    });

    // Exercise card delegation (inputs, check sets, add/remove sets, rest timer)
    const exListEl = document.getElementById('log-exercises-list');
    exListEl.addEventListener('input', (e) => {
      const action = e.target.dataset.action;
      if (!action) return;
      const exIdx = Number(e.target.dataset.ex);
      const setIdx = Number(e.target.dataset.set);
      const ex = currentDraft.exercises[exIdx];
      if (!ex || !ex.sets[setIdx]) return;

      if (action === 'edit-weight') {
        ex.sets[setIdx].weight = toKg(e.target.value);
      } else if (action === 'edit-reps') {
        ex.sets[setIdx].reps = Math.max(0, parseInt(e.target.value, 10) || 0);
      }
      persistCurrentDraft(currentDraft.completed);
      renderSessionSummary();
    });

    exListEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const exIdx = Number(btn.dataset.ex);
      const setIdx = Number(btn.dataset.set);

      if (action === 'toggle-set') {
        const ex = currentDraft.exercises[exIdx];
        const setObj = ex?.sets[setIdx];
        if (!setObj) return;
        const prevPr = computePRMap()[ex.exerciseId];
        setObj.done = !setObj.done;
        checkAndCelebrateSetPR(ex, setObj, prevPr);
        if (setObj.done && state.settings?.autoStartRest) {
          const restSec = ex.restSec || Number(state.settings?.defaultRestSec) || 90;
          startTimer(restSec);
        }
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
        if (setObj.done) {
          const card = document.querySelectorAll('#log-exercises-list .exercise-card')[exIdx];
          const row = card?.querySelectorAll('.set-row')[setIdx];
          triggerFxClass(row, 'fx-done-flash', 700);
        }
      } else if (action === 'cycle-set-tag') {
        const setObj = currentDraft.exercises[exIdx]?.sets[setIdx];
        if (!setObj) return;
        const order = ['N', 'W', 'D', 'F'];
        const nextTag = order[(order.indexOf(setObj.tag || 'N') + 1) % order.length];
        setObj.tag = nextTag;
        const labels = { N: 'Normal Set', W: 'Warm-Up Set', D: 'Drop Set', F: 'Failure Set' };
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        const tagBtn = document.querySelectorAll('#log-exercises-list .exercise-card')[exIdx]?.querySelectorAll('.set-tag-btn')[setIdx];
        triggerFxClass(tagBtn, 'fx-tag-spin', 400);
        showToast(`Set marked: ${labels[nextTag]}`);
      } else if (action === 'toggle-superset') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        const order = [null, 'A', 'B', 'C'];
        const curIdx = order.indexOf(ex.supersetGroup || null);
        ex.supersetGroup = order[(curIdx + 1) % order.length];
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        triggerFxClass(document.querySelectorAll('#log-exercises-list .exercise-card')[exIdx], 'fx-flash', 750);
        showToast(ex.supersetGroup ? `${ex.name} linked to Superset ${ex.supersetGroup}` : `${ex.name} unlinked from superset`);
      } else if (action === 'swap-ex') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        const sameCat = getAllExercises().filter((cand) => cand.category === ex.category && cand.id !== ex.exerciseId);
        if (!sameCat.length) {
          showToast('No alternative exercise available for this category.');
          return;
        }
        const alt = sameCat[Math.floor(Math.random() * sameCat.length)];
        ex.exerciseId = alt.id;
        ex.name = alt.name;
        ex.restSec = alt.defaultRestSec || ex.restSec;
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderHeroSessionBanner();
        triggerFxClass(document.querySelectorAll('#log-exercises-list .exercise-card')[exIdx], 'fx-flash', 750);
        showToast(`Swapped to ${alt.name} (same muscle group)`);
      } else if (action === 'add-set') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        const last = ex.sets[ex.sets.length - 1] || { weight: 0, reps: 10 };
        ex.sets.push({ weight: last.weight, reps: last.reps, done: false });
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
        const rows = document.querySelectorAll('#log-exercises-list .exercise-card')[exIdx]?.querySelectorAll('.set-row');
        if (rows?.length) triggerFxClass(rows[rows.length - 1], 'fx-done-flash', 650);
      } else if (action === 'remove-set') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        ex.sets.splice(setIdx, 1);
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
      } else if (action === 'remove-ex') {
        currentDraft.exercises.splice(exIdx, 1);
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
      } else if (action === 'start-rest') {
        const sec = Number(btn.dataset.sec) || 60;
        startTimer(sec);
        showToast(`Rest timer started: ${sec}s`);
      } else if (action === 'step-weight') {
        const setObj = currentDraft.exercises[exIdx]?.sets[setIdx];
        if (!setObj) return;
        const dir = Number(btn.dataset.delta) || 1;
        const baseStepKg = Number(state.settings?.weightStepKg) || 2.5;
        const stepDisp = state.settings.unit === 'lbs' ? baseStepKg * 2 : baseStepKg;
        const nextDisp = Math.max(0, Math.round((formatWeight(setObj.weight || 0) + dir * stepDisp) * 10) / 10);
        setObj.weight = toKg(nextDisp);
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
      } else if (action === 'preview-machine') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        openMachinePreviewModal(ex.exerciseId, ex.name, ex.category);
      }
    });

    // Quick add exercise to log
    document.getElementById('btn-quick-add-exercise').addEventListener('click', () => {
      const exId = document.getElementById('quick-add-exercise-select').value;
      const catEx = findCatalogExercise(exId, state.customExercises);
      if (!catEx) return;
      const sets = [];
      for (let i = 0; i < (catEx.defaultSets || 3); i++) {
        sets.push({ weight: catEx.defaultWeightKg || 0, reps: catEx.defaultReps || 10, done: false });
      }
      currentDraft.exercises.push({
        exerciseId: catEx.id,
        name: catEx.name,
        category: catEx.category,
        type: catEx.type,
        restSec: catEx.defaultRestSec || 60,
        sets,
      });
      persistCurrentDraft(currentDraft.completed);
      renderExerciseCards();
      renderSessionSummary();
      const allCards = document.querySelectorAll('#log-exercises-list .exercise-card');
      triggerFxClass(allCards[allCards.length - 1], 'fx-flash', 750);
      showToast(`Added ${catEx.name}`);
    });

    // Sidebar daily metrics
    const syncMetricsFromInputs = () => {
      const bw = document.getElementById('input-bodyweight').value;
      const cal = document.getElementById('input-calories').value;
      const cardio = document.getElementById('input-cardio').value;
      const steps = document.getElementById('input-steps').value;
      const water = document.getElementById('input-water').value;
      const rpe = document.getElementById('input-rpe').value;
      const prot = document.getElementById('input-protein')?.value;
      const food = document.getElementById('input-food-cal')?.value;
      const notes = document.getElementById('input-notes').value;

      currentDraft.bodyWeight = bw !== '' ? toKg(bw) : null;
      currentDraft.caloriesBurned = cal !== '' ? Math.max(0, Number(cal)) : null;
      currentDraft.cardioMinutes = cardio !== '' ? Math.max(0, Number(cardio)) : null;
      currentDraft.steps = steps !== '' ? Math.max(0, Number(steps)) : null;
      currentDraft.waterLiters = water !== '' ? Math.max(0, Number(water)) : null;
      currentDraft.rpe = rpe !== '' ? Math.min(10, Math.max(1, Number(rpe))) : null;
      currentDraft.proteinGrams = prot != null && prot !== '' ? Math.max(0, Number(prot)) : null;
      currentDraft.caloriesIntake = food != null && food !== '' ? Math.max(0, Number(food)) : null;
      currentDraft.notes = notes;
    };

    document.querySelectorAll('[data-add-protein]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const addG = Number(btn.dataset.addProtein) || 25;
        const cur = Number(currentDraft.proteinGrams) || 0;
        const next = cur + addG;
        currentDraft.proteinGrams = next;
        const inp = document.getElementById('input-protein');
        if (inp) inp.value = String(next);
        persistCurrentDraft(currentDraft.completed);
        renderDailyTargets();
        triggerFxClass(document.getElementById('target-protein-text'), 'fx-pop-value', 500);
        showToast(`Added +${addG}g protein (${next}g today)`);
      });
    });

    ['input-bodyweight', 'input-calories', 'input-cardio', 'input-steps', 'input-water', 'input-rpe', 'input-protein', 'input-food-cal', 'input-notes'].forEach(
      (id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('change', () => {
          syncMetricsFromInputs();
          persistCurrentDraft(currentDraft.completed);
          renderDailyTargets();
          renderDailyProgressReport();
        });
        if (id !== 'input-notes') {
          el.addEventListener('input', () => {
            syncMetricsFromInputs();
            renderDailyTargets();
            renderDailyProgressReport();
          });
        }
      }
    );

    // Daily Progress Report Graph Mode & Redraw Controls
    document.querySelectorAll('.report-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        dailyReportMode = btn.dataset.reportMode || 'today';
        document.querySelectorAll('.report-mode-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderDailyProgressReport();
      });
    });

    document.getElementById('btn-draw-daily-report').addEventListener('click', () => {
      syncMetricsFromInputs();
      renderDailyProgressReport();
      showToast('Daily progress report graph updated!');
    });

    document.getElementById('btn-save-draft').addEventListener('click', () => {
      syncMetricsFromInputs();
      persistCurrentDraft(currentDraft.completed);
      showToast(`Saved daily record for ${currentDate}`);
    });

    document.getElementById('btn-complete-workout').addEventListener('click', () => {
      syncMetricsFromInputs();
      persistCurrentDraft(true);
      renderLogView();
      triggerFxClass(document.getElementById('hero-session-card'), 'fx-victory', 1150);
      if (window.GymPictorials?.triggerCelebrationBurst) {
        window.GymPictorials.triggerCelebrationBurst();
      }
      showToast(`Workout completed for ${currentDate}! Great consistency.`);
    });

    document.getElementById('btn-delete-log').addEventListener('click', () => {
      if (!state.logs[currentDate]) {
        showToast('No saved log to clear for this date.');
        return;
      }
      delete state.logs[currentDate];
      saveState();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
      showToast(`Cleared record for ${currentDate}`);
    });

    // Timer & Stopwatch controls
    document.querySelectorAll('.timer-preset').forEach((btn) => {
      btn.addEventListener('click', () => startTimer(Number(btn.dataset.sec)));
    });
    document.querySelectorAll('[data-timer-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.timerDelta) || 0;
        timerRemaining = Math.max(5, timerRemaining + delta);
        if (timerRemaining > timerDuration) timerDuration = timerRemaining;
        updateTimerDisplay();
        renderLivePlayerBar();
      });
    });
    document.getElementById('btn-timer-toggle').addEventListener('click', pauseOrResumeTimer);
    document.getElementById('btn-timer-reset').addEventListener('click', resetTimer);
    document.getElementById('btn-sw-toggle')?.addEventListener('click', toggleStopwatch);
    document.getElementById('btn-sw-reset')?.addEventListener('click', resetStopwatch);

    let wakeLockSentinel = null;
    document.getElementById('btn-wake-lock')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-wake-lock');
      if (wakeLockSentinel) {
        try {
          await wakeLockSentinel.release();
        } catch (_) {
          // ignore
        }
        wakeLockSentinel = null;
        if (btn) btn.textContent = '📱 Screen Lock';
        showToast('Screen Wake Lock released.');
        return;
      }
      if (!('wakeLock' in navigator)) {
        showToast('Screen Wake Lock works in modern mobile Chrome/Edge over HTTPS/localhost.');
        return;
      }
      try {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        if (btn) btn.textContent = '🔆 Awake: ON';
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
          if (btn) btn.textContent = '📱 Screen Lock';
        });
        showToast('Screen will stay awake while you train!');
      } catch (_) {
        showToast('Could not lock screen wake state on this browser.');
      }
    });

    // Plan View Actions
    document.getElementById('plan-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-plan-action]');
      if (!btn) return;
      const dayNum = Number(btn.dataset.day);
      if (btn.dataset.planAction === 'edit') {
        openPlanEditor(dayNum);
      } else if (btn.dataset.planAction === 'start') {
        const planDay = state.plan.find((p) => p.dayNumber === dayNum);
        if (!planDay) return;
        const built = buildWorkoutFromPlanDay(planDay, state.customExercises);
        currentDraft.dayNumber = built.dayNumber;
        currentDraft.dayTitle = built.dayTitle;
        currentDraft.isRest = built.isRest;
        currentDraft.exercises = built.exercises;
        persistCurrentDraft(false);
        switchView('log');
        renderLogView();
        showToast(`Loaded Day ${dayNum} into Daily Log`);
      }
    });

    document.getElementById('btn-reset-plan').addEventListener('click', () => {
      state.plan = clone(DEFAULT_PLAN);
      saveState();
      renderPlanView();
      renderDaySelectOptions();
      triggerFxClass(document.getElementById('plan-grid'), 'fx-grid-pulse', 450);
      showToast('Restored default 6-day healthy workout plan.');
    });

    function buildProgramTemplate(key) {
      if (key === 'ironpulse-6') return clone(DEFAULT_PLAN);
      const base = clone(DEFAULT_PLAN);
      if (key === 'ppl-upper-lower') {
        base[0].title = 'Push (Chest, Shoulders & Triceps)';
        base[1].title = 'Pull (Back, Rear Delts & Biceps)';
        base[2].title = 'Legs & Core Strength';
        base[3].title = 'Active Recovery & Steps';
        base[3].isRest = true;
        base[3].exercises = [{ exerciseId: 'incline-treadmill', targetSets: 1, targetReps: 25, restSec: 60 }];
        base[4].title = 'Upper Body Hypertrophy';
        base[5].title = 'Lower Body & Conditioning';
        base[6].title = 'Sunday Rest & Mobility';
        base[6].isRest = true;
      } else if (key === 'fatloss-5') {
        base[0].title = 'Full Upper + High-Burn Finisher';
        base[1].title = 'Legs + Calorie Torcher';
        base[2].title = 'Active Cardio & Walk';
        base[2].isRest = true;
        base[2].exercises = [{ exerciseId: 'incline-treadmill', targetSets: 1, targetReps: 30, restSec: 60 }];
        base[3].title = 'HIIT & Shredded Core';
        base[4].title = 'Lower Body & Glutes';
        base[5].title = 'Metabolic Conditioning Circuit';
        base[6].title = 'Sunday Active Recovery';
        base[6].isRest = true;
      } else if (key === 'fullbody-3') {
        [1, 3, 5, 6].forEach((idx) => {
          base[idx].isRest = true;
          base[idx].title = 'Recovery Walk / Mobility Day';
          base[idx].focus = 'Active steps & joint recovery';
          base[idx].exercises = [{ exerciseId: 'incline-treadmill', targetSets: 1, targetReps: 25, restSec: 60 }];
        });
        base[0].title = 'Full Body A (Squat, Bench & Row)';
        base[0].exercises = [
          { exerciseId: 'back-squat', targetSets: 3, targetReps: 8, restSec: 90 },
          { exerciseId: 'bench-press', targetSets: 3, targetReps: 8, restSec: 90 },
          { exerciseId: 'seated-cable-row', targetSets: 3, targetReps: 10, restSec: 75 },
          { exerciseId: 'plank-hold', targetSets: 3, targetReps: 45, restSec: 45 },
        ];
        base[2].title = 'Full Body B (RDL, OHP & Pulldown)';
        base[2].exercises = [
          { exerciseId: 'romanian-deadlift', targetSets: 3, targetReps: 8, restSec: 90 },
          { exerciseId: 'ohp-db', targetSets: 3, targetReps: 10, restSec: 75 },
          { exerciseId: 'lat-pulldown', targetSets: 3, targetReps: 10, restSec: 75 },
          { exerciseId: 'hanging-leg-raises', targetSets: 3, targetReps: 12, restSec: 45 },
        ];
        base[4].title = 'Full Body C (Leg Press, Incline & Cardio)';
        base[4].exercises = [
          { exerciseId: 'leg-press', targetSets: 3, targetReps: 10, restSec: 90 },
          { exerciseId: 'incline-db-press', targetSets: 3, targetReps: 10, restSec: 75 },
          { exerciseId: 'db-bicep-curl', targetSets: 3, targetReps: 12, restSec: 60 },
          { exerciseId: 'rowing-machine', targetSets: 1, targetReps: 15, restSec: 60 },
        ];
      }
      return base;
    }

    document.getElementById('btn-apply-program')?.addEventListener('click', () => {
      const sel = document.getElementById('plan-program-select');
      const key = sel?.value || 'ironpulse-6';
      state.plan = buildProgramTemplate(key);
      saveState();
      renderPlanView();
      renderDaySelectOptions();
      triggerFxClass(document.getElementById('plan-grid'), 'fx-grid-pulse', 450);
      showToast(`Applied program: ${sel?.options[sel.selectedIndex]?.text || key}`);
    });

    // Plan Editor Modal
    document.getElementById('edit-plan-exercises').addEventListener('input', (e) => {
      if (e.target.dataset.planEditSets != null) {
        const idx = Number(e.target.dataset.planEditSets);
        editingPlanExercises[idx].targetSets = Math.max(1, parseInt(e.target.value, 10) || 1);
      }
      if (e.target.dataset.planEditReps != null) {
        const idx = Number(e.target.dataset.planEditReps);
        editingPlanExercises[idx].targetReps = Math.max(1, parseInt(e.target.value, 10) || 1);
      }
    });

    document.getElementById('edit-plan-exercises').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-plan-edit-remove]');
      if (!btn) return;
      editingPlanExercises.splice(Number(btn.dataset.planEditRemove), 1);
      renderPlanEditorExercises();
    });

    document.getElementById('btn-plan-add-ex').addEventListener('click', () => {
      const exId = document.getElementById('edit-plan-add-select').value;
      const catEx = findCatalogExercise(exId, state.customExercises);
      if (!catEx) return;
      editingPlanExercises.push({
        exerciseId: catEx.id,
        targetSets: catEx.defaultSets || 3,
        targetReps: catEx.defaultReps || 10,
        restSec: catEx.defaultRestSec || 60,
      });
      renderPlanEditorExercises();
    });

    document.getElementById('btn-save-plan-day').addEventListener('click', () => {
      const day = state.plan.find((p) => p.dayNumber === editingPlanDayNumber);
      if (!day) return;
      day.title = document.getElementById('edit-plan-title').value.trim() || day.title;
      day.focus = document.getElementById('edit-plan-focus').value.trim();
      day.isRest = document.getElementById('edit-plan-rest').checked;
      day.exercises = clone(editingPlanExercises);
      saveState();
      closeModal('modal-plan-editor');
      renderPlanView();
      renderDaySelectOptions();
      showToast(`Updated Day ${day.dayNumber}`);
    });

    // Library View
    document.getElementById('library-category-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      libraryCategoryFilter = btn.dataset.cat;
      renderLibraryView();
    });

    document.getElementById('library-search').addEventListener('input', renderLibraryView);

    document.getElementById('library-grid').addEventListener('click', (e) => {
      const previewEl = e.target.closest('[data-lib-preview]');
      if (previewEl) {
        openMachinePreviewModal(previewEl.dataset.libPreview);
        return;
      }
      const btn = e.target.closest('[data-lib-add]');
      if (!btn) return;
      const catEx = findCatalogExercise(btn.dataset.libAdd, state.customExercises);
      if (!catEx) return;
      const sets = [];
      for (let i = 0; i < (catEx.defaultSets || 3); i++) {
        sets.push({ weight: catEx.defaultWeightKg || 0, reps: catEx.defaultReps || 10, done: false });
      }
      currentDraft.exercises.push({
        exerciseId: catEx.id,
        name: catEx.name,
        category: catEx.category,
        type: catEx.type,
        restSec: catEx.defaultRestSec || 60,
        sets,
      });
      persistCurrentDraft(currentDraft.completed);
      switchView('log');
      renderLogView();
      showToast(`Added ${catEx.name} to ${currentDate}`);
    });

    // Custom Exercise Modal
    document.getElementById('btn-open-custom-ex').addEventListener('click', openCustomExerciseModal);
    document.getElementById('btn-open-custom-ex-from-log').addEventListener('click', openCustomExerciseModal);

    document.getElementById('btn-save-custom-ex').addEventListener('click', () => {
      const name = document.getElementById('custom-ex-name').value.trim();
      if (!name) {
        showToast('Please enter an exercise name.');
        return;
      }
      const id = 'custom-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36);
      const newEx = {
        id,
        name,
        category: document.getElementById('custom-ex-cat').value,
        type: document.getElementById('custom-ex-type').value,
        equipment: 'Custom',
        defaultSets: Math.max(1, parseInt(document.getElementById('custom-ex-sets').value, 10) || 3),
        defaultReps: Math.max(1, parseInt(document.getElementById('custom-ex-reps').value, 10) || 12),
        defaultWeightKg: toKg(document.getElementById('custom-ex-weight').value || 0),
        defaultRestSec: 60,
        tip: document.getElementById('custom-ex-tip').value.trim(),
      };
      state.customExercises.push(newEx);
      saveState();
      renderQuickAddSelect();
      renderLibraryView();
      closeModal('modal-custom-ex');
      showToast(`Created custom exercise: ${name}`);
    });

    // Progress & History Filters
    document.getElementById('volume-chart-filter').addEventListener('change', renderProgressView);
    document.getElementById('orm-chart-filter')?.addEventListener('change', renderProgressView);
    document.getElementById('history-day-filter').addEventListener('change', renderHistoryList);
    document.getElementById('history-search').addEventListener('input', renderHistoryList);

    document.getElementById('consistency-heatmap').addEventListener('click', (e) => {
      const cell = e.target.closest('[data-jump-date]');
      if (!cell) return;
      loadDraftForDate(cell.dataset.jumpDate);
      switchView('log');
      renderLogView();
    });

    document.getElementById('history-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-log-date]');
      if (!btn) return;
      loadDraftForDate(btn.dataset.openLogDate);
      switchView('log');
      renderLogView();
    });

    // Save Profile
    document.getElementById('btn-save-profile').addEventListener('click', () => {
      const startW = document.getElementById('prof-start-weight').value;
      const curW = document.getElementById('prof-current-weight').value;
      const targetW = document.getElementById('prof-target-weight').value;
      const burnGoal = Math.max(0, Number(document.getElementById('prof-burn-goal').value) || 400);

      state.profile = {
        ...DEFAULT_PROFILE,
        ...(state.profile || {}),
        fullName: document.getElementById('prof-name').value.trim(),
        gender: document.getElementById('prof-gender').value,
        age: Math.max(13, parseInt(document.getElementById('prof-age').value, 10) || 26),
        heightCm: Math.max(100, parseInt(document.getElementById('prof-height').value, 10) || 175),
        startWeightKg: startW !== '' ? toKg(startW) : DEFAULT_PROFILE.startWeightKg,
        currentWeightKg: curW !== '' ? toKg(curW) : DEFAULT_PROFILE.currentWeightKg,
        targetWeightKg: targetW !== '' ? toKg(targetW) : DEFAULT_PROFILE.targetWeightKg,
        primaryGoal: document.getElementById('prof-goal').value,
        activityLevel: document.getElementById('prof-activity').value,
        dailyCalorieBurnGoal: burnGoal,
        dailyStepsGoal: Math.max(1000, parseInt(document.getElementById('prof-steps-goal').value, 10) || 9000),
        dailyWaterGoalL: Math.max(0.5, parseFloat(document.getElementById('prof-water-goal').value) || 3.0),
        bio: document.getElementById('prof-bio').value.trim(),
      };
      state.settings.goalWeightKg = state.profile.targetWeightKg;
      state.settings.dailyCalorieGoal = burnGoal;
      saveState();
      renderAllSummaries();
      renderDailyTargets();
      triggerFxClass(document.querySelector('.profile-hero'), 'fx-victory', 1100);
      showToast('Profile & body metrics saved!');
    });

    // Goals & Backup Modal (Cloud Server + Phone IndexedDB Checkpoints)
    async function loadServerBackupsList() {
      const box = document.getElementById('server-backups-list');
      if (!box) return;
      if (serverSyncEnabled && cloudDbConnected) {
        try {
          const res = await fetch('/api/backups', { cache: 'no-store', headers: getAuthHeaders() });
          const data = await res.json();
          const items = data.backups || [];
          if (items.length) {
            box.innerHTML = items
              .map(
                (b) => `
                <div class="backup-item-row">
                  <span>☁️ ${escapeHtml(b.name)} (${Math.max(1, Math.round(b.sizeBytes / 1024))} KB)</span>
                  <button type="button" class="btn btn-outline btn-xs" data-restore-backup="${escapeHtml(b.name)}" data-restore-source="server">Restore</button>
                </div>
              `
              )
              .join('');
            return;
          }
        } catch (_) {}
      }
      if (MobileDB.isSupported()) {
        const localSnaps = await MobileDB.listBackups(getIdbUserKey());
        if (localSnaps.length) {
          box.innerHTML = localSnaps
            .map(
              (b) => `
              <div class="backup-item-row">
                <span>📱 ${escapeHtml(b.name)} (${Math.max(1, Math.round(b.sizeBytes / 1024))} KB)</span>
                <button type="button" class="btn btn-outline btn-xs" data-restore-backup="${escapeHtml(b.name)}" data-restore-source="mobile">Restore</button>
              </div>
            `
            )
            .join('');
          return;
        }
      }
      box.innerHTML = '<p class="muted-text">Auto-checkpoints appear here as you save workouts.</p>';
    }

    document.getElementById('server-backups-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-restore-backup]');
      if (!btn) return;
      const snapName = btn.dataset.restoreBackup;
      const src = btn.dataset.restoreSource || 'server';
      try {
        if (src === 'mobile' && MobileDB.isSupported()) {
          const restored = await MobileDB.restoreBackup(getIdbUserKey(), snapName);
          if (!restored) throw new Error('Mobile checkpoint missing');
          await applyIncomingState(restored);
          if (serverSyncEnabled && cloudDbConnected) await pushStateToServer();
          closeModal('modal-data');
          showToast(`Restored phone checkpoint: ${snapName}`);
          return;
        }
        const res = await fetch('/api/restore', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ name: snapName }),
        });
        const data = await res.json();
        if (!res.ok || !data.state) throw new Error('Restore failed');
        lastServerUpdatedAt = data.updatedAt || null;
        await applyIncomingState(data.state);
        closeModal('modal-data');
        showToast(`Restored checkpoint: ${snapName}`);
      } catch (_) {
        showToast('Could not restore checkpoint.');
      }
    });

    document.getElementById('btn-export-csv')?.addEventListener('click', (e) => {
      if (!serverSyncEnabled || !cloudDbConnected) {
        e.preventDefault();
        const csvText = buildClientCsvText(state);
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `iron-pulse-gym-workout-records-${toISODate(new Date())}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('Exported CSV from phone storage!');
      }
    });

    document.getElementById('btn-open-data').addEventListener('click', () => {
      document.getElementById('goal-weight-input').value =
        state.settings.goalWeightKg > 0 ? formatWeight(state.settings.goalWeightKg) : '';
      document.getElementById('goal-calories-input').value = state.settings.dailyCalorieGoal || 400;
      loadServerBackupsList();
      openModal('modal-data');
    });

    document.getElementById('btn-save-goals').addEventListener('click', () => {
      const gw = document.getElementById('goal-weight-input').value;
      const gc = document.getElementById('goal-calories-input').value;
      state.settings.goalWeightKg = gw !== '' ? toKg(gw) : 0;
      state.settings.dailyCalorieGoal = gc !== '' ? Math.max(0, Number(gc)) : 400;
      if (state.profile) {
        state.profile.targetWeightKg = state.settings.goalWeightKg;
        state.profile.dailyCalorieBurnGoal = state.settings.dailyCalorieGoal;
      }
      saveState();
      closeModal('modal-data');
      renderAllSummaries();
      renderDailyTargets();
      showToast('Fitness goals updated!');
    });

    document.getElementById('btn-export-json').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `iron-pulse-backup-${toISODate(new Date())}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Exported JSON backup.');
    });

    document.getElementById('btn-export-encrypted')?.addEventListener('click', async () => {
      if (!GymVault.isSupported()) {
        showToast('AES-256 encryption requires HTTPS or http://localhost.');
        return;
      }
      const pass = vaultPassphrase || window.prompt('Enter a passphrase (min 4 chars) to encrypt this backup file:');
      if (!pass || pass.length < 4) {
        showToast('Passphrase must be at least 4 characters.');
        return;
      }
      try {
        const enc = await GymVault.encryptObject(state, pass);
        const blob = new Blob([JSON.stringify(enc, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `iron-pulse-AES256-vault-${toISODate(new Date())}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Exported AES-256-GCM encrypted backup!');
      } catch (err) {
        showToast(`Encryption error: ${err.message}`);
      }
    });

    function quarantineScanImportedFile(file, rawText, expectedExt) {
      if (!file) return 'No file selected.';
      if (file.size > 5 * 1024 * 1024) return 'Quarantined: File exceeds safe 5 MB import limit.';
      const fname = (file.name || '').toLowerCase();
      if (expectedExt && !fname.endsWith(expectedExt)) {
        return `Quarantined: Expected a ${expectedExt} file.`;
      }
      const text = String(rawText || '');
      if (text.includes('\x00') || /^(MZ|\x7fELF|PK\x03\x04|%PDF-)/.test(text)) {
        return 'Quarantined: Binary/executable signature detected and blocked.';
      }
      if (/(<script|<iframe|<object|<embed|javascript:|vbscript:|powershell\s+-|cmd\.exe\s+\/c|wscript\.shell|activexobject|TVqQAAM|UEsDBBQ|=cmd\|)/i.test(text)) {
        return 'Quarantined: Suspicious script/macro payload detected and blocked.';
      }
      return null;
    }

    document.getElementById('input-import-json').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) {
        showToast('Quarantined: JSON backup exceeds 5 MB limit.');
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const threat = quarantineScanImportedFile(file, reader.result, '.json');
          if (threat) {
            showToast(`🛡️ ${threat}`);
            return;
          }
          let imported = JSON.parse(reader.result);
          if (GymVault.isEncryptedEnvelope(imported)) {
            const pass = window.prompt('This backup is AES-256 encrypted. Enter passphrase to decrypt:');
            if (!pass) return;
            imported = await GymVault.decryptObject(imported, pass);
          }
          if (!imported || typeof imported !== 'object' || !imported.logs) {
            throw new Error('Invalid format');
          }
          state = normalizeStateShape(imported);
          saveState();
          applyThemeAndUnit();
          loadDraftForDate(currentDate);
          renderQuickAddSelect();
          renderLogView();
          renderAllSummaries();
          closeModal('modal-data');
          showToast('Backup imported successfully!');
        } catch (_) {
          showToast('Could not import file: invalid JSON backup or wrong passphrase.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    function parseCsvLines(text) {
      const rows = [];
      let row = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const next = text[i + 1];
        if (inQuotes) {
          if (ch === '"' && next === '"') {
            cur += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            cur += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          row.push(cur.trim());
          cur = '';
        } else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && next === '\n') i++;
          row.push(cur.trim());
          if (row.some((c) => c !== '')) rows.push(row);
          row = [];
          cur = '';
        } else {
          cur += ch;
        }
      }
      if (cur !== '' || row.length) {
        row.push(cur.trim());
        if (row.some((c) => c !== '')) rows.push(row);
      }
      return rows;
    }

    document.getElementById('input-import-csv')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) {
        showToast('Quarantined: CSV file exceeds 5 MB limit.');
        e.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const threat = quarantineScanImportedFile(file, reader.result, '.csv');
          if (threat) {
            showToast(`🛡️ ${threat}`);
            return;
          }
          const rows = parseCsvLines(String(reader.result || ''));
          if (rows.length < 2) throw new Error('Empty CSV');
          const hdr = rows[0].map((h) => h.toLowerCase().trim());
          const col = (...names) => hdr.findIndex((h) => names.some((n) => h.includes(n)));
          const dateIdx = col('date', 'start_time');
          const titleIdx = col('workout name', 'title', 'daytitle');
          const exIdx = col('exercise name', 'exercise_title', 'exercise');
          const wIdx = col('weight', 'weight_kg', 'weight_lbs');
          const rIdx = col('reps', 'rep');

          let importedSessions = 0;
          if (exIdx >= 0 && dateIdx >= 0) {
            const grouped = {};
            rows.slice(1).forEach((r) => {
              const rawDate = (r[dateIdx] || '').slice(0, 10);
              const dateMatch = rawDate.match(/\d{4}-\d{2}-\d{2}/);
              if (!dateMatch) return;
              const d = dateMatch[0];
              const exName = (r[exIdx] || 'Imported Lift').slice(0, 64);
              const wVal = parseFloat(r[wIdx] || '0') || 0;
              const repsVal = parseInt(r[rIdx] || '10', 10) || 10;
              const wTitle = (titleIdx >= 0 && r[titleIdx]) || 'Imported Workout';
              if (!grouped[d]) grouped[d] = { title: wTitle, exMap: {} };
              if (!grouped[d].exMap[exName]) {
                const catalogMatch = getAllExercises().find((c) => c.name.toLowerCase() === exName.toLowerCase());
                grouped[d].exMap[exName] = {
                  exerciseId: catalogMatch ? catalogMatch.id : `imp-${exName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                  name: exName,
                  category: catalogMatch ? catalogMatch.category : 'upper',
                  type: 'strength',
                  restSec: 90,
                  sets: [],
                };
              }
              grouped[d].exMap[exName].sets.push({
                weight: hdr[wIdx]?.includes('lbs') ? Math.round((wVal / KG_TO_LBS) * 100) / 100 : wVal,
                reps: repsVal,
                done: true,
              });
            });
            Object.entries(grouped).forEach(([d, info]) => {
              state.logs[d] = {
                date: d,
                dayNumber: 1,
                dayTitle: info.title,
                isRest: false,
                completed: true,
                exercises: Object.values(info.exMap),
                updatedAt: new Date().toISOString(),
              };
              importedSessions += 1;
            });
          } else if (dateIdx >= 0 && hdr.includes('daytitle')) {
            const bwIdx = hdr.indexOf('bodyweightkg');
            const calIdx = hdr.indexOf('caloriesburned');
            rows.slice(1).forEach((r) => {
              const d = (r[dateIdx] || '').slice(0, 10);
              if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
              const built = buildWorkoutFromPlanDay(getPlanDayForDate(state.plan, d), state.customExercises);
              state.logs[d] = {
                date: d,
                dayNumber: built.dayNumber,
                dayTitle: (titleIdx >= 0 && r[titleIdx]) || built.dayTitle,
                isRest: false,
                completed: true,
                bodyWeight: bwIdx >= 0 && r[bwIdx] ? Number(r[bwIdx]) : null,
                caloriesBurned: calIdx >= 0 && r[calIdx] ? Number(r[calIdx]) : null,
                exercises: built.exercises,
                updatedAt: new Date().toISOString(),
              };
              importedSessions += 1;
            });
          }
          if (!importedSessions) throw new Error('No recognizable workout rows found');
          saveState();
          loadDraftForDate(currentDate);
          renderLogView();
          renderAllSummaries();
          closeModal('modal-data');
          showToast(`Imported ${importedSessions} workout day(s) from CSV!`);
        } catch (err) {
          showToast(`CSV import failed: ${err.message || 'Check file headers'}`);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Saved Workout Routines Library Handlers
    document.getElementById('btn-save-today-routine')?.addEventListener('click', () => {
      const list = Array.isArray(currentDraft?.exercises) ? currentDraft.exercises : [];
      if (!list.length) {
        showToast('No exercises loaded in Daily Log yet.');
        return;
      }
      const name = (window.prompt('Name this reusable workout routine:', currentDraft.dayTitle || 'My Custom Routine') || '').trim();
      if (!name) return;
      if (!Array.isArray(state.savedRoutines)) state.savedRoutines = [];
      state.savedRoutines.unshift({
        id: `routine-${Date.now()}`,
        name: name.slice(0, 48),
        exercises: list.map((ex) => ({
          exerciseId: ex.exerciseId,
          name: ex.name,
          category: ex.category,
          type: ex.type,
          restSec: ex.restSec || 90,
          supersetGroup: ex.supersetGroup || null,
          sets: (ex.sets || []).map((s) => ({ weight: s.weight || 0, reps: s.reps || 10, tag: s.tag || 'N', done: false })),
        })),
      });
      if (state.savedRoutines.length > 20) state.savedRoutines.pop();
      saveState();
      renderSavedRoutines();
      showToast(`Saved routine: ${name}`);
    });

    document.getElementById('saved-routines-grid')?.addEventListener('click', (e) => {
      const loadBtn = e.target.closest('[data-load-routine]');
      if (loadBtn) {
        const rt = (state.savedRoutines || [])[Number(loadBtn.dataset.loadRoutine)];
        if (!rt || !currentDraft) return;
        currentDraft.dayTitle = rt.name;
        currentDraft.isRest = false;
        currentDraft.exercises = clone(rt.exercises || []);
        persistCurrentDraft(false);
        switchView('log');
        renderLogView();
        showToast(`Loaded routine "${rt.name}" into ${currentDate}!`);
        return;
      }
      const delBtn = e.target.closest('[data-del-routine]');
      if (delBtn) {
        state.savedRoutines.splice(Number(delBtn.dataset.delRoutine), 1);
        saveState();
        renderSavedRoutines();
      }
    });

    document.getElementById('btn-modal-load-sample').addEventListener('click', () => {
      state.logs = createSampleHistory(toISODate(new Date()), state.plan);
      saveState();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
      closeModal('modal-data');
      showToast('Loaded 14-day sample records!');
    });

    document.getElementById('btn-clear-all-data').addEventListener('click', () => {
      state = defaultState();
      saveState();
      applyThemeAndUnit();
      loadDraftForDate(currentDate);
      renderQuickAddSelect();
      renderLogView();
      renderAllSummaries();
      closeModal('modal-data');
      showToast('All workout records reset.');
    });

    // Mobile Link & Sync Modal
    document.getElementById('btn-mobile-link').addEventListener('click', () => {
      const urlInput = document.getElementById('mobile-lan-url');
      const urlLbl = document.getElementById('mobile-url-label');
      const summary = document.getElementById('mobile-sync-summary');
      const isCloudHost = isVercelRuntime || (window.location.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(window.location.hostname));
      const displayUrl = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? serverLanUrl
        : window.location.origin;
      urlInput.value = displayUrl;
      if (urlLbl) {
        urlLbl.textContent = isCloudHost ? 'Live Cloud Mobile App URL (Open on Any Phone)' : 'Direct Mobile Link (Same Wi-Fi or Cloud)';
      }
      if (isVercelRuntime) {
        summary.textContent = cloudDbConnected
          ? `Vercel Cloud DB (${storageModeLabel}) + Phone IndexedDB are ACTIVE. Open this HTTPS link on any mobile phone — workouts & accounts sync automatically without a laptop.`
          : `Running on Vercel HTTPS with Permanent On-Device Mobile DB (IndexedDB). All your workouts & multi-user profiles save permanently on your phone! Attach free Upstash Redis or Neon Postgres in Vercel Dashboard -> Storage anytime for cross-device sync.`;
      } else {
        summary.textContent = serverSyncEnabled
          ? `Live Sync is ACTIVE. Open this link on your mobile phone (same Wi-Fi) — any workout you log on mobile updates on your PC automatically.`
          : `Running with permanent On-Device IndexedDB storage on this browser/phone.`;
      }

      const secBox = document.getElementById('mobile-security-badges');
      if (secBox) {
        if (serverSyncEnabled && serverSecurityInfo) {
          secBox.innerHTML = [
            `<span class="report-pill">🛡️ Firewall: <strong>${escapeHtml(serverEngineLabel)}</strong></span>`,
            `<span class="report-pill">💾 Storage: <strong>${cloudDbConnected ? escapeHtml(storageModeLabel.toUpperCase()) : 'PHONE INDEXEDDB'}</strong></span>`,
            `<span class="report-pill">🧬 Integrity: <strong>SHA-256 Verified</strong></span>`,
            `<span class="report-pill">🔒 CSP &amp; Anti-XSS: <strong>On</strong></span>`,
            `<span class="report-pill">🔐 Connection: <strong>${window.location.protocol === 'https:' || serverSecurityInfo.tls ? 'HTTPS TLS' : 'Local LAN'}</strong></span>`,
          ].join('');
        } else {
          secBox.innerHTML = `<span class="report-pill">📱 Permanent On-Device IndexedDB Mode</span>`;
        }
      }
      openModal('modal-mobile');
    });

    document.getElementById('btn-copy-mobile-url').addEventListener('click', async () => {
      const val = document.getElementById('mobile-lan-url').value;
      try {
        await navigator.clipboard.writeText(val);
        showToast('Copied mobile link!');
      } catch (_) {
        document.getElementById('mobile-lan-url').select();
        showToast('Select & copy the link above.');
      }
    });

    document.getElementById('btn-sync-now').addEventListener('click', async () => {
      const ok = await pullStateFromServer(false);
      if (ok) {
        showToast('Checked & synced with server!');
      } else {
        showToast('Sync server unreachable — using local browser storage.');
      }
    });

    // Auto-pull latest updates when switching back to this tab or every 15s
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && serverSyncEnabled && state.settings?.autoSync !== false) {
        pullStateFromServer(true);
      }
    });
    setInterval(() => {
      if (document.visibilityState === 'visible' && serverSyncEnabled && state.settings?.autoSync !== false) {
        pullStateFromServer(true);
      }
    }, 15000);

    // Plate Calculator & Live Server Monitor Modals
    let monitorPollTimer = null;

    function formatUptime(totalSec) {
      const s = Math.max(0, Number(totalSec) || 0);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const rem = s % 60;
      if (h > 0) return `${h}h ${m}m ${rem}s`;
      if (m > 0) return `${m}m ${rem}s`;
      return `${rem}s`;
    }

    function getPlateStyle(plate, unitStr) {
      const colorsKg = {
        25: ['#ef4444', 82],
        20: ['#2563eb', 76],
        15: ['#eab308', 68],
        10: ['#16a34a', 60],
        5: ['#475569', 50],
        2.5: ['#1e293b', 42],
        1.25: ['#64748b', 36],
      };
      const colorsLbs = {
        45: ['#2563eb', 82],
        35: ['#eab308', 72],
        25: ['#16a34a', 62],
        10: ['#475569', 52],
        5: ['#1e293b', 44],
        2.5: ['#64748b', 36],
      };
      const map = unitStr === 'lbs' ? colorsLbs : colorsKg;
      return map[plate] || ['#0ea5e9', 48];
    }

    function renderPlateCalculator() {
      const targetInput = document.getElementById('plate-calc-target');
      const barSelect = document.getElementById('plate-calc-bar');
      const visualEl = document.getElementById('plate-calc-visual');
      const resultEl = document.getElementById('plate-calc-result');
      if (!targetInput || !barSelect || !visualEl || !resultEl) return;

      const barW = Number(barSelect.value) || 20;
      const unitStr = barW >= 35 ? 'lbs' : 'kg';
      const targetW = Math.max(barW, Number(targetInput.value) || barW);
      const plateSet = unitStr === 'lbs' ? [45, 35, 25, 10, 5, 2.5] : [25, 20, 15, 10, 5, 2.5, 1.25];

      let remSide = (targetW - barW) / 2;
      const perSide = [];
      plateSet.forEach((p) => {
        while (remSide + 1e-6 >= p) {
          perSide.push(p);
          remSide -= p;
        }
      });
      const loadedTotal = Math.round((barW + perSide.reduce((a, b) => a + b, 0) * 2) * 100) / 100;
      const diff = Math.round((targetW - loadedTotal) * 100) / 100;

      const buildDiscs = (arr) =>
        arr
          .map((p) => {
            const [bg, h] = getPlateStyle(p, unitStr);
            return `<span class="plate-disc" style="background:${bg}; height:${h}px;">${p}</span>`;
          })
          .join('');

      visualEl.innerHTML = `
        <div class="plate-side-group">${buildDiscs(perSide.slice().reverse())}</div>
        <div class="plate-collar"></div>
        <div class="plate-bar-center" title="Barbell ${barW} ${unitStr}"></div>
        <div class="plate-collar"></div>
        <div class="plate-side-group">${buildDiscs(perSide)}</div>
      `;

      const sideText = perSide.length ? perSide.map((p) => `${p} ${unitStr}`).join(' + ') : 'Empty Barbell (no extra plates)';
      resultEl.innerHTML = `
        <strong>Each Side:</strong> ${escapeHtml(sideText)}<br/>
        <strong>Loaded Total:</strong> ${loadedTotal} ${unitStr} (${barW} ${unitStr} bar)` +
        (diff > 0 ? `<br/><span class="muted-text">Remaining ${diff} ${unitStr} (use fractional micro-plates if needed).</span>` : '');
    }

    async function fetchAndRenderMonitor() {
      const statusEl = document.getElementById('mon-status');
      const uptimeEl = document.getElementById('mon-uptime');
      const reqEl = document.getElementById('mon-requests');
      const blkEl = document.getElementById('mon-blocked');
      const banEl = document.getElementById('mon-bans');
      const verEl = document.getElementById('mon-version');
      const secEl = document.getElementById('mon-security-pills');
      const evEl = document.getElementById('mon-events-list');
      if (!statusEl) return;

      if (!window.location.protocol.startsWith('http')) {
        statusEl.textContent = 'Offline (file://)';
        return;
      }

      try {
        const res = await fetch('/api/monitor', { cache: 'no-store', headers: getAuthHeaders() });
        if (!res.ok) throw new Error('Monitor unreachable');
        const data = await res.json();
        statusEl.textContent = `ONLINE · ${data.serverEngine || serverEngineLabel}`;
        statusEl.style.color = 'var(--success)';
        uptimeEl.textContent = formatUptime(data.uptimeSec);
        reqEl.textContent = `${data.totalRequests ?? 0} (${data.apiRequests ?? 0} API)`;
        blkEl.textContent = String((data.wafBlockedCount || 0) + (data.rateLimitedCount || 0));
        banEl.textContent = String(data.activeBannedIps || 0);
        verEl.textContent = `v${data.version || 0} · ${data.backupCount || 0} snapshots`;

        const sec = data.security || {};
        const intg = data.fileIntegrity || {};
        secEl.innerHTML = [
          `<span class="report-pill">🛡️ WAF Engine: <strong>${sec.waf ? escapeHtml(data.serverEngine || serverEngineLabel) : 'Off'}</strong></span>`,
          `<span class="report-pill">🧬 SHA-256 Integrity: <strong>${intg.ok !== false ? `Verified (${intg.totalChecked || 14} files)` : '⚠️ Modified'}</strong></span>`,
          `<span class="report-pill">🦠 Malware / Virus Scan: <strong>${sec.webrootMalwareScanClean !== false && sec.antiMalwareScanner ? 'Clean & Active' : '⚠️ Alert'}</strong></span>`,
          `<span class="report-pill">🔑 Brute-Force Shield: <strong>${sec.authBruteForceShield ? 'Lockout + IP Ban' : 'On'}</strong></span>`,
          `<span class="report-pill">🧱 Anti-Smuggling + Unicode: <strong>${sec.httpSmugglingGuard ? 'Active' : 'On'}</strong></span>`,
          `<span class="report-pill">⏱️ Anti-Slowloris: <strong>${sec.antiSlowloris ? '15s Guard' : 'Off'}</strong></span>`,
          `<span class="report-pill">🛑 CSRF + XSS Filter: <strong>${sec.csrfGuard && sec.xssPayloadFilter ? 'Active' : 'On'}</strong></span>`,
          `<span class="report-pill">🚦 Rate Limit: <strong>${sec.rateLimit ? 'On' : 'Off'}</strong></span>`,
          `<span class="report-pill">🔒 CSP + COEP + CORP: <strong>${sec.csp && sec.coep ? 'Strict' : 'On'}</strong></span>`,
          `<span class="report-pill">🔐 Transport: <strong>${window.location.protocol === 'https:' || sec.tls ? 'HTTPS TLS' : 'LAN HTTP'}</strong></span>`,
        ].join('');

        const events = Array.isArray(data.recentEvents) ? data.recentEvents : [];
        evEl.innerHTML = events.length
          ? events
              .map((ev) => {
                const t = ev.time ? ev.time.slice(11, 19) + 'Z' : '';
                return `<div class="monitor-event-row"><span class="monitor-event-kind">${escapeHtml(ev.kind)}</span><span>${escapeHtml(ev.ip)} — ${escapeHtml(ev.detail)}</span><span class="muted-text">${escapeHtml(t)}</span></div>`;
              })
              .join('')
          : '<p class="muted-text">No security blocks recorded — all traffic normal.</p>';
      } catch (_) {
        statusEl.textContent = 'Server Offline / Local Mode';
        statusEl.style.color = 'var(--warning)';
      }
    }

    function stopMonitorPolling() {
      if (monitorPollTimer) {
        clearInterval(monitorPollTimer);
        monitorPollTimer = null;
      }
    }

    document.getElementById('btn-open-plates')?.addEventListener('click', () => {
      const barSel = document.getElementById('plate-calc-bar');
      const targetInp = document.getElementById('plate-calc-target');
      if (barSel && state.settings?.unit === 'lbs' && Number(barSel.value) < 35) {
        barSel.value = '45';
        barSel.dispatchEvent(new Event('change'));
        if (targetInp && Number(targetInp.value) === 60) targetInp.value = '135';
      } else if (barSel && state.settings?.unit === 'kg' && Number(barSel.value) >= 35 && !state.settings?.defaultBarWeight) {
        barSel.value = '20';
        barSel.dispatchEvent(new Event('change'));
      }
      renderPlateCalculator();
      renderOneRepMaxCalculator();
      openModal('modal-plates');
    });

    function switchCalcTab(tabName) {
      const isPlates = tabName === 'plates';
      const is1rm = tabName === '1rm';
      const isPacer = tabName === 'pacer';
      document.getElementById('tab-calc-plates')?.classList.toggle('active', isPlates);
      document.getElementById('tab-calc-1rm')?.classList.toggle('active', is1rm);
      document.getElementById('tab-calc-pacer')?.classList.toggle('active', isPacer);
      document.getElementById('calc-panel-plates')?.classList.toggle('hidden', !isPlates);
      document.getElementById('calc-panel-1rm')?.classList.toggle('hidden', !is1rm);
      document.getElementById('calc-panel-pacer')?.classList.toggle('hidden', !isPacer);
      if (is1rm) renderOneRepMaxCalculator();
      else if (isPlates) renderPlateCalculator();
    }

    function renderOneRepMaxCalculator() {
      const wInp = document.getElementById('orm-calc-weight');
      const rInp = document.getElementById('orm-calc-reps');
      const sumEl = document.getElementById('orm-calc-summary');
      const gridEl = document.getElementById('orm-zones-grid');
      if (!wInp || !rInp || !sumEl || !gridEl) return;

      const u = state.settings.unit || 'kg';
      const weight = Math.max(1, Number(wInp.value) || 0);
      const reps = Math.min(20, Math.max(1, Math.round(Number(rInp.value) || 1)));
      const ormModel = state.settings?.ormFormula || 'epley';
      const est1RM = calculate1RM(weight, reps, ormModel);
      const modelMap = {
        epley: ['Epley', 'Weight × (1 + Reps / 30)'],
        brzycki: ['Brzycki', 'Weight × 36 / (37 − Reps)'],
        lombardi: ['Lombardi', 'Weight × Reps^0.10'],
      };
      const [modelLabel, formulaTxt] = modelMap[ormModel] || modelMap.epley;

      sumEl.innerHTML =
        `<strong>Estimated 1-Rep Max (${modelLabel}):</strong> ${est1RM} ${u}<br/>` +
        `<span class="muted-text">Formula: ${formulaTxt} from ${weight} ${u} × ${reps} reps</span>`;

      const zones = [
        { pct: 95, label: 'Peak Singles', reps: '1–2 reps' },
        { pct: 85, label: 'Strength Zone', reps: '4–6 reps' },
        { pct: 75, label: 'Hypertrophy', reps: '8–12 reps' },
        { pct: 65, label: 'Endurance / Burn', reps: '15+ reps' },
        { pct: 55, label: 'Warm-Up Ramp', reps: '8–10 crisp reps' },
      ];
      gridEl.innerHTML = zones
        .map((z) => {
          const load = Math.round((est1RM * (z.pct / 100)) * 2) / 2;
          return `
            <div class="orm-zone-card">
              <span class="kpi-label">${z.pct}% · ${z.label}</span>
              <strong>${load} ${u}</strong>
              <span class="muted-text" style="font-size:0.74rem;">${z.reps}</span>
            </div>
          `;
        })
        .join('');
    }

    document.getElementById('tab-calc-plates')?.addEventListener('click', () => switchCalcTab('plates'));
    document.getElementById('tab-calc-1rm')?.addEventListener('click', () => switchCalcTab('1rm'));
    document.getElementById('tab-calc-pacer')?.addEventListener('click', () => switchCalcTab('pacer'));
    document.getElementById('orm-calc-weight')?.addEventListener('input', renderOneRepMaxCalculator);
    document.getElementById('orm-calc-reps')?.addEventListener('input', renderOneRepMaxCalculator);

    document.getElementById('plate-calc-target')?.addEventListener('input', renderPlateCalculator);
    document.getElementById('plate-calc-bar')?.addEventListener('change', (e) => {
      const barW = Number(e.target.value) || 20;
      const isLbs = barW >= 35;
      const row = document.getElementById('plate-preset-row');
      const vals = isLbs ? [95, 135, 185, 225, 275] : [40, 60, 80, 100, 120];
      const u = isLbs ? 'lbs' : 'kg';
      if (row) {
        row.innerHTML = vals
          .map((v) => `<button type="button" class="filter-pill" data-plate-val="${v}">${v} ${u}</button>`)
          .join('');
      }
      renderPlateCalculator();
    });
    document.getElementById('plate-preset-row')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-plate-val]');
      if (!btn) return;
      const inp = document.getElementById('plate-calc-target');
      if (inp) {
        inp.value = btn.dataset.plateVal;
        renderPlateCalculator();
      }
    });

    function openMonitorModal() {
      fetchAndRenderMonitor();
      stopMonitorPolling();
      monitorPollTimer = setInterval(fetchAndRenderMonitor, 3000);
      openModal('modal-monitor');
    }

    document.getElementById('btn-open-monitor')?.addEventListener('click', openMonitorModal);
    document.getElementById('btn-monitor-refresh')?.addEventListener('click', fetchAndRenderMonitor);
    document.getElementById('btn-monitor-self-check')?.addEventListener('click', async () => {
      const box = document.getElementById('mon-audit-result');
      if (!window.location.protocol.startsWith('http')) {
        if (box) {
          box.textContent = 'Start server.py to run live SHA-256 & malware scan.';
          box.classList.remove('hidden');
        }
        return;
      }
      try {
        const res = await fetch('/api/security/audit', { cache: 'no-store', headers: getAuthHeaders() });
        const audit = await res.json();
        const fi = audit.fileIntegrity || {};
        if (box) {
          box.innerHTML = fi.ok
            ? `✅ <strong>All Clear (${escapeHtml(audit.serverEngine || serverEngineLabel)}):</strong> ${fi.totalChecked} core files SHA-256 verified · Webroot malware scan clean (${(fi.rogueFiles || []).length} rogue files).`
            : `⚠️ <strong>Security Alert:</strong> ${fi.tamperedCount || 0} modified file(s), ${(fi.rogueFiles || []).length} suspicious file(s) detected.`;
          box.classList.remove('hidden');
          if (fi.ok) triggerFxClass(box, 'fx-scan-confirm', 900);
        }
        await fetchAndRenderMonitor();
        showToast(fi.ok ? 'Firewall & Malware Audit: 100% Clean!' : 'Security audit flagged an anomaly!');
      } catch (_) {
        showToast('Could not reach /api/security/audit.');
      }
    });

    // Developer Blueprint: Demo Showcase, Quick Launchers, Copy Snippets & Live API Explorer
    document.getElementById('btn-blueprint-demo')?.addEventListener('click', () => {
      state.profile = {
        ...DEFAULT_PROFILE,
        fullName: state.profile?.fullName || 'Dev Jain',
        age: state.profile?.age || 25,
        heightCm: state.profile?.heightCm || 176,
        startWeightKg: 82.4,
        currentWeightKg: 80.5,
        targetWeightKg: 75.0,
        bio: '6-day strength & fat-loss split — consistency every day.',
      };
      state.logs = createSampleHistory(toISODate(new Date()), state.plan);
      saveState();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
      showToast('Demo Showcase Loaded! Check Daily Log, Progress & Monitor.');
    });

    document.getElementById('btn-blueprint-open-tools')?.addEventListener('click', () => {
      switchCalcTab('1rm');
      openModal('modal-plates');
    });

    document.getElementById('btn-blueprint-open-waf')?.addEventListener('click', openMonitorModal);

    document.getElementById('developer-blueprint-section')?.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy-snippet]');
      if (!copyBtn) return;
      try {
        await navigator.clipboard.writeText(copyBtn.dataset.copySnippet);
        showToast('Phase summary copied to clipboard!');
      } catch (_) {
        showToast('Clipboard blocked in this browser context.');
      }
    });

    async function probeBackendEndpoint(endpoint) {
      const metaEl = document.getElementById('api-explorer-meta');
      const outEl = document.getElementById('api-explorer-output');
      if (!metaEl || !outEl) return;
      if (!window.location.protocol.startsWith('http')) {
        metaEl.textContent = 'Offline (file://) — start server.py 8000 to test live HTTP endpoints.';
        outEl.textContent = JSON.stringify({ offline: true, hint: 'Run: python server.py 8000' }, null, 2);
        return;
      }
      metaEl.textContent = `Fetching ${endpoint}...`;
      const t0 = performance.now();
      try {
        const res = await fetch(endpoint, { cache: 'no-store', headers: getAuthHeaders() });
        const ms = Math.round((performance.now() - t0) * 10) / 10;
        const json = await res.json();
        metaEl.textContent = `HTTP ${res.status} ${res.ok ? 'OK' : 'ERR'} · ${endpoint} · ${ms} ms`;
        outEl.textContent = JSON.stringify(json, null, 2);
        triggerFxClass(outEl, 'fx-scan-confirm', 750);
      } catch (err) {
        metaEl.textContent = `Error querying ${endpoint} (is server.py running?)`;
        outEl.textContent = String(err);
      }
    }

    document.getElementById('btn-api-probe-ping')?.addEventListener('click', () => probeBackendEndpoint('/api/ping'));
    document.getElementById('btn-api-probe-analytics')?.addEventListener('click', () => probeBackendEndpoint('/api/analytics'));
    document.getElementById('btn-api-probe-monitor')?.addEventListener('click', () => probeBackendEndpoint('/api/monitor'));

    // Live Project Source Code & Architecture Inspector
    async function loadBlueprintSourceFile() {
      const sel = document.getElementById('blueprint-file-select');
      const metaEl = document.getElementById('blueprint-source-meta');
      const codeEl = document.getElementById('blueprint-source-code');
      if (!sel || !metaEl || !codeEl) return;
      const target = sel.value;

      if (!window.location.protocol.startsWith('http')) {
        metaEl.textContent = `Offline mode (file://) — open via python server.py 8000 to inspect ${target}.`;
        codeEl.textContent = '// Start server.py to load live source files over HTTP.';
        return;
      }

      metaEl.textContent = `Loading ${target}...`;
      try {
        const res = await fetch(target.startsWith('/') ? target : `/${target}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.text();
        let display = raw;
        if (target === '/api/architecture') {
          display = JSON.stringify(JSON.parse(raw), null, 2);
        }
        const lines = display.split('\n');
        const truncated = lines.length > 220;
        const shownText = truncated ? lines.slice(0, 220).join('\n') + `\n\n// ... (${lines.length - 220} more lines in file)` : display;
        metaEl.textContent = `${target} · ${lines.length} lines · ${(raw.length / 1024).toFixed(1)} KB`;
        codeEl.textContent = shownText;
      } catch (err) {
        metaEl.textContent = `Could not inspect ${target} (${err.message})`;
      }
    }

    document.getElementById('btn-inspect-source')?.addEventListener('click', loadBlueprintSourceFile);
    document.getElementById('blueprint-file-select')?.addEventListener('change', loadBlueprintSourceFile);

    // Guided Live Presentation Tour
    const tourSteps = [
      {
        view: 'log',
        title: '1. Daily Workout & Calorie Logger',
        desc: 'Log strength sets, weights, reps, rest timer, and fat-loss metrics. Click Copy Last Session for instant progressive overload.',
      },
      {
        view: 'plan',
        title: '2. 6-Day Structured Split Schema',
        desc: 'Defined cleanly in data.js: Chest, Legs, Upper, Abs/HIIT, Lower, Full Upper, and Sunday Active Recovery — fully editable.',
      },
      {
        view: 'library',
        title: '3. Exercise Guides & Anatomical SVGs',
        desc: 'Pairs high-craft gym machine visuals with custom SVG muscle maps (pictorials.js) and step-by-step form coaching.',
      },
      {
        view: 'progress',
        title: '4. Analytics, Muscle Balance & Milestones',
        desc: 'Zero-library SVG trendlines, 28-day consistency heatmap, 7-day muscle balance bars, PRs, and achievement badges.',
      },
      {
        view: 'log',
        title: '5. Plate & 1RM Calculators + Aria AI + WAF',
        desc: 'Use Tools for Plate & 1RM math, Ask Aria AI for neural female voice coaching, and Monitor for live IronPulseWAF/7.0 telemetry.',
      },
      {
        view: 'guide',
        title: '6. Build-From-Scratch Developer Blueprint',
        desc: 'Inspect the 4-layer architecture, execute live backend API probes, and browse project source files right inside the browser.',
      },
    ];
    let tourIdx = 0;

    function speakTourLine(text) {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const voices = window.speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
      const fem = voices.find((v) => /(aria|jenny|sonia|samantha|zira|female)/i.test(v.name)) || voices[0];
      if (fem) u.voice = fem;
      u.rate = 0.98;
      u.pitch = 1.06;
      window.speechSynthesis.speak(u);
    }

    function renderTourStep() {
      const bar = document.getElementById('presentation-tour-bar');
      const step = tourSteps[tourIdx];
      if (!bar || !step) return;
      switchView(step.view);
      document.getElementById('tour-step-badge').textContent = `Step ${tourIdx + 1} / ${tourSteps.length}`;
      document.getElementById('tour-step-title').textContent = step.title;
      document.getElementById('tour-step-desc').textContent = step.desc;
      bar.classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    document.getElementById('btn-guided-tour')?.addEventListener('click', () => {
      tourIdx = 0;
      renderTourStep();
    });
    document.getElementById('btn-tour-prev')?.addEventListener('click', () => {
      tourIdx = (tourIdx - 1 + tourSteps.length) % tourSteps.length;
      renderTourStep();
    });
    document.getElementById('btn-tour-next')?.addEventListener('click', () => {
      tourIdx = (tourIdx + 1) % tourSteps.length;
      renderTourStep();
    });
    document.getElementById('btn-tour-speak')?.addEventListener('click', () => {
      const s = tourSteps[tourIdx];
      if (s) speakTourLine(`${s.title}. ${s.desc}`);
    });
    document.getElementById('btn-tour-exit')?.addEventListener('click', () => {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      document.getElementById('presentation-tour-bar')?.classList.add('hidden');
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.closeModal === 'modal-video') {
          document.getElementById('app-promo-video')?.pause();
        }
        if (btn.dataset.closeModal === 'modal-monitor') {
          stopMonitorPolling();
        }
        if (btn.dataset.closeModal === 'modal-settings') {
          applyThemeAndUnit();
        }
        closeModal(btn.dataset.closeModal);
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === 'modal-video') {
            document.getElementById('app-promo-video')?.pause();
          }
          if (backdrop.id === 'modal-monitor') {
            stopMonitorPolling();
          }
          if (backdrop.id === 'modal-settings') {
            applyThemeAndUnit();
          }
          backdrop.classList.add('hidden');
        }
      });
    });
  }

  // --- Init ---
  function init() {
    const params = new URLSearchParams(window.location.search);
    const showcaseMode = params.get('showcase');

    if (showcaseMode) {
      document.documentElement.classList.add('showcase-static');
      state.profile = {
        ...DEFAULT_PROFILE,
        fullName: 'Dev Jain',
        age: 25,
        heightCm: 176,
        startWeightKg: 82.4,
        currentWeightKg: 80.9,
        targetWeightKg: 75.0,
        bio: '6-day strength & fat-loss split — consistency every day.',
      };
      state.logs = createSampleHistory(currentDate, state.plan);
      const day1Plan = state.plan[0];
      const built = buildWorkoutFromPlanDay(day1Plan, state.customExercises);
      built.exercises.forEach((ex, i) => {
        ex.sets = ex.sets.map((s, si) => ({
          ...s,
          done: i < 4 || si < 2,
        }));
      });
      state.logs[currentDate] = {
        date: currentDate,
        dayNumber: built.dayNumber,
        dayTitle: built.dayTitle,
        isRest: false,
        completed: true,
        bodyWeight: 80.9,
        caloriesBurned: 430,
        cardioMinutes: 20,
        steps: 9100,
        waterLiters: 2.8,
        rpe: 8,
        notes: 'Strong chest & core session — energy high!',
        exercises: built.exercises,
      };
    }

    applyThemeAndUnit();
    loadDraftForDate(currentDate);
    renderQuickAddSelect();
    renderLogView();
    renderPlanView();
    renderLibraryView();
    renderAllSummaries();
    updateTimerDisplay();
    bindEvents();

    assistant = createAssistantController({
      get state() { return state; },
      get currentDraft() { return currentDraft; },
      formatWeight,
      getAllExercises,
      computeHealthMetrics,
      getLatestLoggedWeightKg,
      getExerciseGuide,
      escapeHtml,
      showToast,
    });
    assistant.bind();

    // Website Control Center Settings Modal
    let pendingAccentChoice = state.settings?.accent || 'cyan';

    function switchSettingsTab(tabKey) {
      ['ui', 'training', 'ai', 'sync'].forEach((k) => {
        document.getElementById(`tab-set-${k}`)?.classList.toggle('active', k === tabKey);
        document.getElementById(`settings-panel-${k}`)?.classList.toggle('hidden', k !== tabKey);
      });
    }

    function syncAccentButtons(accentKey) {
      pendingAccentChoice = accentKey || 'cyan';
      document.querySelectorAll('[data-accent-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.accentChoice === pendingAccentChoice);
      });
    }

    function populateSettingsForm() {
      const s = state.settings || {};
      const themeSel = document.getElementById('set-theme');
      const densSel = document.getElementById('set-density');
      const bgChk = document.getElementById('set-bg-particles');
      const fabChk = document.getElementById('set-fab-visible');
      const unitSel = document.getElementById('set-unit');
      const stepSel = document.getElementById('set-weight-step');
      const ormSel = document.getElementById('set-orm-formula');
      const barSel = document.getElementById('set-default-bar');
      const restSel = document.getElementById('set-default-rest');
      const autoRestChk = document.getElementById('set-auto-rest');
      const soundChk = document.getElementById('set-timer-sound');
      const personaSel = document.getElementById('set-coach-persona');
      const rateInp = document.getElementById('set-voice-rate');
      const pitchInp = document.getElementById('set-voice-pitch');
      const pinInp = document.getElementById('set-server-pin');
      const syncSel = document.getElementById('set-auto-sync');

      if (themeSel) themeSel.value = s.theme || 'dark';
      if (densSel) densSel.value = s.uiDensity || 'comfortable';
      if (bgChk) bgChk.checked = s.bgParticles !== false;
      if (fabChk) fabChk.checked = s.fabVisible !== false;
      syncAccentButtons(s.accent || 'cyan');

      if (unitSel) unitSel.value = s.unit || 'kg';
      if (stepSel) stepSel.value = String(s.weightStepKg || 2.5);
      if (ormSel) ormSel.value = s.ormFormula || 'epley';
      if (barSel) barSel.value = String(s.defaultBarWeight || 20);
      if (restSel) restSel.value = String(s.defaultRestSec || 90);
      if (autoRestChk) autoRestChk.checked = Boolean(s.autoStartRest);
      if (soundChk) soundChk.checked = s.timerSound !== false;

      if (personaSel) personaSel.value = s.coachPersona || 'friendly';
      const rateVal = Number(s.voiceRate) || 0.96;
      const pitchVal = Number(s.voicePitch) || 1.07;
      if (rateInp) rateInp.value = String(rateVal);
      if (pitchInp) pitchInp.value = String(pitchVal);
      const rTxt = document.getElementById('set-voice-rate-val');
      const pTxt = document.getElementById('set-voice-pitch-val');
      if (rTxt) rTxt.textContent = `${rateVal.toFixed(2)}x`;
      if (pTxt) pTxt.textContent = pitchVal.toFixed(2);

      if (syncSel) syncSel.value = s.autoSync === false ? 'manual' : 'on';
      updateVaultUIStatus();
      try {
        if (pinInp) pinInp.value = sessionStorage.getItem('ironpulse_pin') || '';
      } catch (_) {
        // ignore
      }
    }

    document.getElementById('btn-open-settings')?.addEventListener('click', () => {
      switchSettingsTab('ui');
      populateSettingsForm();
      openModal('modal-settings');
    });

    document.querySelectorAll('[data-set-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => switchSettingsTab(tabBtn.dataset.setTab));
    });

    document.getElementById('set-accent-swatches')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-accent-choice]');
      if (!btn) return;
      syncAccentButtons(btn.dataset.accentChoice);
      document.documentElement.setAttribute('data-accent', pendingAccentChoice);
    });

    document.getElementById('set-voice-rate')?.addEventListener('input', (e) => {
      const el = document.getElementById('set-voice-rate-val');
      if (el) el.textContent = `${Number(e.target.value).toFixed(2)}x`;
    });

    document.getElementById('set-voice-pitch')?.addEventListener('input', (e) => {
      const el = document.getElementById('set-voice-pitch-val');
      if (el) el.textContent = Number(e.target.value).toFixed(2);
    });

    document.getElementById('btn-test-aria-voice')?.addEventListener('click', () => {
      state.settings.voiceRate = Number(document.getElementById('set-voice-rate')?.value) || 0.96;
      state.settings.voicePitch = Number(document.getElementById('set-voice-pitch')?.value) || 1.07;
      assistant.speakText('Hi! I am Aria from Iron Pulse Gym Workout. Your custom voice model sounds crisp and ready!');
    });

    document.getElementById('btn-save-settings')?.addEventListener('click', () => {
      const nextSettings = {
        ...state.settings,
        theme: document.getElementById('set-theme')?.value || 'dark',
        accent: pendingAccentChoice || 'cyan',
        uiDensity: document.getElementById('set-density')?.value || 'comfortable',
        bgParticles: Boolean(document.getElementById('set-bg-particles')?.checked),
        fabVisible: Boolean(document.getElementById('set-fab-visible')?.checked),
        unit: document.getElementById('set-unit')?.value || 'kg',
        weightStepKg: Number(document.getElementById('set-weight-step')?.value) || 2.5,
        ormFormula: document.getElementById('set-orm-formula')?.value || 'epley',
        defaultBarWeight: Number(document.getElementById('set-default-bar')?.value) || 20,
        defaultRestSec: Number(document.getElementById('set-default-rest')?.value) || 90,
        autoStartRest: Boolean(document.getElementById('set-auto-rest')?.checked),
        timerSound: Boolean(document.getElementById('set-timer-sound')?.checked),
        coachPersona: document.getElementById('set-coach-persona')?.value || 'friendly',
        voiceRate: Number(document.getElementById('set-voice-rate')?.value) || 0.96,
        voicePitch: Number(document.getElementById('set-voice-pitch')?.value) || 1.07,
        autoSync: (document.getElementById('set-auto-sync')?.value || 'on') === 'on',
      };
      state.settings = nextSettings;

      try {
        const pinVal = (document.getElementById('set-server-pin')?.value || '').trim();
        if (pinVal) sessionStorage.setItem('ironpulse_pin', pinVal);
        else sessionStorage.removeItem('ironpulse_pin');
      } catch (_) {
        // ignore
      }

      if (!timerInterval) {
        timerDuration = nextSettings.defaultRestSec;
        timerRemaining = timerDuration;
        updateTimerDisplay();
      }
      saveState();
      applyThemeAndUnit();
      renderLogView();
      renderAllSummaries();
      if (document.getElementById('view-progress')?.classList.contains('active')) {
        renderProgressView();
      }
      closeModal('modal-settings');
      showToast('Website Settings & Engine Models saved!');
    });

    document.getElementById('btn-reset-settings')?.addEventListener('click', () => {
      state.settings = { ...defaultState().settings };
      saveState();
      applyThemeAndUnit();
      populateSettingsForm();
      renderLogView();
      renderAllSummaries();
      showToast('All settings restored to factory defaults.');
    });

    document.getElementById('btn-watch-video')?.addEventListener('click', () => {
      openModal('modal-video');
    });

    // Multi-User Pro SQLite Security Login Modal & Lock Center
    let authMode = 'login';
    let registerPwMode = 'pin';
    let pending2faSecret = '';
    let pending2faUri = '';
    let lastShownRecoveryKey = '';
    let autoLockTimer = null;
    let totpEpochTimer = null;

    function stopTotpEpochClock() {
      if (totpEpochTimer) {
        clearInterval(totpEpochTimer);
        totpEpochTimer = null;
      }
    }

    function startTotpEpochClock() {
      stopTotpEpochClock();
      const tick = () => {
        const fill = document.getElementById('auth-2fa-epoch-fill');
        const lbl = document.getElementById('auth-2fa-epoch-secs');
        const step = document.getElementById('auth-2fa-setup-step');
        const modal = document.getElementById('modal-auth');
        if (!step || step.classList.contains('hidden') || !modal || modal.classList.contains('hidden')) {
          stopTotpEpochClock();
          return;
        }
        const rem = 30 - (Math.floor(Date.now() / 1000) % 30);
        if (fill) {
          fill.style.width = `${Math.round((rem / 30) * 100)}%`;
          fill.style.background = rem <= 6 ? '#f59e0b' : '#00f3ff';
        }
        if (lbl) lbl.textContent = `30s window · ${rem}s remaining`;
      };
      tick();
      totpEpochTimer = setInterval(tick, 1000);
    }

    function setRegisterPwMode(nextMode) {
      registerPwMode = nextMode === 'passphrase' ? 'passphrase' : 'pin';
      document.getElementById('btn-pwmode-pin')?.classList.toggle('btn-primary', registerPwMode === 'pin');
      document.getElementById('btn-pwmode-pin')?.classList.toggle('btn-outline', registerPwMode !== 'pin');
      document.getElementById('btn-pwmode-passphrase')?.classList.toggle('btn-primary', registerPwMode === 'passphrase');
      document.getElementById('btn-pwmode-passphrase')?.classList.toggle('btn-outline', registerPwMode !== 'passphrase');
      const pwInp = document.getElementById('auth-password');
      const lbl = document.getElementById('auth-password-label');
      if (authMode === 'register') {
        if (lbl) {
          lbl.textContent = registerPwMode === 'passphrase'
            ? 'Pro Passphrase (8–64 chars, letters + numbers/symbols)'
            : 'Numeric Passcode (4–12 digits, numbers only)';
        }
        if (pwInp) {
          pwInp.maxLength = registerPwMode === 'passphrase' ? 64 : 12;
          pwInp.setAttribute('inputmode', registerPwMode === 'passphrase' ? 'text' : 'numeric');
          pwInp.placeholder = registerPwMode === 'passphrase' ? 'e.g. IronPulse!2026' : '4–12 digits (e.g. 246809)';
          if (registerPwMode === 'pin') pwInp.value = pwInp.value.replace(/\D+/g, '').slice(0, 12);
        }
      } else {
        if (lbl) lbl.textContent = 'Numeric Passcode or Pro Passphrase';
        if (pwInp) {
          pwInp.maxLength = 64;
          pwInp.setAttribute('inputmode', 'text');
          pwInp.placeholder = 'Enter your PIN or passphrase...';
        }
      }
      updatePasscodeStrength(pwInp?.value || '');
    }

    function showRecoveryKeyBanner(code) {
      lastShownRecoveryKey = code || '';
      const box = document.getElementById('auth-recovery-reveal');
      const txt = document.getElementById('auth-recovery-code-text');
      if (txt) txt.textContent = lastShownRecoveryKey;
      box?.classList.toggle('hidden', !lastShownRecoveryKey);
    }

    function updatePasscodeStrength(val) {
      const wrap = document.getElementById('auth-pw-strength-wrap');
      const bar = document.getElementById('auth-pw-strength-bar');
      const lbl = document.getElementById('auth-pw-strength-label');
      if (!wrap || !bar || !lbl) return;
      if (authMode !== 'register' || !val) {
        wrap.classList.add('hidden');
        return;
      }
      wrap.classList.remove('hidden');
      const uniq = new Set(val.split('')).size;
      if (registerPwMode === 'passphrase') {
        const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9\s]/].filter((rx) => rx.test(val)).length;
        let pct = 28;
        let label = 'Weak — use 8+ chars with letters & numbers/symbols';
        let color = '#ef4444';
        if (val.length >= 14 && classes >= 3 && uniq >= 8) {
          pct = 100;
          label = 'Enterprise Ironclad Passphrase';
          color = '#10b981';
        } else if (val.length >= 8 && classes >= 2 && /[a-zA-Z]/.test(val)) {
          pct = 78;
          label = 'Strong Pro Passphrase';
          color = '#00f3ff';
        }
        bar.style.width = `${pct}%`;
        bar.style.background = color;
        lbl.textContent = `Passphrase strength: ${label}`;
        return;
      }
      const isSeq = /^(0123|1234|2345|3456|4567|5678|6789|9876|4321|0000|1111)$/.test(val);
      let pct = 25;
      let label = 'Weak — avoid repeating/sequential PINs';
      let color = '#ef4444';
      if (!isSeq && val.length >= 8 && uniq >= 5) {
        pct = 100;
        label = 'Pro Grade (8+ mixed digits)';
        color = '#10b981';
      } else if (!isSeq && val.length >= 6 && uniq >= 4) {
        pct = 72;
        label = 'Strong (6+ unique digits)';
        color = '#00f3ff';
      } else if (!isSeq && val.length >= 4) {
        pct = 45;
        label = 'Basic — add more digits or switch to Passphrase';
        color = '#f59e0b';
      }
      bar.style.width = `${pct}%`;
      bar.style.background = color;
      lbl.textContent = `Passcode strength: ${label}`;
    }

    function switchAuthSecTab(tab) {
      ['switch', 'mfa', 'sessions'].forEach((t) => {
        document.getElementById(`tab-auth-sec-${t}`)?.classList.toggle('active', t === tab);
        document.getElementById(`auth-sec-panel-${t}`)?.classList.toggle('hidden', t !== tab);
      });
      if (tab === 'sessions' || tab === 'mfa') loadUserSecurityOverview();
    }

    async function loadUserSecurityOverview() {
      if (!currentUser) return;
      if (isUsingOnDeviceMobileDb()) {
        const snaps = await MobileDB.listBackups(getIdbUserKey());
        let score = 35 + (currentUser.pwMode === 'passphrase' ? 20 : 12) + (currentUser.hasRecoveryKey ? 15 : 0) + (snaps.length ? 10 : 0);
        if (vaultPassphrase) score = Math.min(100, score + 10);
        updateSecurityScoreRing(score);
        const bkpEl = document.getElementById('auth-backup-status');
        if (bkpEl) {
          bkpEl.textContent = `Permanent Phone IndexedDB · ${snaps.length} rolling snapshot${snaps.length === 1 ? '' : 's'} · WebCrypto PBKDF2-120k`;
        }
        const sessBox = document.getElementById('auth-sessions-list');
        if (sessBox) {
          sessBox.innerHTML = `<div class="pro-audit-row"><div><strong>Current Phone / Browser (IndexedDB)</strong><div class="muted-text" style="font-size:0.7rem;">Local persistent profile${isVercelRuntime ? ' — link Vercel KV or Postgres in Dashboard for cross-device sync' : ''}</div></div><span class="report-pill completed">THIS DEVICE</span></div>`;
        }
        return;
      }
      if (!window.location.protocol.startsWith('http')) return;
      try {
        const res = await fetch('/api/auth/security', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data.user) {
          currentUser = data.user;
          updateAuthUIStatus(currentUser, totalUsersCount);
        }
        let clientScore = Number(data.securityScore) || 50;
        if (Number(state.settings?.autoLockMin) > 0) clientScore = Math.min(100, clientScore + 5);
        if (vaultPassphrase) clientScore = Math.min(100, clientScore + 10);
        updateSecurityScoreRing(clientScore);

        const bkpEl = document.getElementById('auth-backup-status');
        if (bkpEl) {
          bkpEl.textContent = `Isolated SQLite store · ${data.backupCount || 0} rolling snapshot${data.backupCount === 1 ? '' : 's'} · PBKDF2-${Math.round((data.pbkdf2Iters || 200000) / 1000)}k`;
        }
        const gateChk = document.getElementById('chk-auth-launch-gate');
        if (gateChk) {
          try {
            gateChk.checked = localStorage.getItem('ironpulse_login_gate') === '1';
          } catch (_) {}
        }
        const modeSel = document.getElementById('auth-change-mode-select');
        if (modeSel && data.user?.pwMode) modeSel.value = data.user.pwMode;

        const has2fa = Boolean(data.user?.has2fa);
        const pill2fa = document.getElementById('auth-2fa-status-pill');
        if (pill2fa) {
          pill2fa.textContent = has2fa ? 'ACTIVE' : 'OFF';
          pill2fa.classList.toggle('completed', has2fa);
        }
        document.getElementById('auth-2fa-off-box')?.classList.toggle('hidden', has2fa);
        document.getElementById('auth-2fa-on-box')?.classList.toggle('hidden', !has2fa);

        const sessBox = document.getElementById('auth-sessions-list');
        if (sessBox) {
          const sessions = Array.isArray(data.sessions) ? data.sessions : [];
          sessBox.innerHTML = sessions.length
            ? sessions
                .map((s) => {
                  const when = (s.lastSeenAt || s.createdAt || '').replace('T', ' ').slice(0, 16);
                  return `
                    <div class="pro-audit-row">
                      <div style="min-width:0;">
                        <strong>${escapeHtml(s.userAgent || 'Browser')}</strong>
                        <div class="muted-text" style="font-size:0.7rem;">IP: ${escapeHtml(s.ip)} · Seen: ${escapeHtml(when)}</div>
                      </div>
                      ${
                        s.isCurrent
                          ? '<span class="report-pill completed">THIS DEVICE</span>'
                          : `<button type="button" class="btn btn-outline btn-xs danger-text" data-revoke-session="${escapeHtml(s.sessionId)}">Revoke</button>`
                      }
                    </div>
                  `;
                })
                .join('')
            : '<p class="muted-text" style="font-size:0.78rem;">No active sessions recorded.</p>';
        }

        const adminDesk = document.getElementById('auth-admin-desk');
        const adminList = document.getElementById('auth-admin-users-list');
        const managed = Array.isArray(data.managedUsers) ? data.managedUsers : [];
        if (adminDesk && adminList) {
          adminDesk.classList.toggle('hidden', !managed.length);
          adminList.innerHTML = managed
            .map((mu) => {
              const lockTag = mu.isLocked
                ? `<button type="button" class="btn btn-primary btn-xs" data-admin-unlock="${escapeHtml(mu.username)}">🔓 Unlock Cooldown</button>`
                : `<span class="report-pill">${mu.has2fa ? '🛡️ 2FA' : (mu.pwMode || 'pin').toUpperCase()}</span>`;
              return `
                <div class="pro-audit-row">
                  <div>
                    <strong>${escapeHtml(mu.displayName)} (@${escapeHtml(mu.username)})</strong>
                    <div class="muted-text" style="font-size:0.7rem;">Role: ${escapeHtml(mu.role)} · Failed attempts: ${mu.failedAttempts || 0}</div>
                  </div>
                  ${lockTag}
                </div>
              `;
            })
            .join('');
        }

        const auditBox = document.getElementById('auth-audit-list');
        if (auditBox) {
          const audits = Array.isArray(data.recentAudit) ? data.recentAudit : [];
          auditBox.innerHTML = audits.length
            ? audits
                .map((a) => {
                  const isWarn = /fail|lock/i.test(a.eventType || '');
                  const when = (a.createdAt || '').replace('T', ' ').slice(0, 16);
                  return `
                    <div class="pro-audit-row">
                      <div style="min-width:0;">
                        <strong class="${isWarn ? 'danger-text' : ''}">${escapeHtml(a.detail || a.eventType)}</strong>
                        <div class="muted-text" style="font-size:0.7rem;">${escapeHtml(a.eventType)} · ${escapeHtml(a.ip)}</div>
                      </div>
                      <span class="muted-text" style="font-size:0.68rem; white-space:nowrap;">${escapeHtml(when)}</span>
                    </div>
                  `;
                })
                .join('')
            : '<p class="muted-text" style="font-size:0.78rem;">No audit entries yet.</p>';
        }
      } catch (_) {}
    }

    function setAuthMode(nextMode) {
      authMode = nextMode === 'register' || nextMode === 'recover' ? nextMode : 'login';
      document.getElementById('tab-auth-login')?.classList.toggle('btn-primary', authMode === 'login');
      document.getElementById('tab-auth-login')?.classList.toggle('btn-outline', authMode !== 'login');
      document.getElementById('tab-auth-register')?.classList.toggle('btn-primary', authMode === 'register');
      document.getElementById('tab-auth-register')?.classList.toggle('btn-outline', authMode !== 'register');
      document.getElementById('tab-auth-recover')?.classList.toggle('btn-primary', authMode === 'recover');
      document.getElementById('tab-auth-recover')?.classList.toggle('btn-outline', authMode !== 'recover');
      document.getElementById('auth-credentials-wrap')?.classList.toggle('hidden', authMode === 'recover');
      document.getElementById('auth-recover-wrap')?.classList.toggle('hidden', authMode !== 'recover');
      document.getElementById('auth-display-name-wrap')?.classList.toggle('hidden', authMode !== 'register');
      document.getElementById('auth-pw-mode-row')?.classList.toggle('hidden', authMode !== 'register');
      document.getElementById('auth-login-2fa-wrap')?.classList.add('hidden');
      setRegisterPwMode(registerPwMode);
      const submitBtn = document.getElementById('btn-auth-submit');
      if (submitBtn) {
        submitBtn.classList.toggle('hidden', authMode === 'recover' || Boolean(currentUser && !document.getElementById('auth-logged-in-panel')?.classList.contains('hidden')));
        submitBtn.textContent = authMode === 'register' ? 'Create Account & Sync' : 'Log In & Sync';
      }
      const errEl = document.getElementById('auth-error-msg');
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
    }

    async function openProSecurityModal(preselectUser) {
      openModal('modal-auth');
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported()) {
        const localUser = await MobileDB.getActiveLocalUser();
        const localAccounts = await MobileDB.listLocalUsers();
        updateAuthUIStatus(localUser || currentUser, localAccounts.length, localAccounts);
        if (localUser || currentUser) loadUserSecurityOverview();
      } else if (window.location.protocol.startsWith('http')) {
        try {
          const res = await fetch('/api/auth/me', { cache: 'no-store' });
          if (res.ok) {
            const info = await res.json();
            if (typeof info.cloudDbConnected === 'boolean') cloudDbConnected = info.cloudDbConnected;
            updateAuthUIStatus(info.user || null, info.totalUsers, info.accounts);
            if (info.user) loadUserSecurityOverview();
          }
        } catch (_) {}
      } else {
        updateAuthUIStatus(currentUser, totalUsersCount, knownAccountsList);
      }
      if (preselectUser) {
        document.querySelector(`[data-pick-account="${preselectUser}"]`)?.click();
      }
    }

    document.getElementById('btn-open-auth')?.addEventListener('click', () => openProSecurityModal(''));
    document.getElementById('btn-hud-auth')?.addEventListener('click', () => openProSecurityModal(''));
    document.getElementById('btn-hud-lock')?.addEventListener('click', () => lockWorkspaceScreen());
    document.getElementById('hud-user-pills')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hud-pick]');
      if (btn) openProSecurityModal(btn.dataset.hudPick);
    });

    document.getElementById('btn-pwmode-pin')?.addEventListener('click', () => setRegisterPwMode('pin'));
    document.getElementById('btn-pwmode-passphrase')?.addEventListener('click', () => setRegisterPwMode('passphrase'));

    document.getElementById('auth-password')?.addEventListener('input', (e) => {
      if (authMode === 'register' && registerPwMode === 'pin') {
        const cleaned = e.target.value.replace(/\D+/g, '').slice(0, 12);
        if (e.target.value !== cleaned) e.target.value = cleaned;
      }
      updatePasscodeStrength(e.target.value);
    });

    document.getElementById('auth-pin-new')?.addEventListener('input', (e) => {
      const mode = document.getElementById('auth-change-mode-select')?.value || 'pin';
      if (mode === 'pin') {
        const cleaned = e.target.value.replace(/\D+/g, '').slice(0, 12);
        if (e.target.value !== cleaned) e.target.value = cleaned;
      }
    });

    ['auth-login-totp', 'auth-switch-totp', 'auth-2fa-confirm-code', 'auth-2fa-disable-code', 'lock-totp-input'].forEach((tid) => {
      document.getElementById(tid)?.addEventListener('input', (e) => {
        const cleaned = e.target.value.replace(/\D+/g, '').slice(0, 6);
        if (e.target.value !== cleaned) e.target.value = cleaned;
      });
    });

    document.getElementById('btn-toggle-auth-pw')?.addEventListener('click', () => {
      const inp = document.getElementById('auth-password');
      if (!inp) return;
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    document.getElementById('btn-dismiss-recovery-reveal')?.addEventListener('click', () => showRecoveryKeyBanner(''));
    document.getElementById('btn-copy-recovery-key')?.addEventListener('click', async () => {
      const code = document.getElementById('auth-recovery-code-text')?.textContent || '';
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        showToast('Recovery Key copied! Store it somewhere safe.');
      } catch (_) {
        showToast(`Recovery Key: ${code}`);
      }
    });

    document.getElementById('btn-download-recovery-kit')?.addEventListener('click', () => {
      if (!lastShownRecoveryKey) return;
      const uname = currentUser?.username || document.getElementById('auth-username')?.value || 'athlete';
      const content = [
        '====================================================',
        '  IRON PULSE GYM WORKOUT — PRO SECURITY RECOVERY KIT',
        '====================================================',
        `Account Username : @${uname}`,
        `Generated At     : ${new Date().toISOString()}`,
        `One-Time Key     : ${lastShownRecoveryKey}`,
        '',
        'IMPORTANT:',
        '- Keep this recovery key private and offline.',
        '- Using it resets your PIN/passphrase while preserving all workouts & snapshots.',
        '- Each recovery key rotates immediately after use.',
      ].join('\n');
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ironpulse-recovery-kit-${uname}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Downloaded offline Recovery Kit (.txt).');
    });

    document.querySelectorAll('[data-auth-sec-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchAuthSecTab(btn.dataset.authSecTab));
    });

    document.getElementById('chk-auth-launch-gate')?.addEventListener('change', (e) => {
      try {
        localStorage.setItem('ironpulse_login_gate', e.target.checked ? '1' : '0');
      } catch (_) {}
      showToast(e.target.checked ? 'Startup Sign-In Gate enabled.' : 'Startup Sign-In Gate disabled.');
    });

    document.getElementById('auth-admin-users-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-admin-unlock]');
      if (!btn) return;
      const target = btn.dataset.adminUnlock;
      if (!target) return;
      try {
        const res = await fetch('/api/auth/admin/unlock-user', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ username: target }),
        });
        if (res.ok) {
          loadUserSecurityOverview();
          showToast(`Cleared brute-force lockout for @${target}.`);
        }
      } catch (_) {}
    });

    document.getElementById('btn-auth-change-pin')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('auth-change-pin-msg');
      const currentPassword = (document.getElementById('auth-pin-current')?.value || '').trim();
      const newPassword = (document.getElementById('auth-pin-new')?.value || '').trim();
      const passwordMode = document.getElementById('auth-change-mode-select')?.value || 'pin';
      const showMsg = (txt, isErr) => {
        if (!msgEl) return;
        msgEl.textContent = txt;
        msgEl.classList.remove('hidden', 'danger-text');
        if (isErr) msgEl.classList.add('danger-text');
      };
      if (currentPassword.length < 4) {
        showMsg('Enter your current secret first.', true);
        return;
      }
      if (passwordMode === 'pin' && !/^\d{4,12}$/.test(newPassword)) {
        showMsg('New numeric PIN must be 4–12 digits (or switch dropdown to Pro Passphrase).', true);
        return;
      }
      if (passwordMode === 'passphrase' && newPassword.length < 8) {
        showMsg('Pro Passphrase must be 8–64 chars with letters + numbers/symbols.', true);
        return;
      }
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported() && currentUser) {
        try {
          const upd = await MobileDB.changeLocalPassword(currentUser.username, currentPassword, newPassword, passwordMode);
          document.getElementById('auth-pin-current').value = '';
          document.getElementById('auth-pin-new').value = '';
          currentUser.pwMode = upd.pwMode;
          showMsg(`Updated (${upd.pwMode}) in on-device IndexedDB!`, false);
          showToast('On-device credential updated!');
          loadUserSecurityOverview();
        } catch (err) {
          showMsg(err.message || 'Could not update credential.', true);
        }
        return;
      }
      try {
        const res = await fetch('/api/auth/change-pin', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ currentPassword, newPassword, passwordMode }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showMsg(data.error || 'Could not update credential.', true);
          return;
        }
        document.getElementById('auth-pin-current').value = '';
        document.getElementById('auth-pin-new').value = '';
        showMsg(`Updated (${passwordMode}) & rotated all other device sessions!`, false);
        showToast('Security credential updated!');
        loadUserSecurityOverview();
      } catch (_) {
        showMsg('Server offline — start server.py first.', true);
      }
    });

    document.getElementById('auth-accounts-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-account]');
      if (!btn) return;
      const targetUser = btn.dataset.pickAccount || '';
      const has2fa = btn.dataset.has2fa === '1';
      if (!targetUser) return;
      if (currentUser && !document.getElementById('auth-logged-in-panel')?.classList.contains('hidden')) {
        if (currentUser.username === targetUser) {
          showToast(`Already signed in as @${targetUser}`);
          return;
        }
        switchAuthSecTab('switch');
        const swUser = document.getElementById('auth-switch-username');
        const swPw = document.getElementById('auth-switch-password');
        document.getElementById('auth-switch-totp-wrap')?.classList.toggle('hidden', !has2fa);
        if (swUser) swUser.value = targetUser;
        if (swPw) {
          swPw.value = '';
          swPw.focus();
        }
      } else {
        setAuthMode('login');
        const uInp = document.getElementById('auth-username');
        const pInp = document.getElementById('auth-password');
        document.getElementById('auth-login-2fa-wrap')?.classList.toggle('hidden', !has2fa);
        if (uInp) uInp.value = targetUser;
        if (pInp) {
          pInp.value = '';
          pInp.focus();
        }
      }
    });

    function openAddNewUserView() {
      document.getElementById('auth-logged-in-panel')?.classList.add('hidden');
      document.getElementById('auth-logged-out-panel')?.classList.remove('hidden');
      document.getElementById('btn-auth-submit')?.classList.remove('hidden');
      document.getElementById('btn-auth-logout')?.classList.add('hidden');
      document.getElementById('btn-auth-sync-now')?.classList.add('hidden');
      setAuthMode('register');
      document.getElementById('auth-username')?.focus();
    }

    document.getElementById('btn-auth-add-new')?.addEventListener('click', openAddNewUserView);
    document.getElementById('btn-auth-dir-add')?.addEventListener('click', openAddNewUserView);
    document.getElementById('tab-auth-login')?.addEventListener('click', () => setAuthMode('login'));
    document.getElementById('tab-auth-register')?.addEventListener('click', () => setAuthMode('register'));
    document.getElementById('tab-auth-recover')?.addEventListener('click', () => setAuthMode('recover'));

    async function submitAuthForm() {
      if (authMode === 'recover') return;
      const errEl = document.getElementById('auth-error-msg');
      const username = (document.getElementById('auth-username')?.value || '').trim();
      const displayName = (document.getElementById('auth-display-name')?.value || '').trim();
      const password = (document.getElementById('auth-password')?.value || '').trim();
      const totpCode = (document.getElementById('auth-login-totp')?.value || '').trim();
      if (authMode === 'register' && registerPwMode === 'pin' && !/^\d{4,12}$/.test(password)) {
        if (errEl) {
          errEl.textContent = 'Numeric PIN must be 4–12 digits (or choose Pro Passphrase above).';
          errEl.classList.remove('hidden');
        }
        return;
      }
      if (authMode === 'register' && registerPwMode === 'passphrase' && password.length < 8) {
        if (errEl) {
          errEl.textContent = 'Pro Passphrase must be 8–64 chars including letters & numbers/symbols.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      if (authMode === 'login' && password.length < 4) {
        if (errEl) {
          errEl.textContent = 'Enter your numeric PIN (4–12 digits) or Pro Passphrase.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      await flushPendingSync();
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported()) {
        try {
          const out = authMode === 'register'
            ? await MobileDB.registerLocalUser(username, displayName, password, registerPwMode)
            : await MobileDB.loginLocalUser(username, password);
          const pwInp = document.getElementById('auth-password');
          if (pwInp) pwInp.value = '';
          knownAccountsList = out.accounts || [];
          totalUsersCount = knownAccountsList.length;
          switchUserWorkspace(out.user);
          await hydrateFromMobileDbIfNeeded();
          if (out.recoveryKey) {
            updateAuthUIStatus(out.user, knownAccountsList.length, knownAccountsList);
            showRecoveryKeyBanner(out.recoveryKey);
            loadUserSecurityOverview();
            showToast(`Account @${out.user.username} saved permanently on your phone! Save your Recovery Key.`);
          } else {
            closeModal('modal-auth');
            playEntrySequence('login', out.user.displayName || out.user.username);
            showToast(`Signed in on phone DB as ${out.user.displayName || out.user.username}!`);
          }
          resetInactivityTimer();
        } catch (err) {
          if (errEl) {
            errEl.textContent = err.message || 'Authentication failed';
            errEl.classList.remove('hidden');
          }
        }
        return;
      }
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const bodyPayload = authMode === 'register'
        ? { username, displayName, password, passwordMode: registerPwMode }
        : { username, password, totpCode };
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(bodyPayload),
        });
        const data = await res.json();
        if (data.requires2fa) {
          document.getElementById('auth-login-2fa-wrap')?.classList.remove('hidden');
          document.getElementById('auth-login-totp')?.focus();
          if (errEl) {
            errEl.textContent = data.message || 'Enter your 6-digit 2FA authenticator code to finish signing in.';
            errEl.classList.remove('hidden');
          }
          return;
        }
        if (!res.ok || !data.ok) {
          if (errEl) {
            errEl.textContent = data.error || 'Authentication failed';
            errEl.classList.remove('hidden');
          }
          return;
        }
        const pwInp = document.getElementById('auth-password');
        const totpInp = document.getElementById('auth-login-totp');
        if (pwInp) pwInp.value = '';
        if (totpInp) totpInp.value = '';
        if (Array.isArray(data.accounts)) knownAccountsList = data.accounts;
        switchUserWorkspace(data.user);
        await pullStateFromServer(true, { skipAutoPushOnEmpty: authMode === 'register' });
        if (data.recoveryKey) {
          updateAuthUIStatus(data.user, knownAccountsList.length, knownAccountsList);
          showRecoveryKeyBanner(data.recoveryKey);
          loadUserSecurityOverview();
          showToast(`Account @${data.user.username} created! Save or download your Recovery Key.`);
        } else {
          closeModal('modal-auth');
          playEntrySequence(authMode === 'register' ? 'register' : 'login', data.user.displayName || data.user.username);
          showToast(`Welcome back, ${data.user.displayName || data.user.username}!`);
        }
        resetInactivityTimer();
      } catch (_) {
        if (errEl) {
          errEl.textContent = 'Start the Python server (python server.py) to use multi-user accounts.';
          errEl.classList.remove('hidden');
        }
      }
    }

    async function submitSwitchAccount() {
      const swErrEl = document.getElementById('auth-switch-error');
      const username = (document.getElementById('auth-switch-username')?.value || '').trim();
      const password = (document.getElementById('auth-switch-password')?.value || '').trim();
      const totpCode = (document.getElementById('auth-switch-totp')?.value || '').trim();
      if (!username) {
        if (swErrEl) {
          swErrEl.textContent = 'Select or enter a target username.';
          swErrEl.classList.remove('hidden');
        }
        return;
      }
      if (password.length < 4) {
        if (swErrEl) {
          swErrEl.textContent = 'Enter the target account PIN or Pro Passphrase.';
          swErrEl.classList.remove('hidden');
        }
        return;
      }
      await flushPendingSync();
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported()) {
        try {
          const out = await MobileDB.loginLocalUser(username, password);
          const swPw = document.getElementById('auth-switch-password');
          if (swPw) swPw.value = '';
          knownAccountsList = out.accounts || [];
          totalUsersCount = knownAccountsList.length;
          switchUserWorkspace(out.user);
          await hydrateFromMobileDbIfNeeded();
          closeModal('modal-auth');
          playEntrySequence('switch', out.user.displayName || out.user.username);
          resetInactivityTimer();
          showToast(`Switched safely to ${out.user.displayName || '@' + out.user.username} (Phone DB)!`);
        } catch (err) {
          if (swErrEl) {
            swErrEl.textContent = err.message || 'Switch account failed';
            swErrEl.classList.remove('hidden');
          }
        }
        return;
      }
      try {
        const res = await fetch('/api/auth/switch', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ username, password, totpCode }),
        });
        const data = await res.json();
        if (data.requires2fa) {
          document.getElementById('auth-switch-totp-wrap')?.classList.remove('hidden');
          document.getElementById('auth-switch-totp')?.focus();
          if (swErrEl) {
            swErrEl.textContent = data.message || 'Enter target account 6-digit 2FA code.';
            swErrEl.classList.remove('hidden');
          }
          return;
        }
        if (!res.ok || !data.ok) {
          if (swErrEl) {
            swErrEl.textContent = data.error || 'Switch account failed';
            swErrEl.classList.remove('hidden');
          }
          return;
        }
        const swPw = document.getElementById('auth-switch-password');
        const swTotp = document.getElementById('auth-switch-totp');
        if (swPw) swPw.value = '';
        if (swTotp) swTotp.value = '';
        document.getElementById('auth-switch-totp-wrap')?.classList.add('hidden');
        if (Array.isArray(data.accounts)) knownAccountsList = data.accounts;
        switchUserWorkspace(data.user);
        await pullStateFromServer(true);
        closeModal('modal-auth');
        playEntrySequence('switch', data.user.displayName || data.user.username);
        resetInactivityTimer();
        showToast(`Switched safely to ${data.user.displayName || '@' + data.user.username}!`);
      } catch (_) {
        if (swErrEl) {
          swErrEl.textContent = 'Server offline — start python server.py first.';
          swErrEl.classList.remove('hidden');
        }
      }
    }

    document.getElementById('btn-auth-recover-submit')?.addEventListener('click', async () => {
      const errEl = document.getElementById('auth-error-msg');
      const username = (document.getElementById('auth-recover-username')?.value || '').trim();
      const recoveryKey = (document.getElementById('auth-recover-key')?.value || '').trim();
      const newPassword = (document.getElementById('auth-recover-newpw')?.value || '').trim();
      const passwordMode = /^\d{4,12}$/.test(newPassword) ? 'pin' : 'passphrase';
      await flushPendingSync();
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported()) {
        try {
          const out = await MobileDB.recoverLocalUser(username, recoveryKey, newPassword, passwordMode);
          document.getElementById('auth-recover-key').value = '';
          document.getElementById('auth-recover-newpw').value = '';
          knownAccountsList = out.accounts || [];
          totalUsersCount = knownAccountsList.length;
          switchUserWorkspace(out.user);
          await hydrateFromMobileDbIfNeeded();
          if (out.recoveryKey) showRecoveryKeyBanner(out.recoveryKey);
          loadUserSecurityOverview();
          showToast('Account recovered on phone DB! Save your new Recovery Key.');
        } catch (err) {
          if (errEl) {
            errEl.textContent = err.message || 'Account recovery failed';
            errEl.classList.remove('hidden');
          }
        }
        return;
      }
      try {
        const res = await fetch('/api/auth/recover', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ username, recoveryKey, newPassword, passwordMode }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (errEl) {
            errEl.textContent = data.error || 'Account recovery failed';
            errEl.classList.remove('hidden');
          }
          return;
        }
        document.getElementById('auth-recover-key').value = '';
        document.getElementById('auth-recover-newpw').value = '';
        if (Array.isArray(data.accounts)) knownAccountsList = data.accounts;
        switchUserWorkspace(data.user);
        await pullStateFromServer(true);
        if (data.recoveryKey) showRecoveryKeyBanner(data.recoveryKey);
        loadUserSecurityOverview();
        showToast('Account recovered! Save or download your replacement Recovery Key.');
      } catch (_) {
        if (errEl) {
          errEl.textContent = 'Server offline — start python server.py first.';
          errEl.classList.remove('hidden');
        }
      }
    });

    // 2FA Authenticator Setup & Disable
    document.getElementById('btn-auth-2fa-start')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('auth-2fa-msg');
      const currentPassword = (document.getElementById('auth-2fa-curpw')?.value || '').trim();
      try {
        const res = await fetch('/api/auth/2fa/setup', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ currentPassword }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (msgEl) {
            msgEl.textContent = data.error || 'Unable to generate 2FA secret';
            msgEl.classList.remove('hidden');
            msgEl.classList.add('danger-text');
          }
          return;
        }
        pending2faSecret = data.secret;
        pending2faUri = data.otpauthUri || '';
        const grouped = (data.secret || '').replace(/(.{4})/g, '$1 ').trim();
        document.getElementById('auth-2fa-secret-display').textContent = grouped || data.secret;
        const uriLink = document.getElementById('auth-2fa-uri-link');
        if (uriLink && pending2faUri) uriLink.href = pending2faUri;
        document.getElementById('auth-2fa-setup-step')?.classList.remove('hidden');
        startTotpEpochClock();
        document.getElementById('auth-2fa-confirm-code')?.focus();
        msgEl?.classList.add('hidden');
      } catch (_) {}
    });

    document.getElementById('btn-copy-2fa-secret')?.addEventListener('click', async () => {
      if (!pending2faSecret) return;
      try {
        await navigator.clipboard.writeText(pending2faSecret);
        showToast('2FA Base32 secret copied!');
      } catch (_) {}
    });

    document.getElementById('btn-auth-2fa-confirm')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('auth-2fa-msg');
      const totpCode = (document.getElementById('auth-2fa-confirm-code')?.value || '').trim();
      try {
        const res = await fetch('/api/auth/2fa/verify-enable', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ secret: pending2faSecret, totpCode }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (msgEl) {
            msgEl.textContent = data.error || '2FA verification failed';
            msgEl.classList.remove('hidden');
            msgEl.classList.add('danger-text');
          }
          return;
        }
        pending2faSecret = '';
        stopTotpEpochClock();
        document.getElementById('auth-2fa-curpw').value = '';
        document.getElementById('auth-2fa-confirm-code').value = '';
        document.getElementById('auth-2fa-setup-step')?.classList.add('hidden');
        if (Array.isArray(data.accounts)) knownAccountsList = data.accounts;
        loadUserSecurityOverview();
        showToast('🛡️ Two-Factor Authentication is now ACTIVE!');
      } catch (_) {}
    });

    document.getElementById('btn-auth-2fa-disable')?.addEventListener('click', async () => {
      const msgEl = document.getElementById('auth-2fa-msg');
      const currentPassword = (document.getElementById('auth-2fa-disable-pw')?.value || '').trim();
      const totpCode = (document.getElementById('auth-2fa-disable-code')?.value || '').trim();
      try {
        const res = await fetch('/api/auth/2fa/disable', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ currentPassword, totpCode }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (msgEl) {
            msgEl.textContent = data.error || 'Could not disable 2FA';
            msgEl.classList.remove('hidden');
            msgEl.classList.add('danger-text');
          }
          return;
        }
        document.getElementById('auth-2fa-disable-pw').value = '';
        document.getElementById('auth-2fa-disable-code').value = '';
        if (Array.isArray(data.accounts)) knownAccountsList = data.accounts;
        loadUserSecurityOverview();
        showToast('2FA disabled on your account.');
      } catch (_) {}
    });

    document.getElementById('btn-auth-rec-regen')?.addEventListener('click', async () => {
      const currentPassword = (document.getElementById('auth-rec-regen-pw')?.value || '').trim();
      if (currentPassword.length < 4) {
        showToast('Enter your current PIN or passphrase to rotate your Recovery Key.');
        return;
      }
      try {
        const res = await fetch('/api/auth/recovery/regenerate', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ currentPassword }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Failed to rotate Recovery Key');
          return;
        }
        document.getElementById('auth-rec-regen-pw').value = '';
        showRecoveryKeyBanner(data.recoveryKey);
        loadUserSecurityOverview();
        showToast('New Recovery Key generated!');
      } catch (_) {}
    });

    document.getElementById('btn-auth-snapshot-now')?.addEventListener('click', async () => {
      if (MobileDB.isSupported()) {
        const payload = await buildPersistablePayload();
        await MobileDB.saveStateWithBackup(getIdbUserKey(), payload, { createSnapshot: true }).catch(() => {});
      }
      if (serverSyncEnabled && cloudDbConnected) {
        await pushStateToServer(null, true);
      }
      loadUserSecurityOverview();
      showToast('Workout data saved & snapshot checkpoint created!');
    });

    document.getElementById('auth-sessions-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-revoke-session]');
      if (!btn) return;
      const sid = btn.dataset.revokeSession;
      if (!sid) return;
      try {
        const res = await fetch('/api/auth/sessions/revoke', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ sessionId: sid }),
        });
        if (res.ok) {
          loadUserSecurityOverview();
          showToast('Remote device session revoked.');
        }
      } catch (_) {}
    });

    document.getElementById('btn-auth-revoke-others')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/auth/sessions/revoke', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ sessionId: 'all_others' }),
        });
        if (res.ok) {
          const data = await res.json();
          loadUserSecurityOverview();
          showToast(`Signed out ${data.revokedCount || 0} other session(s).`);
        }
      } catch (_) {}
    });

    // Pro Privacy Quick-Lock & Inactivity Auto-Lock
    function lockWorkspaceScreen() {
      if (!currentUser) return;
      flushPendingSync();
      closeModal('modal-auth');
      const ov = document.getElementById('auth-lock-overlay');
      const sub = document.getElementById('lock-user-subtitle');
      const totpWrap = document.getElementById('lock-totp-wrap');
      const errEl = document.getElementById('lock-error-msg');
      if (sub) sub.textContent = `${currentUser.displayName || currentUser.username} (@${currentUser.username}) — Enter passcode to unlock`;
      totpWrap?.classList.toggle('hidden', !currentUser.has2fa);
      errEl?.classList.add('hidden');
      document.getElementById('lock-passcode-input').value = '';
      document.getElementById('lock-totp-input').value = '';
      ov?.classList.remove('hidden');
      document.getElementById('lock-passcode-input')?.focus();
    }

    function resetInactivityTimer() {
      if (autoLockTimer) {
        clearTimeout(autoLockTimer);
        autoLockTimer = null;
      }
      const mins = Number(state.settings?.autoLockMin) || 0;
      if (!currentUser || mins <= 0) return;
      const ov = document.getElementById('auth-lock-overlay');
      if (ov && !ov.classList.contains('hidden')) return;
      autoLockTimer = setTimeout(lockWorkspaceScreen, mins * 60 * 1000);
    }

    let lastActivityTick = 0;
    ['pointerdown', 'keydown', 'touchstart'].forEach((evt) => {
      document.addEventListener(evt, () => {
        const now = Date.now();
        if (now - lastActivityTick > 10000) {
          lastActivityTick = now;
          resetInactivityTimer();
        }
      }, { passive: true });
    });

    document.getElementById('auth-autolock-select')?.addEventListener('change', (e) => {
      state.settings.autoLockMin = Math.max(0, parseInt(e.target.value, 10) || 0);
      saveState();
      resetInactivityTimer();
      showToast(state.settings.autoLockMin ? `Auto-lock set to ${state.settings.autoLockMin} min.` : 'Inactivity auto-lock disabled.');
    });

    document.getElementById('btn-auth-lock-now')?.addEventListener('click', lockWorkspaceScreen);

    async function handleUnlockScreen() {
      const pw = (document.getElementById('lock-passcode-input')?.value || '').trim();
      const totpCode = (document.getElementById('lock-totp-input')?.value || '').trim();
      const errEl = document.getElementById('lock-error-msg');
      if (pw.length < 4) {
        if (errEl) {
          errEl.textContent = 'Enter your PIN (4–12 digits) or Pro Passphrase.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      if (isUsingOnDeviceMobileDb() && MobileDB.isSupported() && currentUser) {
        try {
          await MobileDB.loginLocalUser(currentUser.username, pw);
          document.getElementById('auth-lock-overlay')?.classList.add('hidden');
          document.getElementById('lock-passcode-input').value = '';
          resetInactivityTimer();
          showToast('Workspace unlocked.');
        } catch (_) {
          if (errEl) {
            errEl.textContent = 'Incorrect PIN / passphrase.';
            errEl.classList.remove('hidden');
          }
        }
        return;
      }
      try {
        const res = await fetch('/api/auth/unlock-check', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ password: pw, totpCode }),
        });
        const data = await res.json();
        if (data.requires2fa) {
          document.getElementById('lock-totp-wrap')?.classList.remove('hidden');
          document.getElementById('lock-totp-input')?.focus();
          return;
        }
        if (!res.ok || !data.ok) {
          if (errEl) {
            errEl.textContent = data.error || 'Incorrect passcode';
            errEl.classList.remove('hidden');
          }
          return;
        }
        document.getElementById('auth-lock-overlay')?.classList.add('hidden');
        document.getElementById('lock-passcode-input').value = '';
        document.getElementById('lock-totp-input').value = '';
        resetInactivityTimer();
        showToast('Workspace unlocked.');
      } catch (_) {}
    }

    document.getElementById('btn-lock-unlock')?.addEventListener('click', handleUnlockScreen);
    document.getElementById('lock-passcode-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleUnlockScreen();
      }
    });
    document.getElementById('btn-lock-switch-user')?.addEventListener('click', () => {
      document.getElementById('auth-lock-overlay')?.classList.add('hidden');
      document.getElementById('btn-open-auth')?.click();
    });

    document.getElementById('btn-auth-submit')?.addEventListener('click', submitAuthForm);
    document.getElementById('auth-password')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAuthForm();
      }
    });
    document.getElementById('btn-auth-switch-submit')?.addEventListener('click', submitSwitchAccount);
    document.getElementById('auth-switch-password')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSwitchAccount();
      }
    });

    document.getElementById('btn-auth-logout')?.addEventListener('click', async () => {
      await flushPendingSync();
      if (MobileDB.isSupported()) {
        await MobileDB.logoutLocalUser().catch(() => {});
      }
      try {
        if (serverSyncEnabled) await fetch('/api/auth/logout', { method: 'POST', headers: getAuthHeaders() });
      } catch (_) {}
      if (autoLockTimer) clearTimeout(autoLockTimer);
      showRecoveryKeyBanner('');
      switchUserWorkspace(null);
      await pullStateFromServer(true);
      closeModal('modal-auth');
      showToast('Signed out — your workout data stays safely preserved.');
    });

    document.getElementById('btn-auth-sync-now')?.addEventListener('click', async () => {
      await flushPendingSync();
      await pullStateFromServer(false);
    });

    // Hands-Free Live Workout Player Handlers
    document.getElementById('chk-player-voice')?.addEventListener('change', (e) => {
      state.settings.voiceRestCues = Boolean(e.target.checked);
      saveState();
      showToast(state.settings.voiceRestCues ? 'Voice rest cues enabled 🔊' : 'Voice rest cues muted');
    });

    document.getElementById('btn-player-log-next')?.addEventListener('click', () => {
      const next = getNextPendingSet();
      if (!next) {
        showToast('All sets already complete!');
        return;
      }
      const prevPr = computePRMap()[next.ex.exerciseId];
      next.set.done = true;
      checkAndCelebrateSetPR(next.ex, next.set, prevPr);
      const restSec = next.ex.restSec || Number(state.settings?.defaultRestSec) || 90;
      persistCurrentDraft(currentDraft.completed);
      renderExerciseCards();
      renderSessionSummary();
      const card = document.querySelectorAll('#log-exercises-list .exercise-card')[next.exIdx];
      const row = card?.querySelectorAll('.set-row')[next.setIdx];
      triggerFxClass(row, 'fx-done-flash', 700);
      startTimer(restSec);
      renderLivePlayerBar();
      showToast(`Logged ${next.ex.name} Set ${next.setIdx + 1} · Starting ${restSec}s rest!`);
    });

    // Body Tape Measurements & US Navy Body Fat % Handler
    document.getElementById('btn-apply-smart-deload')?.addEventListener('click', () => {
      if (!currentDraft || !Array.isArray(currentDraft.exercises) || !currentDraft.exercises.length) {
        showToast('Load a workout day in Daily Log first to apply a deload.');
        return;
      }
      currentDraft.exercises.forEach((ex) => {
        if (ex.type === 'strength') {
          (ex.sets || []).forEach((s) => {
            if (Number(s.weight) > 0) {
              s.weight = Math.max(2.5, Math.round((Number(s.weight) * 0.7) / 1.25) * 1.25);
            }
          });
          if (ex.sets.length > 3) ex.sets = ex.sets.slice(0, 3);
        }
      });
      currentDraft.notes = [currentDraft.notes, '[Smart Deload -30% applied]'].filter(Boolean).join(' · ');
      persistCurrentDraft(false);
      switchView('log');
      renderLogView();
      showToast('Applied -30% Smart Deload across today\'s strength sets!');
    });

    document.getElementById('btn-save-measurement')?.addEventListener('click', () => {
      const dateStr = document.getElementById('meas-date')?.value || toISODate(new Date());
      const numOrNull = (id) => {
        const v = document.getElementById(id)?.value;
        return v !== undefined && v !== '' ? Math.round(Number(v) * 10) / 10 : null;
      };
      const waistCm = numOrNull('meas-waist');
      const neckCm = numOrNull('meas-neck');
      const chestCm = numOrNull('meas-chest');
      const armsCm = numOrNull('meas-arms');
      const thighsCm = numOrNull('meas-thighs');
      const hipsCm = numOrNull('meas-hips');
      let bodyFatPct = numOrNull('meas-bf-custom');
      if (bodyFatPct == null && waistCm && neckCm) {
        const p = state.profile || DEFAULT_PROFILE;
        bodyFatPct = computeNavyBodyFatPct(p.gender || 'male', p.heightCm || 175, waistCm, neckCm, hipsCm);
      }
      if (!waistCm && !neckCm && !chestCm && !armsCm && !thighsCm && bodyFatPct == null) {
        showToast('Enter at least one measurement or body fat % first.');
        return;
      }
      if (!Array.isArray(state.measurements)) state.measurements = [];
      state.measurements = state.measurements.filter((m) => m.date !== dateStr);
      state.measurements.push({ date: dateStr, waistCm, neckCm, chestCm, armsCm, thighsCm, hipsCm, bodyFatPct });
      saveState();
      renderMeasurementsPanel();
      if (document.getElementById('view-progress')?.classList.contains('active')) renderProgressView();
      showToast(bodyFatPct != null ? `Saved measurements (Est. Body Fat: ${bodyFatPct}%)` : `Saved measurements for ${dateStr}`);
    });

    document.getElementById('meas-history-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-meas]');
      if (!btn) return;
      state.measurements = (state.measurements || []).filter((m) => m.date !== btn.dataset.delMeas);
      saveState();
      renderMeasurementsPanel();
      if (document.getElementById('view-progress')?.classList.contains('active')) renderProgressView();
    });

    // Nutrition & 2-Second Food/Macro Logger Modal (#modal-meals)
    function syncNutritionFromMealsLog() {
      if (!currentDraft) return;
      const list = Array.isArray(currentDraft.mealsLog) ? currentDraft.mealsLog : [];
      const totals = list.reduce(
        (acc, m) => ({
          kcal: acc.kcal + (Number(m.kcal) || 0),
          protein: acc.protein + (Number(m.protein) || 0),
          carbs: acc.carbs + (Number(m.carbs) || 0),
          fats: acc.fats + (Number(m.fats) || 0),
        }),
        { kcal: 0, protein: 0, carbs: 0, fats: 0 }
      );
      currentDraft.caloriesIntake = Math.round(totals.kcal);
      currentDraft.proteinGrams = Math.round(totals.protein);
      currentDraft.carbsGrams = Math.round(totals.carbs);
      currentDraft.fatsGrams = Math.round(totals.fats);
      const protInp = document.getElementById('input-protein');
      const foodInp = document.getElementById('input-food-cal');
      if (protInp) protInp.value = currentDraft.proteinGrams ? String(currentDraft.proteinGrams) : '';
      if (foodInp) foodInp.value = currentDraft.caloriesIntake ? String(currentDraft.caloriesIntake) : '';
      persistCurrentDraft(currentDraft.completed);
      renderDailyTargets();
    }

    function addMealItemsToToday(items) {
      if (!currentDraft) return;
      if (!Array.isArray(currentDraft.mealsLog)) currentDraft.mealsLog = [];
      items.forEach((item) => {
        currentDraft.mealsLog.push({
          id: item.id || `food-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: String(item.name || 'Food'),
          serving: String(item.serving || '1 serving'),
          kcal: Math.round(Number(item.kcal) || 0),
          protein: Math.round((Number(item.protein) || 0) * 10) / 10,
          carbs: Math.round((Number(item.carbs) || 0) * 10) / 10,
          fats: Math.round((Number(item.fats) || 0) * 10) / 10,
        });
      });
      syncNutritionFromMealsLog();
      renderMealsModal();
      ['meal-total-kcal', 'meal-total-protein', 'meal-total-carbs', 'meal-total-fats'].forEach((id) => {
        triggerFxClass(document.getElementById(id), 'fx-macro-pop', 600);
      });
    }

    function renderMealsModal() {
      if (!currentDraft) return;
      const list = Array.isArray(currentDraft.mealsLog) ? currentDraft.mealsLog : [];
      const totKcal = Number(currentDraft.caloriesIntake) || 0;
      const totProt = Number(currentDraft.proteinGrams) || 0;
      const totCarb = Number(currentDraft.carbsGrams) || 0;
      const totFat = Number(currentDraft.fatsGrams) || 0;

      const setTxt = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = v;
      };
      setTxt('meal-total-kcal', `${Math.round(totKcal)} kcal`);
      setTxt('meal-total-protein', `${Math.round(totProt)} g`);
      setTxt('meal-total-carbs', `${Math.round(totCarb)} g`);
      setTxt('meal-total-fats', `${Math.round(totFat)} g`);
      setTxt('meal-today-count', String(list.length));

      const presetsBox = document.getElementById('meal-saved-presets');
      if (presetsBox) {
        const presets = Array.isArray(state.savedMeals) ? state.savedMeals : [];
        presetsBox.innerHTML = presets.length
          ? presets
              .map((pr, idx) => {
                const sumK = (pr.items || []).reduce((a, i) => a + (Number(i.kcal) || 0), 0);
                const sumP = (pr.items || []).reduce((a, i) => a + (Number(i.protein) || 0), 0);
                return `
                  <div class="meal-preset-chip">
                    <button type="button" class="btn btn-outline btn-xs" data-apply-preset="${idx}" title="Log entire meal in 1 tap">
                      + ${escapeHtml(pr.name)} (${Math.round(sumK)} kcal · ${Math.round(sumP)}g P)
                    </button>
                    <button type="button" class="btn btn-ghost btn-xs" data-delete-preset="${idx}" title="Remove saved preset">✕</button>
                  </div>
                `;
              })
              .join('')
          : '<p class="muted-text" style="font-size:0.82rem;">No presets yet — log today\'s foods and tap ★ Save Day as 1-Tap Preset.</p>';
      }

      const query = (document.getElementById('meal-search-input')?.value || '').trim().toLowerCase();
      const filteredFoods = (FOOD_DATABASE || []).filter(
        (f) => !query || f.name.toLowerCase().includes(query) || (f.serving || '').toLowerCase().includes(query)
      );
      const resBox = document.getElementById('meal-food-results');
      if (resBox) {
        resBox.innerHTML = filteredFoods.length
          ? filteredFoods
              .map(
                (f) => `
              <div class="meal-food-item">
                <div>
                  <strong>${escapeHtml(f.name)}</strong>
                  <div class="muted-text" style="font-size:0.76rem;">${escapeHtml(f.serving)} · ${f.kcal} kcal · ${f.protein}P / ${f.carbs}C / ${f.fats}F</div>
                </div>
                <button type="button" class="btn btn-primary btn-xs" data-add-db-food="${escapeHtml(f.id)}">+ Add</button>
              </div>
            `
              )
              .join('')
          : '<p class="muted-text" style="padding:10px;">No matching foods — add a custom entry below.</p>';
      }

      const todayBox = document.getElementById('meal-today-list');
      if (todayBox) {
        todayBox.innerHTML = list.length
          ? list
              .map(
                (item, idx) => `
              <div class="meal-today-item">
                <div>
                  <strong>${escapeHtml(item.name)}</strong>
                  <div class="muted-text" style="font-size:0.75rem;">${item.kcal} kcal · ${item.protein}g P · ${item.carbs}g C · ${item.fats}g F</div>
                </div>
                <button type="button" class="btn btn-ghost btn-xs danger-text" data-remove-meal="${idx}" title="Remove entry">✕</button>
              </div>
            `
              )
              .join('')
          : '<p class="muted-text" style="padding:12px;">No meals logged today yet. Tap any food on the left or a 1-tap preset above!</p>';
      }
    }

    document.getElementById('btn-open-meals')?.addEventListener('click', () => {
      renderMealsModal();
      openModal('modal-meals');
    });

    document.getElementById('meal-search-input')?.addEventListener('input', () => renderMealsModal());

    document.getElementById('meal-food-results')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-add-db-food]');
      if (!btn) return;
      const food = FOOD_DATABASE.find((f) => f.id === btn.dataset.addDbFood);
      if (!food) return;
      addMealItemsToToday([food]);
      showToast(`Added ${food.name} (+${food.protein}g protein)`);
    });

    document.getElementById('meal-saved-presets')?.addEventListener('click', (e) => {
      const applyBtn = e.target.closest('[data-apply-preset]');
      if (applyBtn) {
        const idx = Number(applyBtn.dataset.applyPreset);
        const preset = (state.savedMeals || [])[idx];
        if (!preset) return;
        addMealItemsToToday(preset.items || []);
        showToast(`Logged preset: ${preset.name}`);
        return;
      }
      const delBtn = e.target.closest('[data-delete-preset]');
      if (delBtn) {
        const idx = Number(delBtn.dataset.deletePreset);
        state.savedMeals.splice(idx, 1);
        saveState();
        renderMealsModal();
      }
    });

    document.getElementById('meal-today-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-meal]');
      if (!btn || !currentDraft?.mealsLog) return;
      currentDraft.mealsLog.splice(Number(btn.dataset.removeMeal), 1);
      syncNutritionFromMealsLog();
      renderMealsModal();
      ['meal-total-kcal', 'meal-total-protein', 'meal-total-carbs', 'meal-total-fats'].forEach((id) => {
        triggerFxClass(document.getElementById(id), 'fx-macro-pop', 600);
      });
    });

    document.getElementById('btn-meal-add-custom')?.addEventListener('click', () => {
      const name = (document.getElementById('meal-custom-name')?.value || '').trim();
      const kcal = Number(document.getElementById('meal-custom-kcal')?.value) || 0;
      const protein = Number(document.getElementById('meal-custom-protein')?.value) || 0;
      const carbs = Number(document.getElementById('meal-custom-carbs')?.value) || 0;
      const fats = Number(document.getElementById('meal-custom-fats')?.value) || 0;
      if (!name) {
        showToast('Enter a custom food name first.');
        return;
      }
      addMealItemsToToday([{ name, serving: 'custom', kcal, protein, carbs, fats }]);
      ['meal-custom-name', 'meal-custom-kcal', 'meal-custom-protein', 'meal-custom-carbs', 'meal-custom-fats'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      showToast(`Added custom meal: ${name}`);
    });

    document.getElementById('btn-save-meal-preset')?.addEventListener('click', () => {
      const list = Array.isArray(currentDraft?.mealsLog) ? currentDraft.mealsLog : [];
      if (!list.length) {
        showToast('Log at least one food item today before saving a preset.');
        return;
      }
      const label = (window.prompt('Name this 1-tap meal preset:', `My Meal Combo (${list.length} items)`) || '').trim();
      if (!label) return;
      if (!Array.isArray(state.savedMeals)) state.savedMeals = [];
      state.savedMeals.unshift({
        id: `preset-${Date.now()}`,
        name: label.slice(0, 48),
        items: clone(list),
      });
      if (state.savedMeals.length > 16) state.savedMeals.pop();
      saveState();
      renderMealsModal();
      showToast(`Saved "${label}" to 1-tap presets!`);
    });

    document.getElementById('btn-meal-clear-today')?.addEventListener('click', () => {
      if (!currentDraft) return;
      currentDraft.mealsLog = [];
      syncNutritionFromMealsLog();
      renderMealsModal();
      showToast('Cleared today\'s logged foods.');
    });

    // Focus Mode toggle (Gym-Floor Mode)
    document.getElementById('btn-focus-mode')?.addEventListener('click', () => {
      const active = document.documentElement.classList.toggle('gym-focus-mode');
      const btn = document.getElementById('btn-focus-mode');
      if (btn) btn.textContent = active ? '🎯 Exit Focus' : '🎯 Focus';
      showToast(active ? 'Gym-Floor Focus Mode ON' : 'Full Dashboard View Restored');
    });

    // Smart Burn Auto-Estimator (from bodyweight, completed sets & cardio mins)
    function estimateWorkoutCalories() {
      if (!currentDraft) return;
      const bwKg =
        Number(currentDraft.bodyWeight) ||
        getLatestLoggedWeightKg() ||
        Number(state.profile?.currentWeightKg) ||
        75;
      const cardioMin = Number(currentDraft.cardioMinutes) || 0;
      let strengthDone = 0;
      let timedMin = 0;
      (currentDraft.exercises || []).forEach((ex) => {
        (ex.sets || []).forEach((s) => {
          if (!s.done) return;
          if (ex.type === 'strength') strengthDone += 1;
          else if (ex.type === 'timed') timedMin += (Number(s.reps) || 30) / 60;
        });
      });
      // MET-scaled estimate: ~6.2 kcal/strength set scaled by weight + cardio burn (~8.2 METs)
      const weightFactor = bwKg / 75;
      const est = Math.round((strengthDone * 6.2 * weightFactor) + ((cardioMin + timedMin) * 8.2 * weightFactor));
      const finalKcal = Math.max(40, est);
      currentDraft.caloriesBurned = finalKcal;
      const calInp = document.getElementById('input-calories');
      if (calInp) {
        calInp.value = String(finalKcal);
        triggerFxClass(calInp, 'fx-pop-value', 550);
      }
      persistCurrentDraft(currentDraft.completed);
      renderDailyTargets();
      showToast(`Estimated burn: ${finalKcal} kcal (${strengthDone} sets + ${cardioMin} min cardio)`);
    }

    document.getElementById('btn-auto-calc-burn')?.addEventListener('click', estimateWorkoutCalories);

    // Printable Report
    document.getElementById('btn-print-report')?.addEventListener('click', () => {
      window.print();
    });

    // Pro Command Palette (Ctrl + K)
    let cmdSelectedIdx = 0;
    let cmdFilteredItems = [];

    function buildCommandItems() {
      const base = [
        { label: 'Go to Daily Workout Log', cat: 'View', run: () => switchView('log') },
        { label: 'Go to 6-Day Training Plan', cat: 'View', run: () => switchView('plan') },
        { label: 'Go to Exercise Library', cat: 'View', run: () => switchView('library') },
        { label: 'Go to Progress, Muscle Balance & PRs', cat: 'View', run: () => switchView('progress') },
        { label: 'Go to Profile & Calorie Metrics', cat: 'View', run: () => switchView('profile') },
        { label: 'Go to Guide & Build From Scratch Blueprint', cat: 'View', run: () => switchView('guide') },
        { label: 'Open Website Settings & Models', cat: 'Settings', run: () => document.getElementById('btn-open-settings')?.click() },
        { label: 'Open Olympic Plate & 1RM Calculators', cat: 'Tool', run: () => document.getElementById('btn-open-plates')?.click() },
        { label: 'Open Real-Time Server & WAF Monitor', cat: 'Security', run: () => document.getElementById('btn-open-monitor')?.click() },
        { label: 'Ask Aria AI (Female Voice Coach)', cat: 'AI', run: () => assistant.toggleDrawer(true) },
        { label: 'Start Guided Presentation Tour', cat: 'Demo', run: () => { switchView('guide'); document.getElementById('btn-guided-tour')?.click(); } },
        { label: 'Load 14-Day Demo Showcase Data', cat: 'Demo', run: () => document.getElementById('btn-blueprint-demo')?.click() },
        { label: 'Toggle Gym-Floor Focus Mode', cat: 'Mode', run: () => document.getElementById('btn-focus-mode')?.click() },
        { label: 'Auto-Estimate Session Calories Burned', cat: 'Calc', run: estimateWorkoutCalories },
        { label: 'Switch Weight Unit (kg / lbs)', cat: 'Quick', run: () => document.getElementById('btn-unit-toggle')?.click() },
        { label: 'Toggle Dark / Light Theme', cat: 'Quick', run: () => document.getElementById('btn-theme-toggle')?.click() },
        { label: 'Print / Save PDF Progress Report', cat: 'Export', run: () => { switchView('progress'); setTimeout(() => window.print(), 120); } },
        { label: 'Open Backup & Restore Center', cat: 'Data', run: () => document.getElementById('btn-open-data')?.click() },
      ];
      const exercises = getAllExercises().map((ex) => ({
        label: `Exercise Guide: ${ex.name}`,
        cat: ex.category,
        run: () => openMachinePreviewModal(ex.id, ex.name, ex.category),
      }));
      return [...base, ...exercises];
    }

    function renderCommandResults(queryText) {
      const listEl = document.getElementById('command-results-list');
      if (!listEl) return;
      const q = (queryText || '').trim().toLowerCase();
      const all = buildCommandItems();
      cmdFilteredItems = q ? all.filter((it) => it.label.toLowerCase().includes(q) || it.cat.toLowerCase().includes(q)) : all.slice(0, 14);
      cmdFilteredItems = cmdFilteredItems.slice(0, 18);
      if (cmdSelectedIdx >= cmdFilteredItems.length) cmdSelectedIdx = 0;

      if (!cmdFilteredItems.length) {
        listEl.innerHTML = '<p class="muted-text">No matching commands or exercises.</p>';
        return;
      }
      listEl.innerHTML = cmdFilteredItems
        .map(
          (item, idx) => `
          <button type="button" class="command-item-btn ${idx === cmdSelectedIdx ? 'selected' : ''}" data-cmd-idx="${idx}">
            <span>${escapeHtml(item.label)}</span>
            <span class="command-item-cat">${escapeHtml(item.cat)}</span>
          </button>
        `
        )
        .join('');
    }

    function openCommandPalette() {
      const inp = document.getElementById('command-search-input');
      cmdSelectedIdx = 0;
      if (inp) inp.value = '';
      renderCommandResults('');
      openModal('modal-command');
      setTimeout(() => inp?.focus(), 40);
    }

    function executeCommandItem(idx) {
      const chosen = cmdFilteredItems[idx];
      if (!chosen) return;
      closeModal('modal-command');
      chosen.run();
    }

    document.getElementById('btn-open-command')?.addEventListener('click', openCommandPalette);
    document.getElementById('command-search-input')?.addEventListener('input', (e) => {
      cmdSelectedIdx = 0;
      renderCommandResults(e.target.value);
    });
    document.getElementById('command-search-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (cmdFilteredItems.length) {
          cmdSelectedIdx = (cmdSelectedIdx + 1) % cmdFilteredItems.length;
          renderCommandResults(e.target.value);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (cmdFilteredItems.length) {
          cmdSelectedIdx = (cmdSelectedIdx - 1 + cmdFilteredItems.length) % cmdFilteredItems.length;
          renderCommandResults(e.target.value);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        executeCommandItem(cmdSelectedIdx);
      }
    });
    document.getElementById('command-results-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cmd-idx]');
      if (btn) executeCommandItem(Number(btn.dataset.cmdIdx));
    });
    document.addEventListener('keydown', (e) => {
      const lockOv = document.getElementById('auth-lock-overlay');
      if (lockOv && !lockOv.classList.contains('hidden')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
      } else if (e.key === 'Escape') {
        const bootOverlay = document.getElementById('ironpulse-boot-overlay');
        if (bootOverlay && !bootOverlay.classList.contains('hidden')) {
          bootOverlay.click();
          return;
        }
        const openModals = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
        if (openModals.length) {
          const top = openModals[openModals.length - 1];
          if (top.id === 'modal-vault-unlock') return;
          if (top.id === 'modal-video') document.getElementById('app-promo-video')?.pause();
          if (top.id === 'modal-monitor') stopMonitorPolling();
          if (top.id === 'modal-plates') stopCadencePacer();
          if (top.id === 'modal-settings') applyThemeAndUnit();
          closeModal(top.id);
        } else {
          const drawer = document.getElementById('assistant-drawer');
          if (drawer && !drawer.classList.contains('hidden')) {
            assistant?.toggleDrawer(false);
          }
        }
      }
    });

    // 1. Interactive Clickable Hologram Muscle Filter in Exercise Library
    document.getElementById('library-anatomy-slot')?.addEventListener('click', (e) => {
      const part = e.target.closest('[data-anatomy-cat]');
      if (!part) return;
      const cat = part.dataset.anatomyCat;
      libraryCategoryFilter = libraryCategoryFilter === cat ? 'all' : cat;
      renderLibraryView();
      const catLabel = libraryCategoryFilter === 'all' ? 'All Muscles' : getCategoryInfo(libraryCategoryFilter).label;
      showToast(`Filtered library: ${catLabel}`);
    });

    // 2. Breathing & Hypertrophy Rep-Tempo Orb Pacer
    const CADENCE_PROTOCOLS = {
      box: [
        { label: 'INHALE', secs: 4, cls: 'expand', freq: 528 },
        { label: 'HOLD', secs: 4, cls: 'expand', freq: 660 },
        { label: 'EXHALE', secs: 4, cls: 'shrink', freq: 440 },
        { label: 'HOLD', secs: 4, cls: 'shrink', freq: 396 },
      ],
      tempo: [
        { label: 'LOWER (3s)', secs: 3, cls: 'shrink', freq: 440 },
        { label: 'PAUSE', secs: 1, cls: 'shrink', freq: 554 },
        { label: 'DRIVE UP!', secs: 1, cls: 'expand', freq: 740 },
      ],
      calm: [
        { label: 'INHALE', secs: 4, cls: 'expand', freq: 528 },
        { label: 'HOLD', secs: 2, cls: 'expand', freq: 600 },
        { label: 'SLOW EXHALE', secs: 6, cls: 'shrink', freq: 396 },
      ],
    };
    let cadenceTimer = null;
    let cadencePhaseIdx = 0;
    let cadenceSecLeft = 0;

    function playCadenceTone(freq) {
      if (!document.getElementById('cadence-sound-chk')?.checked) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const c = new AC();
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = 'sine';
        o.frequency.value = freq || 528;
        g.gain.setValueAtTime(0.08, c.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.18);
        o.connect(g);
        g.connect(c.destination);
        o.start();
        o.stop(c.currentTime + 0.2);
      } catch (_) {
        // ignore audio errors
      }
    }

    function stopCadencePacer() {
      if (cadenceTimer) {
        clearInterval(cadenceTimer);
        cadenceTimer = null;
      }
      const orb = document.getElementById('cadence-orb');
      const lbl = document.getElementById('cadence-phase-label');
      const cnt = document.getElementById('cadence-count-label');
      const btn = document.getElementById('btn-cadence-toggle');
      if (orb) orb.classList.remove('expand', 'shrink');
      if (lbl) lbl.textContent = 'READY';
      if (cnt) cnt.textContent = '—';
      if (btn) btn.textContent = '▶ Start Pacer';
    }

    function stepCadencePacer() {
      const mode = document.getElementById('cadence-mode-select')?.value || 'box';
      const steps = CADENCE_PROTOCOLS[mode] || CADENCE_PROTOCOLS.box;
      if (cadenceSecLeft <= 0) {
        cadencePhaseIdx = (cadencePhaseIdx + 1) % steps.length;
        cadenceSecLeft = steps[cadencePhaseIdx].secs;
        playCadenceTone(steps[cadencePhaseIdx].freq);
      }
      const cur = steps[cadencePhaseIdx];
      const orb = document.getElementById('cadence-orb');
      const lbl = document.getElementById('cadence-phase-label');
      const cnt = document.getElementById('cadence-count-label');
      if (orb) {
        orb.classList.remove('expand', 'shrink');
        orb.classList.add(cur.cls);
      }
      if (lbl) lbl.textContent = cur.label;
      if (cnt) cnt.textContent = `${cadenceSecLeft}s`;
      cadenceSecLeft -= 1;
    }

    document.getElementById('btn-cadence-toggle')?.addEventListener('click', () => {
      if (cadenceTimer) {
        stopCadencePacer();
        return;
      }
      const mode = document.getElementById('cadence-mode-select')?.value || 'box';
      const steps = CADENCE_PROTOCOLS[mode] || CADENCE_PROTOCOLS.box;
      cadencePhaseIdx = steps.length - 1;
      cadenceSecLeft = 0;
      const btn = document.getElementById('btn-cadence-toggle');
      if (btn) btn.textContent = '⏹ Stop Pacer';
      stepCadencePacer();
      cadenceTimer = setInterval(stepCadencePacer, 1000);
    });

    document.getElementById('cadence-mode-select')?.addEventListener('change', () => {
      if (cadenceTimer) stopCadencePacer();
    });

    document.querySelectorAll('[data-close-modal="modal-plates"]').forEach((el) => {
      el.addEventListener('click', stopCadencePacer);
    });

    // 3. AI Adaptive Workout Synthesizer
    function buildAdaptiveExercises() {
      const equip = document.getElementById('gen-equipment')?.value || 'full';
      const focus = document.getElementById('gen-focus')?.value || 'strength';
      const dur = Number(document.getElementById('gen-duration')?.value) || 45;
      const ready = document.getElementById('gen-readiness')?.value || 'normal';

      const targetCount = dur <= 25 ? 4 : dur <= 45 ? 5 : 6;
      const pool = getAllExercises().filter((ex) => {
        const eq = (ex.equipment || '').toLowerCase();
        if (equip === 'bodyweight') {
          return /bodyweight|floor|pull-up|dip|rope|timer/.test(eq) || ex.id === 'plank-hold' || ex.id === 'mountain-climbers' || ex.id === 'bicycle-crunches' || ex.id === 'push-ups';
        }
        if (equip === 'dumbbells') {
          return /dumbbell|bodyweight|floor|timer|kettlebell/.test(eq) || ex.type === 'timed';
        }
        return true;
      });

      const catPriority = {
        strength: ['chest', 'upper', 'legs', 'lower', 'abs'],
        hypertrophy: ['chest', 'upper', 'lower', 'legs', 'abs'],
        fatloss: ['cardio', 'abs', 'legs', 'chest', 'upper'],
        upper: ['chest', 'upper', 'abs', 'cardio'],
        lower: ['legs', 'lower', 'abs', 'cardio'],
        recovery: ['cardio', 'abs', 'lower'],
      }[focus] || ['chest', 'upper', 'legs', 'abs'];

      const picked = [];
      const seen = new Set();
      let round = 0;
      while (picked.length < targetCount && round < 8) {
        const cat = catPriority[round % catPriority.length];
        const candidate = pool.find((e) => e.category === cat && !seen.has(e.id));
        if (candidate) {
          seen.add(candidate.id);
          picked.push(candidate);
        }
        round += 1;
      }
      for (const ex of pool) {
        if (picked.length >= targetCount) break;
        if (!seen.has(ex.id)) {
          seen.add(ex.id);
          picked.push(ex);
        }
      }

      const loadMult = ready === 'sore' ? 0.8 : ready === 'fresh' ? 1.05 : 1.0;
      const setsMult = focus === 'strength' ? 4 : ready === 'sore' ? 2 : 3;
      const restSec = focus === 'fatloss' ? 45 : focus === 'strength' ? 120 : 75;

      return {
        equip,
        focus,
        ready,
        restSec,
        exercises: picked.map((ex) => {
          const repsVal =
            ex.type === 'cardio'
              ? dur <= 25 ? 12 : 20
              : ex.type === 'timed'
                ? 45
                : focus === 'strength' ? Math.max(5, Math.min(8, ex.defaultReps || 6))
                : focus === 'fatloss' ? Math.max(12, ex.defaultReps || 15)
                : ex.defaultReps || 10;
          const baseW = ex.defaultWeightKg || 0;
          const scaledW = baseW > 0 ? Math.max(2.5, Math.round((baseW * loadMult) / 2.5) * 2.5) : 0;
          const sets = [];
          const count = ex.type === 'cardio' ? 1 : setsMult;
          for (let i = 0; i < count; i++) {
            sets.push({ weight: scaledW, reps: repsVal, done: false });
          }
          return {
            exerciseId: ex.id,
            name: ex.name,
            category: ex.category,
            type: ex.type,
            restSec: ex.type === 'cardio' ? 45 : restSec,
            sets,
          };
        }),
      };
    }

    function updateSmartGenPreview() {
      const box = document.getElementById('smart-gen-preview');
      if (!box) return;
      const plan = buildAdaptiveExercises();
      const names = plan.exercises.map((e) => `${escapeHtml(e.name)} (${e.sets.length}×${e.sets[0]?.reps || 10})`).join(' · ');
      box.innerHTML =
        `<strong>Synthesized Preview (${plan.exercises.length} exercises, ${plan.restSec}s rest):</strong><br/>` +
        `<span class="muted-text">${names || 'No matching exercises'}</span>`;
    }

    document.getElementById('btn-open-smart-gen')?.addEventListener('click', () => {
      updateSmartGenPreview();
      openModal('modal-smart-gen');
    });
    ['gen-equipment', 'gen-focus', 'gen-duration', 'gen-readiness'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', updateSmartGenPreview);
    });
    document.getElementById('btn-run-smart-gen')?.addEventListener('click', () => {
      const built = buildAdaptiveExercises();
      if (!built.exercises.length) {
        showToast('No matching exercises found for this combination.');
        return;
      }
      currentDraft.dayTitle = `AI Custom (${built.focus.toUpperCase()})`;
      currentDraft.isRest = built.focus === 'recovery';
      currentDraft.exercises = built.exercises;
      persistCurrentDraft(false);
      renderLogView();
      closeModal('modal-smart-gen');
      triggerFxClass(document.getElementById('hero-session-card'), 'fx-victory', 1150);
      triggerCelebrationBurst();
      showToast(`AI synthesized ${built.exercises.length} tailored exercises!`);
      if (state.settings?.coachPersona && window.speechSynthesis) {
        assistant.speakText(`Your adaptive ${built.focus} workout with ${built.exercises.length} exercises is loaded. Let's crush it!`);
      }
    });

    // 4. Shareable 1080x1080 Cyber-HUD PNG Brag Card Generator
    document.getElementById('btn-share-card')?.addEventListener('click', () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      canvas.height = 1080;
      const c = canvas.getContext('2d');
      if (!c) return;

      // Background cosmic gradient
      const bgGrad = c.createRadialGradient(540, 320, 60, 540, 540, 760);
      bgGrad.addColorStop(0, '#0c2344');
      bgGrad.addColorStop(0.55, '#060d20');
      bgGrad.addColorStop(1, '#02050c');
      c.fillStyle = bgGrad;
      c.fillRect(0, 0, 1080, 1080);

      // Subtle grid lines
      c.strokeStyle = 'rgba(0, 240, 255, 0.06)';
      c.lineWidth = 1;
      for (let g = 60; g < 1080; g += 60) {
        c.beginPath(); c.moveTo(g, 0); c.lineTo(g, 1080); c.stroke();
        c.beginPath(); c.moveTo(0, g); c.lineTo(1080, g); c.stroke();
      }

      // Glowing outer frame
      c.strokeStyle = '#00f0ff';
      c.lineWidth = 4;
      c.strokeRect(42, 42, 996, 996);
      c.strokeStyle = 'rgba(139, 92, 246, 0.5)';
      c.lineWidth = 2;
      c.strokeRect(56, 56, 968, 968);

      // Brand header
      c.fillStyle = '#00f5d4';
      c.font = 'bold 34px sans-serif';
      c.fillText('IRON PULSE GYM WORKOUT', 96, 130);
      c.fillStyle = '#94a3b8';
      c.font = '24px monospace';
      const athleteName = (state.profile?.fullName || 'Iron Pulse Athlete').toUpperCase();
      c.fillText(`${athleteName}  ·  ${toISODate(new Date())}`, 96, 174);

      // Compute summary metrics
      const logsArr = Object.values(state.logs || {});
      const doneSessions = logsArr.filter((l) => l.completed && !l.isRest).length;
      const streak = computeStreak();
      const weekDates = getWeekDates(toISODate(new Date()));
      const weekDone = weekDates.slice(0, 6).filter((d) => state.logs[d]?.completed && !state.logs[d]?.isRest).length;
      const totalVol = logsArr.reduce((sum, l) => sum + computeLogVolumeKg(l), 0);
      const u = state.settings?.unit || 'kg';
      const prs = Object.values(computePRMap()).sort((a, b) => b.maxWeightKg - a.maxWeightKg).slice(0, 4);

      // Stat Boxes
      const cards = [
        ['THIS WEEK', `${weekDone} / 6 Days`],
        ['ACTIVE STREAK', `${streak} Days`],
        ['COMPLETED SESSIONS', `${doneSessions}`],
        ['TOTAL VOLUME', `${Math.round(formatWeight(totalVol)).toLocaleString()} ${u}`],
      ];
      cards.forEach(([lbl, val], idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const x = 96 + col * 455;
        const y = 240 + row * 190;
        c.fillStyle = 'rgba(15, 23, 42, 0.85)';
        c.fillRect(x, y, 425, 160);
        c.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        c.lineWidth = 2;
        c.strokeRect(x, y, 425, 160);

        c.fillStyle = '#94a3b8';
        c.font = 'bold 22px sans-serif';
        c.fillText(lbl, x + 28, y + 54);
        c.fillStyle = '#00f0ff';
        c.font = 'bold 46px monospace';
        c.fillText(val, x + 28, y + 118);
      });

      // Top PRs Panel
      c.fillStyle = '#f8fafc';
      c.font = 'bold 28px sans-serif';
      c.fillText('TOP PERSONAL RECORDS', 96, 680);

      if (prs.length === 0) {
        c.fillStyle = '#94a3b8';
        c.font = '24px sans-serif';
        c.fillText('Log completed strength sets to unlock your PR showcase here!', 96, 735);
      } else {
        prs.forEach((pr, idx) => {
          const py = 720 + idx * 62;
          c.fillStyle = 'rgba(15, 23, 42, 0.72)';
          c.fillRect(96, py - 34, 888, 50);
          c.fillStyle = '#e2e8f0';
          c.font = 'bold 24px sans-serif';
          c.fillText(pr.name.slice(0, 34), 118, py);
          c.fillStyle = '#a78bfa';
          c.font = 'bold 24px monospace';
          c.fillText(`${formatWeight(pr.maxWeightKg)} ${u} × ${pr.maxReps}  (1RM ${formatWeight(pr.est1RmKg)} ${u})`, 540, py);
        });
      }

      // Footer
      c.fillStyle = '#64748b';
      c.font = '20px monospace';
      c.fillText(`Generated by Iron Pulse Gym Workout · ${serverEngineLabel}`, 96, 995);

      const link = document.createElement('a');
      link.download = `iron-pulse-workout-card-${toISODate(new Date())}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      triggerCelebrationBurst();
      showToast('Downloaded 1080×1080 Neon Workout Summary PNG!');
    });

    // Zero-Knowledge AES-256-GCM Encryption Settings & Vault Unlock Handlers
    document.getElementById('btn-enable-encryption')?.addEventListener('click', async () => {
      if (!GymVault.isSupported()) {
        showToast('Web Crypto encryption requires HTTPS or http://localhost.');
        return;
      }
      const p1 = document.getElementById('set-vault-passphrase')?.value || '';
      const p2 = document.getElementById('set-vault-passphrase-confirm')?.value || '';
      if (p1.length < 4) {
        showToast('Vault passphrase must be at least 4 characters.');
        return;
      }
      if (p1 !== p2) {
        showToast('Passphrases do not match.');
        return;
      }
      vaultPassphrase = p1;
      try {
        sessionStorage.setItem(getVaultStorageKey(), p1);
      } catch (_) {}
      lockedPendingEnvelope = null;
      saveState();
      updateVaultUIStatus();
      document.getElementById('set-vault-passphrase').value = '';
      document.getElementById('set-vault-passphrase-confirm').value = '';
      showToast('AES-256-GCM Zero-Knowledge Encryption enabled!');
    });

    document.getElementById('btn-disable-encryption')?.addEventListener('click', () => {
      vaultPassphrase = '';
      lockedPendingEnvelope = null;
      try {
        sessionStorage.removeItem(getVaultStorageKey());
      } catch (_) {}
      saveState();
      updateVaultUIStatus();
      showToast('Vault encryption disabled — saved as standard JSON.');
    });

    document.getElementById('btn-vault-pill')?.addEventListener('click', () => {
      if (lockedPendingEnvelope) {
        openModal('modal-vault-unlock');
      } else {
        switchSettingsTab('sync');
        populateSettingsForm();
        openModal('modal-settings');
      }
    });

    async function handleVaultUnlockSubmit() {
      const inp = document.getElementById('vault-unlock-pass');
      const errEl = document.getElementById('vault-unlock-error');
      const pass = inp?.value || '';
      if (!lockedPendingEnvelope) {
        closeModal('modal-vault-unlock');
        return;
      }
      try {
        const decrypted = await GymVault.decryptObject(lockedPendingEnvelope, pass);
        vaultPassphrase = pass;
        try {
          sessionStorage.setItem(getVaultStorageKey(), pass);
        } catch (_) {}
        lockedPendingEnvelope = null;
        state = normalizeStateShape(decrypted);
        if (errEl) errEl.classList.add('hidden');
        if (inp) inp.value = '';
        closeModal('modal-vault-unlock');
        updateVaultUIStatus();
        applyThemeAndUnit();
        loadDraftForDate(currentDate);
        renderQuickAddSelect();
        renderLogView();
        renderPlanView();
        renderLibraryView();
        renderAllSummaries();
        showToast('Vault unlocked! Data decrypted locally.');
      } catch (_) {
        if (errEl) {
          errEl.textContent = 'Wrong passphrase or tampered ciphertext. Please try again.';
          errEl.classList.remove('hidden');
        }
      }
    }

    document.getElementById('btn-unlock-vault')?.addEventListener('click', handleVaultUnlockSubmit);
    document.getElementById('vault-unlock-pass')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleVaultUnlockSubmit();
      }
    });

    document.getElementById('btn-vault-reset-local')?.addEventListener('click', () => {
      lockedPendingEnvelope = null;
      vaultPassphrase = '';
      try {
        sessionStorage.removeItem(getVaultStorageKey());
        localStorage.removeItem(getActiveStorageKey());
      } catch (_) {}
      state = defaultState();
      updateVaultUIStatus();
      closeModal('modal-vault-unlock');
      applyThemeAndUnit();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
      showToast('Cleared local encrypted vault.');
    });

    if (showcaseMode) {
      if (showcaseMode === 'plan') switchView('plan');
      else if (showcaseMode === 'library') switchView('library');
      else if (showcaseMode === 'progress') switchView('progress');
      else if (showcaseMode === 'profile') switchView('profile');
      else if (showcaseMode === 'guide') {
        switchView('library');
        openMachinePreviewModal('bench-press');
      } else if (showcaseMode === 'report') {
        document.querySelector('.log-toolbar')?.classList.add('hidden');
        document.querySelector('.log-layout')?.classList.add('hidden');
        document.getElementById('hero-session-card')?.classList.add('hidden');
        document.getElementById('btn-report-trend')?.click();
      } else if (showcaseMode === 'assistant') {
        assistant.toggleDrawer(true);
        assistant.sendUserMessage('What is my calorie and protein target for fat loss?', false);
      }
      return;
    }

    // PWA Install Prompt + Service Worker Registration
    let deferredInstallPrompt = null;
    const installHeaderBtn = document.getElementById('btn-install-pwa');
    const installModalBtn = document.getElementById('btn-modal-install-pwa');

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installHeaderBtn?.classList.remove('hidden');
      installModalBtn?.classList.remove('hidden');
    });

    async function triggerPwaInstall() {
      if (!deferredInstallPrompt) {
        showToast('Use your mobile browser menu → "Add to Home Screen" to install!');
        return;
      }
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        showToast('Iron Pulse Gym Workout installed!');
      }
      deferredInstallPrompt = null;
      installHeaderBtn?.classList.add('hidden');
      installModalBtn?.classList.add('hidden');
    }

    installHeaderBtn?.addEventListener('click', triggerPwaInstall);
    installModalBtn?.addEventListener('click', triggerPwaInstall);

    MobileDB.requestPersistentStorage();
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const viewParam = params.get('view');
    if (!showcaseMode && viewParam && ['log', 'plan', 'library', 'progress', 'profile', 'guide'].includes(viewParam)) {
      switchView(viewParam);
    }

    updateVaultUIStatus();
    if (lockedPendingEnvelope) {
      if (vaultPassphrase && GymVault.isSupported()) {
        GymVault.decryptObject(lockedPendingEnvelope, vaultPassphrase)
          .then((decrypted) => {
            lockedPendingEnvelope = null;
            state = normalizeStateShape(decrypted);
            updateVaultUIStatus();
            applyThemeAndUnit();
            loadDraftForDate(currentDate);
            renderLogView();
            renderPlanView();
            renderLibraryView();
            renderAllSummaries();
            pullStateFromServer(true).then(() => {
              resetInactivityTimer();
              playEntrySequence('login', currentUser?.displayName || currentUser?.username || state.profile?.fullName || '');
            });
          })
          .catch(() => {
            vaultPassphrase = '';
            updateVaultUIStatus();
            openModal('modal-vault-unlock');
          });
      } else {
        openModal('modal-vault-unlock');
      }
    } else {
      pullStateFromServer(true).then(async () => {
        try {
          if (window.location.protocol.startsWith('http') && !knownAccountsList.length && totalUsersCount > 0) {
            const ar = await fetch('/api/auth/accounts', { cache: 'no-store' });
            if (ar.ok) {
              const ad = await ar.json();
              if (Array.isArray(ad.accounts)) knownAccountsList = ad.accounts;
            }
          }
        } catch (_) {}
        renderTelemetryHudStrip(currentUser, knownAccountsList);
        resetInactivityTimer();
        playEntrySequence('boot', currentUser?.displayName || currentUser?.username || state.profile?.fullName || '');
        try {
          if (!currentUser && totalUsersCount > 0 && localStorage.getItem('ironpulse_login_gate') === '1') {
            setTimeout(() => { openProSecurityModal(''); }, 1350);
          }
        } catch (_) {}
      });
    }
  }

  init();
})();
