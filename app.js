(function () {
  'use strict';

  const STORAGE_KEY = 'ironpulse_gym_tracker_v1';
  const KG_TO_LBS = 2.2046226218;

  const {
    CATEGORIES,
    EXERCISE_CATALOG,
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
    renderWeightChart,
    renderBarChart,
    computeDailyProgressScore,
    drawDailyProgressReportGraph,
  } = window.GymCharts;

  const { getCategorySvg, renderProgressRing, renderBodyMuscleMap } = window.GymPictorials;
  const { createAssistantController } = window.GymAssistant;

  // --- State ---
  let state = loadState();
  let currentDate = toISODate(new Date());
  let currentDraft = null; // working copy for currentDate
  let libraryCategoryFilter = 'all';
  let dailyReportMode = 'today';
  let editingPlanDayNumber = null;
  let editingPlanExercises = [];

  // Rest timer state
  let timerDuration = 90;
  let timerRemaining = 90;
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

  function defaultState() {
    return {
      settings: {
        unit: 'kg',
        theme: 'dark',
        goalWeightKg: 75,
        dailyCalorieGoal: 400,
        bannerDismissed: false,
      },
      profile: clone(DEFAULT_PROFILE),
      plan: clone(DEFAULT_PLAN),
      customExercises: [],
      logs: {},
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      return {
        settings: { ...base.settings, ...(parsed.settings || {}) },
        profile: { ...base.profile, ...(parsed.profile || {}) },
        plan: Array.isArray(parsed.plan) && parsed.plan.length === 7 ? parsed.plan : base.plan,
        customExercises: Array.isArray(parsed.customExercises) ? parsed.customExercises : [],
        logs: parsed.logs && typeof parsed.logs === 'object' ? parsed.logs : {},
      };
    } catch (err) {
      console.warn('Could not load saved state:', err);
      return defaultState();
    }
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

  // Sync state
  let serverSyncEnabled = false;
  let serverLanUrl = window.location.origin;
  let serverSecurityInfo = null;
  let lastServerUpdatedAt = null;
  let syncPushTimer = null;

  function setSyncUI(online, labelText) {
    const dot = document.getElementById('sync-status-dot');
    const txt = document.getElementById('sync-status-text');
    if (dot) dot.classList.toggle('online', Boolean(online));
    if (txt && labelText) txt.textContent = labelText;
  }

  async function pushStateToServer() {
    if (!serverSyncEnabled) return;
    try {
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      if (!res.ok) throw new Error('POST failed');
      const data = await res.json();
      if (data.updatedAt) lastServerUpdatedAt = data.updatedAt;
      setSyncUI(true, '☁️ Synced');
    } catch (_) {
      setSyncUI(false, '💾 Local');
    }
  }

  function applyIncomingState(remoteState) {
    const base = defaultState();
    state = {
      settings: { ...base.settings, ...(remoteState.settings || {}) },
      profile: { ...base.profile, ...(remoteState.profile || {}) },
      plan: Array.isArray(remoteState.plan) && remoteState.plan.length === 7 ? remoteState.plan : base.plan,
      customExercises: Array.isArray(remoteState.customExercises) ? remoteState.customExercises : [],
      logs: remoteState.logs && typeof remoteState.logs === 'object' ? remoteState.logs : {},
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      // ignore localStorage quota errors
    }
    applyThemeAndUnit();
    loadDraftForDate(currentDate);
    renderQuickAddSelect();
    renderLogView();
    renderAllSummaries();
  }

  async function pullStateFromServer(silent) {
    if (!window.location.protocol.startsWith('http')) return false;
    try {
      const pingRes = await fetch('/api/ping', { cache: 'no-store' });
      if (!pingRes.ok) return false;
      const ping = await pingRes.json();
      serverSyncEnabled = Boolean(ping.ok);
      if (ping.lanUrl) serverLanUrl = ping.lanUrl;
      if (ping.security) serverSecurityInfo = ping.security;

      const stateRes = await fetch('/api/state', { cache: 'no-store' });
      if (!stateRes.ok) return false;
      const payload = await stateRes.json();

      if (payload.exists && payload.state) {
        if (payload.updatedAt && payload.updatedAt !== lastServerUpdatedAt) {
          lastServerUpdatedAt = payload.updatedAt;
          applyIncomingState(payload.state);
          if (!silent) showToast('Synced latest records from server!');
        }
      } else if (Object.keys(state.logs).length > 0 || (state.profile && state.profile.fullName)) {
        await pushStateToServer();
      }

      setSyncUI(true, '☁️ Synced');
      return true;
    } catch (_) {
      serverSyncEnabled = false;
      setSyncUI(false, '💾 Local');
      return false;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      showToast('Warning: Unable to persist to localStorage.');
    }
    if (serverSyncEnabled) {
      setSyncUI(true, '↻ Saving...');
      if (syncPushTimer) clearTimeout(syncPushTimer);
      syncPushTimer = setTimeout(pushStateToServer, 250);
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
        notes: '',
        exercises: built.exercises,
        updatedAt: null,
      };
    }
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
          const est1RmKg = w > 0 ? Math.round(w * (1 + r / 30) * 10) / 10 : 0;
          const prev = prs[ex.exerciseId];
          if (!prev || w > prev.maxWeightKg || (w === prev.maxWeightKg && r > prev.maxReps)) {
            prs[ex.exerciseId] = {
              exerciseId: ex.exerciseId,
              name: ex.name,
              maxWeightKg: w,
              maxReps: r,
              est1RmKg,
              date: dateStr,
            };
          }
        });
      });
    });
    return prs;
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
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    const themeIcon = document.getElementById('theme-icon');
    if (themeIcon) themeIcon.textContent = state.settings.theme === 'dark' ? '☀️' : '🌙';

    const unitLabel = document.getElementById('unit-label');
    if (unitLabel) unitLabel.textContent = state.settings.unit;

    document.querySelectorAll('.unit-text').forEach((el) => {
      el.textContent = state.settings.unit;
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
    document.getElementById('input-notes').value = currentDraft.notes || '';

    renderHeroSessionBanner();
    renderExerciseCards();
    renderSessionSummary();
    renderDailyTargets();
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

    if (!currentDraft.exercises || currentDraft.exercises.length === 0) {
      listEl.innerHTML = `
        <div class="card" style="text-align:center; padding: 28px;">
          <p class="muted-text">No exercises queued for this day yet. Add one below or load a 6-day plan template above.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = currentDraft.exercises
      .map((ex, exIdx) => {
        const catInfo = getCategoryInfo(ex.category);
        const catalogEx = findCatalogExercise(ex.exerciseId, state.customExercises);
        const pr = prs[ex.exerciseId];
        const lastSnap = getLastExerciseSnapshot(ex.exerciseId);
        const isStrength = ex.type === 'strength';
        const secondColLabel =
          ex.type === 'cardio' ? 'Minutes' : ex.type === 'timed' ? 'Seconds' : 'Reps';

        let lastSnapHtml = '';
        if (lastSnap) {
          const summary = lastSnap.sets
            .slice(0, 4)
            .map((s) => (isStrength ? `${formatWeight(s.weight)}${unit}×${s.reps}` : `${s.reps}${ex.type === 'cardio' ? 'm' : 's'}`))
            .join(', ');
          lastSnapHtml = `<div class="prev-session-badge">Last time (${escapeHtml(lastSnap.date)}): ${escapeHtml(summary)}</div>`;
        }

        const setsRows = (ex.sets || [])
          .map((s, setIdx) => {
            const dispW = formatWeight(s.weight || 0);
            return `
              <tr class="set-row ${s.done ? 'done' : ''}">
                <td class="set-num">#${setIdx + 1}</td>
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
          <article class="exercise-card">
            <div class="exercise-head">
              <div class="ex-head-left">
                <button type="button" class="machine-thumb-btn" data-action="preview-machine" data-ex="${exIdx}" title="View gym machine &amp; step-by-step form guide">
                  <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(ex.name)} gym machine" loading="lazy" />
                  <span class="machine-thumb-zoom">GUIDE</span>
                </button>
                <div>
                  <div class="exercise-title-row">
                    <h3>${escapeHtml(ex.name)}</h3>
                    <span class="cat-badge cat-${escapeHtml(ex.category)} cat-icon-chip">${getCategorySvg(ex.category)}<span>${escapeHtml(catInfo.label)}</span></span>
                    ${
                      pr && isStrength
                        ? `<span class="pr-tag" title="Logged PR on ${escapeHtml(pr.date)}">PR: ${formatWeight(pr.maxWeightKg)} ${unit} × ${pr.maxReps}</span>`
                        : ''
                    }
                  </div>
                  <p class="exercise-meta">${escapeHtml(guide.muscles)} · ${escapeHtml(guide.breathing)}</p>
                  ${lastSnapHtml}
                </div>
              </div>
              <div class="exercise-actions">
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
  }

  // --- Rendering: Exercise Library View ---
  function renderLibraryView() {
    const pillsEl = document.getElementById('library-category-pills');
    const gridEl = document.getElementById('library-grid');
    const query = (document.getElementById('library-search')?.value || '').trim().toLowerCase();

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

    // 5. History Logbook
    renderHistoryList();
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
    const totalCardio = Object.values(state.logs).reduce((sum, l) => sum + (Number(l.cardioMinutes) || 0), 0);
    const totalBurn = Object.values(state.logs).reduce((sum, l) => sum + (Number(l.caloriesBurned) || 0), 0);

    document.getElementById('life-workouts').textContent = String(totalWorkouts);
    document.getElementById('life-volume').textContent = `${Math.round(formatWeight(totalVolKg)).toLocaleString()} ${unit}`;
    document.getElementById('life-cardio').textContent = `${Math.round(totalCardio).toLocaleString()} min`;
    document.getElementById('life-calories').textContent = `${Math.round(totalBurn).toLocaleString()} kcal`;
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

  function updateStopwatchDisplay() {
    const el = document.getElementById('stopwatch-display');
    const btn = document.getElementById('btn-sw-toggle');
    if (!el || !btn) return;
    const hrs = Math.floor(stopwatchSeconds / 3600);
    const mins = String(Math.floor((stopwatchSeconds % 3600) / 60)).padStart(2, '0');
    const secs = String(stopwatchSeconds % 60).padStart(2, '0');
    el.textContent = hrs > 0 ? `${hrs}:${mins}:${secs}` : `${mins}:${secs}`;
    btn.textContent = stopwatchInterval ? '⏸' : '▶';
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
    if (!el || !toggleBtn) return;
    const mins = String(Math.floor(timerRemaining / 60)).padStart(2, '0');
    const secs = String(timerRemaining % 60).padStart(2, '0');
    el.textContent = `${mins}:${secs}`;
    el.classList.toggle('running', Boolean(timerInterval));
    toggleBtn.textContent = timerInterval ? 'Pause' : 'Start';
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
      if (timerRemaining <= 0) {
        clearInterval(timerInterval);
        timerInterval = null;
        timerRemaining = 0;
        playTimerChime();
        showToast('Rest complete! Ready for your next set.');
      }
      updateTimerDisplay();
    }, 1000);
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
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const active = btn.dataset.view === viewId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `view-${viewId}`);
    });
    if (viewId === 'progress') renderProgressView();
    if (viewId === 'plan') renderPlanView();
    if (viewId === 'library') renderLibraryView();
    if (viewId === 'profile') renderProfileView();
  }

  // --- Event Wiring ---
  function bindEvents() {
    // Tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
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
      showToast(`Switched display unit to ${state.settings.unit}`);
    });

    // Theme toggle
    document.getElementById('btn-theme-toggle').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyThemeAndUnit();
    });

    // Sample banner
    document.getElementById('btn-load-sample').addEventListener('click', () => {
      state.logs = createSampleHistory(toISODate(new Date()), state.plan);
      saveState();
      loadDraftForDate(currentDate);
      renderLogView();
      renderAllSummaries();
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
    });
    document.getElementById('btn-prev-day').addEventListener('click', () => {
      loadDraftForDate(addDays(currentDate, -1));
      renderLogView();
    });
    document.getElementById('btn-next-day').addEventListener('click', () => {
      loadDraftForDate(addDays(currentDate, 1));
      renderLogView();
    });
    document.getElementById('btn-today').addEventListener('click', () => {
      loadDraftForDate(toISODate(new Date()));
      renderLogView();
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
        const setObj = currentDraft.exercises[exIdx]?.sets[setIdx];
        if (!setObj) return;
        setObj.done = !setObj.done;
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
      } else if (action === 'add-set') {
        const ex = currentDraft.exercises[exIdx];
        if (!ex) return;
        const last = ex.sets[ex.sets.length - 1] || { weight: 0, reps: 10 };
        ex.sets.push({ weight: last.weight, reps: last.reps, done: false });
        persistCurrentDraft(currentDraft.completed);
        renderExerciseCards();
        renderSessionSummary();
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
        const stepDisp = state.settings.unit === 'lbs' ? 5 : 2.5;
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
      const notes = document.getElementById('input-notes').value;

      currentDraft.bodyWeight = bw !== '' ? toKg(bw) : null;
      currentDraft.caloriesBurned = cal !== '' ? Math.max(0, Number(cal)) : null;
      currentDraft.cardioMinutes = cardio !== '' ? Math.max(0, Number(cardio)) : null;
      currentDraft.steps = steps !== '' ? Math.max(0, Number(steps)) : null;
      currentDraft.waterLiters = water !== '' ? Math.max(0, Number(water)) : null;
      currentDraft.rpe = rpe !== '' ? Math.min(10, Math.max(1, Number(rpe))) : null;
      currentDraft.notes = notes;
    };

    ['input-bodyweight', 'input-calories', 'input-cardio', 'input-steps', 'input-water', 'input-rpe', 'input-notes'].forEach(
      (id) => {
        const el = document.getElementById(id);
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
    document.getElementById('btn-timer-toggle').addEventListener('click', pauseOrResumeTimer);
    document.getElementById('btn-timer-reset').addEventListener('click', resetTimer);
    document.getElementById('btn-sw-toggle')?.addEventListener('click', toggleStopwatch);
    document.getElementById('btn-sw-reset')?.addEventListener('click', resetStopwatch);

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
      showToast('Restored default 6-day healthy workout plan.');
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
      showToast('Profile & body metrics saved!');
    });

    // Goals & Backup Modal
    async function loadServerBackupsList() {
      const box = document.getElementById('server-backups-list');
      if (!box) return;
      if (!serverSyncEnabled) {
        box.innerHTML = '<p class="muted-text">Server checkpoints are available when connected to server.py.</p>';
        return;
      }
      try {
        const res = await fetch('/api/backups', { cache: 'no-store' });
        const data = await res.json();
        const items = data.backups || [];
        if (!items.length) {
          box.innerHTML = '<p class="muted-text">Auto-checkpoints appear here as you save workouts.</p>';
          return;
        }
        box.innerHTML = items
          .map(
            (b) => `
            <div class="backup-item-row">
              <span>${escapeHtml(b.name)} (${Math.max(1, Math.round(b.sizeBytes / 1024))} KB)</span>
              <button type="button" class="btn btn-outline btn-xs" data-restore-backup="${escapeHtml(b.name)}">Restore</button>
            </div>
          `
          )
          .join('');
      } catch (_) {
        box.innerHTML = '<p class="muted-text">Unable to load checkpoints right now.</p>';
      }
    }

    document.getElementById('server-backups-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-restore-backup]');
      if (!btn) return;
      try {
        const res = await fetch('/api/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: btn.dataset.restoreBackup }),
        });
        const data = await res.json();
        if (!res.ok || !data.state) throw new Error('Restore failed');
        lastServerUpdatedAt = data.updatedAt || null;
        applyIncomingState(data.state);
        closeModal('modal-data');
        showToast(`Restored checkpoint: ${btn.dataset.restoreBackup}`);
      } catch (_) {
        showToast('Could not restore checkpoint.');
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

    document.getElementById('input-import-json').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(reader.result);
          if (!imported || typeof imported !== 'object' || !imported.logs) {
            throw new Error('Invalid format');
          }
          state = {
            ...defaultState(),
            ...imported,
            settings: { ...defaultState().settings, ...(imported.settings || {}) },
          };
          saveState();
          applyThemeAndUnit();
          loadDraftForDate(currentDate);
          renderQuickAddSelect();
          renderLogView();
          renderAllSummaries();
          closeModal('modal-data');
          showToast('Backup imported successfully!');
        } catch (_) {
          showToast('Could not import file: invalid JSON backup.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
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
      const summary = document.getElementById('mobile-sync-summary');
      const displayUrl = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? serverLanUrl
        : window.location.origin;
      urlInput.value = displayUrl;
      summary.textContent = serverSyncEnabled
        ? `Live Sync is ACTIVE. Open this link on your mobile phone (same Wi-Fi) — any workout you log on mobile updates on your PC automatically.`
        : `Running in local-only mode. Start server.py to enable live Mobile ↔ PC sync.`;

      const secBox = document.getElementById('mobile-security-badges');
      if (secBox) {
        if (serverSyncEnabled && serverSecurityInfo) {
          secBox.innerHTML = [
            `<span class="report-pill">🛡️ Firewall: <strong>IronPulseWAF/4.0</strong></span>`,
            `<span class="report-pill">🚦 Rate Limit: <strong>On</strong></span>`,
            `<span class="report-pill">🔒 CSP &amp; Anti-XSS: <strong>On</strong></span>`,
            `<span class="report-pill">🔐 Connection: <strong>${window.location.protocol === 'https:' || serverSecurityInfo.tls ? 'HTTPS TLS' : 'Local LAN'}</strong></span>`,
          ].join('');
        } else {
          secBox.innerHTML = `<span class="report-pill">Offline / Local Storage Mode</span>`;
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
      if (document.visibilityState === 'visible' && serverSyncEnabled) {
        pullStateFromServer(true);
      }
    });
    setInterval(() => {
      if (document.visibilityState === 'visible' && serverSyncEnabled) {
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
        const res = await fetch('/api/monitor', { cache: 'no-store' });
        if (!res.ok) throw new Error('Monitor unreachable');
        const data = await res.json();
        statusEl.textContent = `ONLINE · ${data.serverEngine || 'WAF/4.0'}`;
        statusEl.style.color = 'var(--success)';
        uptimeEl.textContent = formatUptime(data.uptimeSec);
        reqEl.textContent = `${data.totalRequests ?? 0} (${data.apiRequests ?? 0} API)`;
        blkEl.textContent = String((data.wafBlockedCount || 0) + (data.rateLimitedCount || 0));
        banEl.textContent = String(data.activeBannedIps || 0);
        verEl.textContent = `v${data.version || 0} · ${data.backupCount || 0} snapshots`;

        const sec = data.security || {};
        secEl.innerHTML = [
          `<span class="report-pill">🛡️ WAF Engine: <strong>${sec.waf ? 'Active' : 'Off'}</strong></span>`,
          `<span class="report-pill">🚦 Rate Limit: <strong>${sec.rateLimit ? 'On' : 'Off'}</strong></span>`,
          `<span class="report-pill">🔒 Strict CSP &amp; XSS Guard: <strong>${sec.csp ? 'On' : 'Off'}</strong></span>`,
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
      renderPlateCalculator();
      openModal('modal-plates');
    });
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

    document.getElementById('btn-open-monitor')?.addEventListener('click', () => {
      fetchAndRenderMonitor();
      stopMonitorPolling();
      monitorPollTimer = setInterval(fetchAndRenderMonitor, 3000);
      openModal('modal-monitor');
    });
    document.getElementById('btn-monitor-refresh')?.addEventListener('click', fetchAndRenderMonitor);

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.closeModal === 'modal-video') {
          document.getElementById('app-promo-video')?.pause();
        }
        if (btn.dataset.closeModal === 'modal-monitor') {
          stopMonitorPolling();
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

    const assistant = createAssistantController({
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

    document.getElementById('btn-watch-video')?.addEventListener('click', () => {
      openModal('modal-video');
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

    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const viewParam = params.get('view');
    if (!showcaseMode && viewParam && ['log', 'plan', 'library', 'progress', 'profile', 'guide'].includes(viewParam)) {
      switchView(viewParam);
    }

    pullStateFromServer(true);
  }

  init();
})();
