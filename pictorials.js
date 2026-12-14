(function (global) {
  'use strict';

  const CATEGORY_ICONS = {
    chest: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 12h16M7 8v8M17 8v8M2 10v4M22 10v4"/>
      </svg>`,
    legs: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M7 4h10l-1.5 7 2 9h-3.5l-2-7-2 7H6.5l2-9z"/>
      </svg>`,
    upper: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 7c2.5-2 5-3 8-3s5.5 1 8 3l-2 5h-2v8H8v-8H6z"/>
      </svg>`,
    lower: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 17l4-8 4 3 6-6M4 20h16"/>
      </svg>`,
    abs: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="7" y="4" width="10" height="16" rx="3"/>
        <path d="M12 4v16M7 9.5h10M7 14.5h10"/>
      </svg>`,
    cardio: `
      <svg viewBox="0 0 24 24" class="cat-svg" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 21s-7-4.5-9-9.2C1.6 8.6 3.7 5 7.2 5c2 0 3.7 1.1 4.8 2.6C13.1 6.1 14.8 5 16.8 5 20.3 5 22.4 8.6 21 11.8 19 16.5 12 21 12 21z"/>
        <path d="M6 12h2.5l1.5-2.5 2.5 5 1.5-2.5H18"/>
      </svg>`,
  };

  function getCategorySvg(catId) {
    return CATEGORY_ICONS[catId] || CATEGORY_ICONS.upper;
  }

  function renderProgressRing(container, pct, centerTop, centerBottom, color) {
    if (!container) return;
    const clamped = Math.max(0, Math.min(100, Math.round(pct || 0)));
    const r = 42;
    const circ = 2 * Math.PI * r;
    const offset = circ - (clamped / 100) * circ;
    const strokeColor = color || 'var(--accent)';

    container.innerHTML = `
      <svg viewBox="0 0 108 108" class="progress-ring-svg" role="img" aria-label="${clamped}% progress">
        <circle cx="54" cy="54" r="${r}" class="ring-track" />
        <circle cx="54" cy="54" r="${r}" class="ring-fill"
          stroke="${strokeColor}"
          stroke-dasharray="${circ.toFixed(1)}"
          stroke-dashoffset="${offset.toFixed(1)}" />
        <text x="54" y="51" text-anchor="middle" class="ring-val">${centerTop || `${clamped}%`}</text>
        <text x="54" y="67" text-anchor="middle" class="ring-sub">${centerBottom || 'Done'}</text>
      </svg>
    `;
  }

  function renderBodyMuscleMap(container, activeCategories) {
    if (!container) return;
    const active = new Set(activeCategories || []);
    const isChest = active.has('chest');
    const isUpper = active.has('upper');
    const isAbs = active.has('abs');
    const isLegs = active.has('legs');
    const isLower = active.has('lower');
    const isCardio = active.has('cardio');

    container.innerHTML = `
      <div class="muscle-map-wrap">
        <svg viewBox="0 0 180 220" class="muscle-map-svg" role="img" aria-label="Targeted muscle groups illustration">
          <!-- Cardio Halo -->
          ${
            isCardio
              ? `<circle cx="90" cy="70" r="56" data-anatomy-cat="cardio" class="cardio-halo-ring" fill="none" stroke="#ef4444" stroke-width="1.6" stroke-dasharray="5 5" opacity="0.72" />`
              : `<circle cx="90" cy="70" r="56" data-anatomy-cat="cardio" fill="none" stroke="rgba(239,68,68,0.18)" stroke-width="1.2" stroke-dasharray="4 6" />`
          }
          <!-- Head & Neck -->
          <circle cx="90" cy="24" r="13" class="body-base" />
          <rect x="84" y="37" width="12" height="8" rx="3" class="body-base" />

          <!-- Shoulders & Arms (Upper Body) -->
          <path d="M52 50 Q42 54 40 72 L35 110 Q34 115 40 116 L47 114 L54 78" data-anatomy-cat="upper" class="muscle-zone ${isUpper ? 'active-upper' : ''}" />
          <path d="M128 50 Q138 54 140 72 L145 110 Q146 115 140 116 L133 114 L126 78" data-anatomy-cat="upper" class="muscle-zone ${isUpper ? 'active-upper' : ''}" />
          <path d="M54 47 Q90 41 126 47 L122 57 L58 57 Z" data-anatomy-cat="upper" class="muscle-zone ${isUpper ? 'active-upper' : ''}" />

          <!-- Chest -->
          <path d="M58 58 L89 58 L89 80 Q70 83 58 75 Z" data-anatomy-cat="chest" class="muscle-zone ${isChest ? 'active-chest' : ''}" />
          <path d="M91 58 L122 58 L122 75 Q110 83 91 80 Z" data-anatomy-cat="chest" class="muscle-zone ${isChest ? 'active-chest' : ''}" />

          <!-- Abs & Core -->
          <rect x="69" y="83" width="19" height="12" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />
          <rect x="92" y="83" width="19" height="12" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />
          <rect x="70" y="97" width="18" height="11" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />
          <rect x="92" y="97" width="18" height="11" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />
          <rect x="72" y="110" width="16" height="11" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />
          <rect x="92" y="110" width="16" height="11" rx="3" data-anatomy-cat="abs" class="muscle-zone ${isAbs ? 'active-abs' : ''}" />

          <!-- Hips / Glutes / Lower Body -->
          <path d="M62 124 L118 124 L122 140 L92 142 L88 142 L58 140 Z" data-anatomy-cat="lower" class="muscle-zone ${isLower ? 'active-lower' : ''}" />

          <!-- Quads & Legs -->
          <path d="M59 143 L87 144 L83 180 L64 180 Z" data-anatomy-cat="legs" class="muscle-zone ${isLegs ? 'active-legs' : ''}" />
          <path d="M93 144 L121 143 L116 180 L97 180 Z" data-anatomy-cat="legs" class="muscle-zone ${isLegs ? 'active-legs' : ''}" />

          <!-- Calves (Legs + Lower) -->
          <path d="M65 184 L82 184 L79 212 L68 212 Z" data-anatomy-cat="legs" class="muscle-zone ${isLegs || isLower ? 'active-legs' : ''}" />
          <path d="M98 184 L115 184 L112 212 L101 212 Z" data-anatomy-cat="legs" class="muscle-zone ${isLegs || isLower ? 'active-legs' : ''}" />
        </svg>
        <div class="muscle-map-legend">
          ${isChest ? '<span class="cat-badge cat-chest">Chest</span>' : ''}
          ${isUpper ? '<span class="cat-badge cat-upper">Upper</span>' : ''}
          ${isAbs ? '<span class="cat-badge cat-abs">Abs</span>' : ''}
          ${isLegs ? '<span class="cat-badge cat-legs">Legs</span>' : ''}
          ${isLower ? '<span class="cat-badge cat-lower">Lower</span>' : ''}
          ${isCardio ? '<span class="cat-badge cat-cardio">Fat Burn</span>' : ''}
        </div>
      </div>
    `;
  }

  function initCyberBackdrop() {
    const canvas = document.getElementById('cyber-bg-canvas');
    if (!canvas) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let nodes = [];
    let stars = [];
    let sparks = [];
    let gyroAngle = 0;
    const mouse = { x: -9999, y: -9999 };

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const starCount = width < 700 ? 45 : 95;
      stars = Array.from({ length: starCount }, (_, i) => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: Math.random() * 1.15 + 0.35,
        phase: Math.random() * Math.PI * 2,
        speed: 0.015 + Math.random() * 0.025,
        hue: i % 4 === 0 ? '188, 19, 254' : '0, 243, 255',
      }));

      const count = width < 700 ? 28 : 56;
      nodes = Array.from({ length: count }, (_, i) => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.38,
        vy: (Math.random() - 0.5) * 0.38,
        r: Math.random() * 1.8 + 1,
        hue: i % 5 === 0 ? '255, 0, 127' : i % 2 === 0 ? '188, 19, 254' : '0, 243, 255',
      }));
    }

    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', (e) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    });

    resize();

    function tick() {
      ctx.clearRect(0, 0, width, height);
      gyroAngle += 0.0022;
      const px = mouse.x > 0 ? ((mouse.x / Math.max(1, width)) - 0.5) * 18 : 0;
      const py = mouse.y > 0 ? ((mouse.y / Math.max(1, height)) - 0.5) * 14 : 0;

      // Subtle cosmic starfield
      for (let i = 0; i < stars.length; i++) {
        const st = stars[i];
        st.phase += st.speed;
        const alpha = 0.16 + Math.abs(Math.sin(st.phase)) * 0.44;
        ctx.beginPath();
        ctx.arc(st.x + px * 0.25, st.y + py * 0.25, st.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${st.hue}, ${alpha.toFixed(2)})`;
        ctx.fill();
      }

      // Rotating holographic gyro portal in cosmic backdrop
      const gx = width * 0.82 + px * 0.9;
      const gy = height * 0.24 + py * 0.9;
      const baseR = Math.min(width, height) * 0.24;
      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate(gyroAngle);
      ctx.beginPath();
      ctx.arc(0, 0, baseR, 0, Math.PI * 2);
      ctx.setLineDash([12, 16, 4, 14]);
      ctx.strokeStyle = 'rgba(0, 243, 255, 0.11)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.rotate(-gyroAngle * 1.7);
      ctx.beginPath();
      ctx.arc(0, 0, baseR * 0.72, 0, Math.PI * 2);
      ctx.setLineDash([6, 12]);
      ctx.strokeStyle = 'rgba(188, 19, 254, 0.12)';
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      const maxDist = width < 700 ? 110 : 145;

      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        a.x += a.vx;
        a.y += a.vy;
        if (a.x < 0 || a.x > width) a.vx *= -1;
        if (a.y < 0 || a.y > height) a.vy *= -1;

        ctx.beginPath();
        ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${a.hue}, 0.72)`;
        ctx.fill();

        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < maxDist) {
            const alpha = (1 - dist / maxDist) * 0.22;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(0, 243, 255, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }

        const mdx = a.x - mouse.x;
        const mdy = a.y - mouse.y;
        const mdist = Math.hypot(mdx, mdy);
        if (mdist < 160) {
          const alpha = (1 - mdist / 160) * 0.35;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.strokeStyle = `rgba(188, 19, 254, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      for (let s = sparks.length - 1; s >= 0; s--) {
        const sp = sparks[s];
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vy += 0.08;
        sp.life -= 0.022;
        if (sp.life <= 0) {
          sparks.splice(s, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${sp.hue}, ${sp.life.toFixed(2)})`;
        ctx.fill();
      }

      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);

    return function burst() {
      const cx = width * 0.5;
      const cy = height * 0.32;
      const palette = ['0, 243, 255', '188, 19, 254', '255, 0, 127', '16, 185, 129'];
      for (let i = 0; i < 42; i++) {
        const angle = (Math.PI * 2 * i) / 42 + Math.random() * 0.2;
        const speed = 2.4 + Math.random() * 4.5;
        sparks.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 1.5,
          r: 2 + Math.random() * 2.4,
          life: 1,
          hue: palette[i % palette.length],
        });
      }
    };
  }

  function initCardSpotlights() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    document.addEventListener('pointermove', (e) => {
      const target = e.target.closest('.card, .kpi-card, .exercise-card');
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
      target.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
    }, { passive: true });
  }

  const burstFn = initCyberBackdrop() || function () {};
  initCardSpotlights();

  global.GymPictorials = {
    getCategorySvg,
    renderProgressRing,
    renderBodyMuscleMap,
    triggerCelebrationBurst: burstFn,
  };
})(window);
