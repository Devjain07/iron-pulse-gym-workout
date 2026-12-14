(function (global) {
  'use strict';

  function escapeXml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderLineTrendChart(container, points, opts) {
    if (!container) return;
    const o = opts || {};
    if (!points || points.length === 0) {
      container.innerHTML = `<div class="chart-empty">${escapeXml(o.emptyMessage || 'No records yet.')}</div>`;
      return;
    }

    const width = 640;
    const height = 230;
    const pad = { top: 22, right: 24, bottom: 34, left: 48 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const values = points.map((p) => p.value);
    if (o.goalValue && o.goalValue > 0) values.push(o.goalValue);
    let minVal = Math.min(...values);
    let maxVal = Math.max(...values);
    if (maxVal - minVal < 2) {
      minVal -= 1.5;
      maxVal += 1.5;
    } else {
      const margin = (maxVal - minVal) * 0.18;
      minVal -= margin;
      maxVal += margin;
    }

    const xFor = (i) =>
      points.length === 1
        ? pad.left + innerW / 2
        : pad.left + (i / (points.length - 1)) * innerW;
    const yFor = (val) =>
      pad.top + innerH - ((val - minVal) / (maxVal - minVal || 1)) * innerH;

    let gridSvg = '';
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const v = minVal + ((maxVal - minVal) * t) / ticks;
      const y = yFor(v);
      gridSvg += `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" class="chart-grid-line" />
        <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${v.toFixed(1)}</text>
      `;
    }

    let goalSvg = '';
    if (o.goalValue && o.goalValue > 0) {
      const gy = yFor(o.goalValue);
      goalSvg = `
        <line x1="${pad.left}" y1="${gy.toFixed(1)}" x2="${width - pad.right}" y2="${gy.toFixed(1)}" class="chart-goal-line" />
        <text x="${width - pad.right}" y="${(gy - 6).toFixed(1)}" text-anchor="end" class="chart-goal-label">${escapeXml(o.goalLabel || `Goal: ${o.goalValue} ${o.unitLabel || ''}`)}</text>
      `;
    }

    const coords = points.map((p, i) => ({ x: xFor(i), y: yFor(p.value), ...p }));
    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath =
      coords.length > 1
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(pad.top + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(pad.top + innerH).toFixed(1)} Z`
        : '';

    const labelStep = Math.max(1, Math.ceil(coords.length / 7));
    const dotsSvg = coords
      .map((c, idx) => {
        const showX = idx === 0 || idx === coords.length - 1 || idx % labelStep === 0;
        const shortDate = c.date.slice(5);
        return `
          <g class="chart-point">
            <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.5" class="chart-dot" style="${o.strokeColor ? `stroke:${o.strokeColor};` : ''}" />
            <title>${escapeXml(c.date)}: ${c.value} ${escapeXml(o.unitLabel || '')}</title>
            ${
              showX
                ? `<text x="${c.x.toFixed(1)}" y="${height - 10}" text-anchor="middle" class="chart-axis-text">${escapeXml(shortDate)}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    const gradId = o.gradId || 'lineAreaGrad';
    const strokeCol = o.strokeColor || 'var(--accent)';
    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="${escapeXml(o.ariaLabel || 'Trend chart')}">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeCol}" stop-opacity="0.28" />
            <stop offset="100%" stop-color="${strokeCol}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridSvg}
        ${goalSvg}
        ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})" />` : ''}
        ${coords.length > 1 ? `<path d="${linePath}" class="anim-line-draw" fill="none" stroke="${strokeCol}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${dotsSvg}
      </svg>
    `;
  }

  function renderWeightChart(container, points, goalWeight, unitLabel) {
    renderLineTrendChart(container, points, {
      goalValue: goalWeight,
      goalLabel: goalWeight ? `Goal: ${goalWeight} ${unitLabel}` : '',
      unitLabel,
      emptyMessage: 'Log your daily bodyweight to track your fat-loss & weight trend here.',
      strokeColor: 'var(--accent)',
      gradId: 'weightAreaGrad',
      ariaLabel: 'Bodyweight trend chart',
    });
  }

  function renderOrmLineChart(container, points, unitLabel) {
    renderLineTrendChart(container, points, {
      unitLabel,
      emptyMessage: 'Complete strength sets to plot your Estimated 1-Rep Max strength progression.',
      strokeColor: 'var(--accent-2)',
      gradId: 'ormAreaGrad',
      ariaLabel: 'Estimated 1RM strength progression chart',
    });
  }

  function renderMuscleRadarChart(container, axes) {
    if (!container) return;
    if (!Array.isArray(axes) || axes.length < 3) {
      container.innerHTML = `<div class="chart-empty">Complete sets to render your Muscle Symmetry Radar.</div>`;
      return;
    }

    const cx = 190;
    const cy = 122;
    const radius = 82;
    const n = axes.length;
    const angleFor = (idx) => -Math.PI / 2 + (idx * 2 * Math.PI) / n;

    let ringsSvg = '';
    [0.33, 0.66, 1.0].forEach((scale) => {
      const pts = axes
        .map((_, idx) => {
          const a = angleFor(idx);
          const x = cx + Math.cos(a) * radius * scale;
          const y = cy + Math.sin(a) * radius * scale;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
      ringsSvg += `<polygon points="${pts}" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="1" />`;
    });

    let axisLinesSvg = '';
    const dataCoords = [];
    axes.forEach((ax, idx) => {
      const a = angleFor(idx);
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      const xEnd = cx + ux * radius;
      const yEnd = cy + uy * radius;
      axisLinesSvg += `<line x1="${cx}" y1="${cy}" x2="${xEnd.toFixed(1)}" y2="${yEnd.toFixed(1)}" stroke="rgba(148,163,184,0.22)" stroke-width="1" />`;

      const lblR = radius + 22;
      const lx = cx + ux * lblR;
      const ly = cy + uy * lblR + 3;
      const anchor = Math.abs(ux) < 0.25 ? 'middle' : ux > 0 ? 'start' : 'end';
      axisLinesSvg += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" class="chart-axis-text" style="font-size:10px; font-weight:700;">${escapeXml(ax.label)} (${ax.value})</text>`;

      const ratio = Math.min(1.15, Math.max(0.08, (Number(ax.value) || 0) / Math.max(1, Number(ax.target) || 12)));
      dataCoords.push({
        x: cx + ux * radius * ratio,
        y: cy + uy * radius * ratio,
        label: ax.label,
        value: ax.value,
        target: ax.target,
      });
    });

    const polyPts = dataCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const dotsSvg = dataCoords
      .map(
        (c) => `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.5" fill="var(--accent)" stroke="var(--bg-card)" stroke-width="2">
        <title>${escapeXml(c.label)}: ${c.value} / ${c.target} sets (14d)</title>
      </circle>
    `
      )
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 380 245" class="svg-chart" role="img" aria-label="6-axis muscle symmetry radar chart">
        ${ringsSvg}
        ${axisLinesSvg}
        <polygon points="${polyPts}" fill="rgba(0, 212, 255, 0.22)" stroke="var(--accent)" stroke-width="2.4" stroke-linejoin="round" />
        ${dotsSvg}
      </svg>
    `;
  }

  function renderBarChart(container, bars, unitLabel, colorVar) {
    if (!container) return;
    if (!bars || bars.length === 0) {
      container.innerHTML = `<div class="chart-empty">Complete workouts to visualize your training volume &amp; strength progression.</div>`;
      return;
    }

    const width = 640;
    const height = 230;
    const pad = { top: 22, right: 20, bottom: 34, left: 54 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const maxVal = Math.max(...bars.map((b) => b.value), 10);
    const barSlot = innerW / bars.length;
    const barW = Math.min(34, Math.max(10, barSlot * 0.62));

    let gridSvg = '';
    const ticks = 4;
    for (let t = 0; t <= ticks; t++) {
      const v = (maxVal * t) / ticks;
      const y = pad.top + innerH - (t / ticks) * innerH;
      const formatted = v >= 1000 ? `${(v / 1000).toFixed(1)}k` : Math.round(v);
      gridSvg += `
        <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" class="chart-grid-line" />
        <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${formatted}</text>
      `;
    }

    const labelStep = Math.max(1, Math.ceil(bars.length / 8));
    const barsSvg = bars
      .map((b, idx) => {
        const h = (b.value / maxVal) * innerH;
        const x = pad.left + idx * barSlot + (barSlot - barW) / 2;
        const y = pad.top + innerH - h;
        const showX = idx === 0 || idx === bars.length - 1 || idx % labelStep === 0;
        const shortLabel = b.label || b.date.slice(5);
        return `
          <g>
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="5" class="anim-bar-y" style="animation-delay:${(idx * 35).toFixed(0)}ms" fill="${colorVar || 'var(--accent-2)'}" opacity="0.9">
              <title>${escapeXml(b.date)}: ${Math.round(b.value)} ${escapeXml(unitLabel)}</title>
            </rect>
            ${
              showX
                ? `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" class="chart-axis-text">${escapeXml(shortLabel)}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Training volume chart">
        ${gridSvg}
        ${barsSvg}
      </svg>
    `;
  }

  const CATEGORY_COLORS = {
    chest: '#f97316',
    legs: '#10b981',
    upper: '#3b82f6',
    lower: '#14b8a6',
    abs: '#a855f7',
    cardio: '#ef4444',
  };

  function computeDailyProgressScore(log, goals) {
    if (!log) return { score: 0, workoutPct: 0, burnPct: 0, stepsPct: 0, waterPct: 0 };
    const g = goals || {};
    const burnGoal = Number(g.burnGoal) || 400;
    const stepsGoal = Number(g.stepsGoal) || 9000;
    const waterGoal = Number(g.waterGoal) || 3.0;

    let totalSets = 0;
    let doneSets = 0;
    (log.exercises || []).forEach((ex) => {
      (ex.sets || []).forEach((s) => {
        totalSets += 1;
        if (s.done) doneSets += 1;
      });
    });

    const workoutRatio = totalSets > 0 ? doneSets / totalSets : log.completed ? 1 : 0;
    const burnRatio = Math.min(1, (Number(log.caloriesBurned) || 0) / burnGoal);
    const stepsRatio = Math.min(1, (Number(log.steps) || 0) / stepsGoal);
    const waterRatio = Math.min(1, (Number(log.waterLiters) || 0) / waterGoal);

    // Weighted out of 100
    const score = Math.round(workoutRatio * 50 + burnRatio * 20 + stepsRatio * 15 + waterRatio * 15);
    return {
      score: Math.min(100, Math.max(0, score)),
      workoutPct: Math.round(workoutRatio * 100),
      burnPct: Math.round(burnRatio * 100),
      stepsPct: Math.round(stepsRatio * 100),
      waterPct: Math.round(waterRatio * 100),
    };
  }

  function drawDailyProgressReportGraph(container, options) {
    if (!container) return;
    const mode = options?.mode || 'today';
    const currentDraft = options?.currentDraft;
    const trendPoints = options?.trendPoints || [];
    const unit = options?.unit || 'kg';
    const formatWeight = options?.formatWeight || ((v) => v);

    if (mode === 'trend') {
      if (!trendPoints.length) {
        container.innerHTML = `<div class="chart-empty">Log workouts or load sample data to draw your 14-day Daily Progress Report graph.</div>`;
        return;
      }

      const width = 760;
      const height = 250;
      const pad = { top: 24, right: 48, bottom: 38, left: 46 };
      const innerW = width - pad.left - pad.right;
      const innerH = height - pad.top - pad.bottom;

      const maxBurn = Math.max(...trendPoints.map((p) => p.calories || 0), 400);
      const slot = innerW / trendPoints.length;
      const barW = Math.min(26, Math.max(10, slot * 0.45));

      let gridSvg = '';
      for (let t = 0; t <= 4; t++) {
        const pct = t * 25;
        const y = pad.top + innerH - (pct / 100) * innerH;
        gridSvg += `
          <line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}" class="chart-grid-line" />
          <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">${pct}%</text>
        `;
      }

      const coords = trendPoints.map((p, i) => {
        const x = trendPoints.length === 1 ? pad.left + innerW / 2 : pad.left + i * slot + slot / 2;
        const yScore = pad.top + innerH - (p.score / 100) * innerH;
        const burnH = ((p.calories || 0) / maxBurn) * (innerH * 0.65);
        return { x, yScore, burnH, ...p };
      });

      const linePath = coords
        .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yScore.toFixed(1)}`)
        .join(' ');
      const areaPath =
        coords.length > 1
          ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(pad.top + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(pad.top + innerH).toFixed(1)} Z`
          : '';

      const barsAndDots = coords
        .map((c, idx) => {
          const bx = c.x - barW / 2;
          const by = pad.top + innerH - c.burnH;
          const label = c.date.slice(5);
          const showLabel = coords.length <= 10 || idx % 2 === 0 || idx === coords.length - 1;
          return `
            <g>
              <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, c.burnH).toFixed(1)}" rx="4" class="anim-bar-y" style="animation-delay:${(idx * 35).toFixed(0)}ms" fill="rgba(59, 130, 246, 0.30)">
                <title>${escapeXml(c.date)} · Burn: ${Math.round(c.calories || 0)} kcal</title>
              </rect>
              <circle cx="${c.x.toFixed(1)}" cy="${c.yScore.toFixed(1)}" r="4.8" class="chart-dot" style="stroke:${c.isCurrent ? '#f59e0b' : 'var(--accent)'};">
                <title>${escapeXml(c.date)} · Daily Score: ${c.score}% | Burn: ${Math.round(c.calories || 0)} kcal | Sets: ${c.doneSets}/${c.totalSets}</title>
              </circle>
              ${
                showLabel
                  ? `<text x="${c.x.toFixed(1)}" y="${height - 10}" text-anchor="middle" class="chart-axis-text">${escapeXml(label)}</text>`
                  : ''
              }
            </g>
          `;
        })
        .join('');

      container.innerHTML = `
        <div class="report-graph-legend">
          <span><span class="legend-swatch" style="background:var(--accent);"></span> Daily Progress Score (0–100%)</span>
          <span><span class="legend-swatch" style="background:rgba(59,130,246,0.55);"></span> Calories Burned (kcal)</span>
          <span><span class="legend-swatch" style="background:#f59e0b;"></span> Selected Date</span>
        </div>
        <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="14-day Daily Progress Report graph">
          <defs>
            <linearGradient id="dailyReportGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.32" />
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${gridSvg}
          ${areaPath ? `<path d="${areaPath}" fill="url(#dailyReportGrad)" />` : ''}
          ${coords.length > 1 ? `<path d="${linePath}" class="anim-line-draw" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />` : ''}
          ${barsAndDots}
        </svg>
      `;
      return;
    }

    // Mode 'today': Exercise-by-exercise completion bar graph + Muscle Split Donut
    const exercises = currentDraft?.exercises || [];
    if (!exercises.length) {
      container.innerHTML = `<div class="chart-empty">Add exercises to today's workout to draw your Daily Progress Report graph.</div>`;
      return;
    }

    const width = 760;
    const rowH = 32;
    const padTop = 18;
    const padBottom = 18;
    const leftCol = 215;
    const barAreaW = 300;
    const height = Math.max(210, padTop + padBottom + exercises.length * rowH);

    // Build horizontal exercise progress bars
    let rowsSvg = '';
    const catCounts = {};
    exercises.forEach((ex, idx) => {
      const total = (ex.sets || []).length || 1;
      const done = (ex.sets || []).filter((s) => s.done).length;
      const pct = Math.round((done / total) * 100);
      const volKg =
        ex.type === 'strength'
          ? (ex.sets || []).filter((s) => s.done).reduce((sum, s) => sum + (Number(s.weight) || 0) * (Number(s.reps) || 0), 0)
          : 0;
      const color = CATEGORY_COLORS[ex.category] || '#10b981';
      catCounts[ex.category] = (catCounts[ex.category] || 0) + total;

      const y = padTop + idx * rowH;
      const shortName = ex.name.length > 26 ? ex.name.slice(0, 25) + '…' : ex.name;
      const fillW = Math.max(pct > 0 ? 6 : 0, (pct / 100) * barAreaW);
      const statText =
        ex.type === 'strength' && volKg > 0
          ? `${done}/${total} sets · ${Math.round(formatWeight(volKg))} ${unit}`
          : `${done}/${total} sets (${pct}%)`;

      rowsSvg += `
        <g>
          <text x="${leftCol - 12}" y="${y + 16}" text-anchor="end" class="report-ex-label">${escapeXml(shortName)}</text>
          <rect x="${leftCol}" y="${y + 5}" width="${barAreaW}" height="14" rx="7" class="report-bar-track" />
          <rect x="${leftCol}" y="${y + 5}" width="${fillW.toFixed(1)}" height="14" rx="7" class="anim-bar-x" style="animation-delay:${(idx * 55).toFixed(0)}ms" fill="${color}" opacity="0.92">
            <title>${escapeXml(ex.name)}: ${done}/${total} sets (${pct}%)</title>
          </rect>
          <text x="${leftCol + barAreaW + 10}" y="${y + 16}" class="chart-axis-text">${escapeXml(statText)}</text>
        </g>
      `;
    });

    // Donut chart on the right side (cx=665, cy=95, r=46)
    const totalCatSets = Object.values(catCounts).reduce((a, b) => a + b, 0) || 1;
    const cx = 675;
    const cy = Math.min(105, height / 2 - 8);
    const radius = 44;
    const circ = 2 * Math.PI * radius;
    let cumulative = 0;
    const donutSlices = Object.entries(catCounts)
      .map(([cat, count]) => {
        const frac = count / totalCatSets;
        const dash = frac * circ;
        const offset = -cumulative * circ;
        cumulative += frac;
        return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${CATEGORY_COLORS[cat] || '#10b981'}" stroke-width="15" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
      })
      .join('');

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" class="svg-chart" role="img" aria-label="Today's exercise completion and muscle split graph">
        ${rowsSvg}
        <g>
          ${donutSlices}
          <text x="${cx}" y="${cy + 2}" text-anchor="middle" class="ring-val" style="font-size:13px;">${exercises.length} Ex</text>
          <text x="${cx}" y="${cy + 16}" text-anchor="middle" class="ring-sub" style="font-size:9px;">Muscle Mix</text>
          <text x="${cx}" y="${cy + radius + 24}" text-anchor="middle" class="chart-axis-text">Today's Target Split</text>
        </g>
      </svg>
    `;
  }

  global.GymCharts = {
    renderLineTrendChart,
    renderWeightChart,
    renderOrmLineChart,
    renderMuscleRadarChart,
    renderBarChart,
    computeDailyProgressScore,
    drawDailyProgressReportGraph,
  };
})(window);
