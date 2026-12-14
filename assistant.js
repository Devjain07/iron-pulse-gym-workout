(function (global) {
  'use strict';

  function stripForSpeech(text) {
    return String(text || '')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
      .replace(/[*_`#]/g, '')
      .replace(/[~≈]/g, 'about ')
      .replace(/(\d+)\s*[×x]\s*(\d+)/gi, '$1 sets of $2')
      .replace(/\b1RM\b/gi, 'one rep max')
      .replace(/\bTDEE\b/g, 'daily calorie burn')
      .replace(/\bDOMS\b/g, 'post-workout muscle soreness')
      .replace(/(\d+(?:\.\d+)?)\s*kg\/week/gi, '$1 kilograms per week')
      .replace(/(\d+(?:\.\d+)?)\s*kg\b/gi, '$1 kilograms')
      .replace(/(\d+(?:\.\d+)?)\s*lbs?\b/gi, '$1 pounds')
      .replace(/(\d+(?:\.\d+)?)\s*kcal\/day/gi, '$1 calories per day')
      .replace(/(\d+(?:\.\d+)?)\s*kcal\b/gi, '$1 calories')
      .replace(/(\d+(?:\.\d+)?)\s*g\/day/gi, '$1 grams per day')
      .replace(/(\d+(?:\.\d+)?)\s*L\/day/gi, '$1 liters per day')
      .replace(/[•·]/g, ', ')
      .replace(/\n+/g, '. ')
      .replace(/\s{2,}/g, ' ')
      .replace(/\.\s*\./g, '.')
      .trim();
  }

  function splitSpeechSentences(cleanText) {
    const parts = cleanText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1);
    return parts.length ? parts : [cleanText];
  }

  function scoreFemaleVoice(v) {
    const name = `${v.name || ''}`.toLowerCase();
    const lang = `${v.lang || ''}`.toLowerCase();
    let score = lang.startsWith('en') ? 60 : -100;

    if (/\b(aria|jenny|sonia|libby|natasha|neerja|clara|molly|maisie|michelle|emma|ava|allison|samantha|victoria|karen|moira|tessa|hazel|susan|zira|female|woman)\b/.test(name)) {
      score += 220;
    }
    if (/google (uk english female|us english)/i.test(v.name || '')) {
      score += 210;
    }
    if (/\b(natural|neural|online)\b/.test(name)) {
      score += 90;
    }
    if (/en-(us|gb|in|au)/i.test(lang)) {
      score += 20;
    }
    if (/\b(david|mark|george|daniel|guy|ryan|eric|christopher|steffan|ravi|prabhat|james|male)\b/.test(name)) {
      score -= 180;
    }
    return score;
  }

  function calculate1RM(weight, reps, model) {
    const w = Math.max(0, Number(weight) || 0);
    const r = Math.min(20, Math.max(1, Math.round(Number(reps) || 1)));
    if (w <= 0) return 0;
    if (r === 1) return Math.round(w * 10) / 10;
    if (model === 'brzycki') {
      return Math.round((w * (36 / Math.max(1, 37 - r))) * 10) / 10;
    }
    if (model === 'lombardi') {
      return Math.round((w * Math.pow(r, 0.1)) * 10) / 10;
    }
    return Math.round((w * (1 + r / 30)) * 10) / 10;
  }

  function computePlateLoad(targetWeight, unit) {
    const isLbs = unit === 'lbs';
    const barWeight = isLbs ? 45 : 20;
    const plateSet = isLbs ? [45, 35, 25, 10, 5, 2.5] : [25, 20, 15, 10, 5, 2.5, 1.25];
    if (targetWeight <= barWeight) {
      return { barWeight, perSide: [], remainder: 0, total: barWeight };
    }
    let eachSide = (targetWeight - barWeight) / 2;
    const perSide = [];
    for (const plate of plateSet) {
      while (eachSide + 1e-6 >= plate) {
        perSide.push(plate);
        eachSide -= plate;
      }
    }
    const loadedPerSide = perSide.reduce((a, b) => a + b, 0);
    return {
      barWeight,
      perSide,
      remainder: Math.round(eachSide * 2 * 100) / 100,
      total: Math.round((barWeight + loadedPerSide * 2) * 100) / 100,
    };
  }

  function findBestMatchingExercise(query, allExercises) {
    const q = query.toLowerCase();
    const aliases = {
      bench: 'bench-press',
      'incline press': 'incline-db-press',
      crossover: 'cable-crossover',
      fly: 'db-flyes',
      flyes: 'db-flyes',
      pushup: 'push-ups',
      'push up': 'push-ups',
      dip: 'chest-dips',
      squat: 'back-squat',
      'leg press': 'leg-press',
      lunge: 'walking-lunges',
      'leg extension': 'leg-extension',
      'leg curl': 'lying-leg-curl',
      hamstring: 'lying-leg-curl',
      'standing calf': 'standing-calf-raise',
      'seated calf': 'seated-calf-raise',
      calf: 'standing-calf-raise',
      pulldown: 'lat-pulldown',
      'lat pull': 'lat-pulldown',
      'cable row': 'seated-cable-row',
      'barbell row': 'barbell-row',
      row: 'seated-cable-row',
      shoulder: 'ohp-db',
      overhead: 'ohp-db',
      lateral: 'lateral-raises',
      bicep: 'db-bicep-curl',
      curl: 'db-bicep-curl',
      hammer: 'hammer-curls',
      tricep: 'tricep-pushdown',
      pushdown: 'tricep-pushdown',
      'face pull': 'face-pulls',
      rdl: 'romanian-deadlift',
      romanian: 'romanian-deadlift',
      deadlift: 'romanian-deadlift',
      bulgarian: 'bulgarian-split-squat',
      split: 'bulgarian-split-squat',
      hip: 'hip-thrust',
      glute: 'hip-thrust',
      'step up': 'step-ups',
      'leg raise': 'hanging-leg-raises',
      crunch: 'cable-crunches',
      plank: 'plank-hold',
      twist: 'russian-twists',
      bicycle: 'bicycle-crunches',
      climber: 'mountain-climbers',
      treadmill: 'incline-treadmill',
      hiit: 'hiit-sprints',
      sprint: 'hiit-sprints',
      rowing: 'rowing-machine',
      rower: 'rowing-machine',
      rope: 'jump-rope',
      stair: 'stair-climber',
      kettlebell: 'kb-swings',
      swing: 'kb-swings',
    };

    for (const ex of allExercises) {
      if (q.includes(ex.name.toLowerCase())) return ex;
    }
    for (const [key, id] of Object.entries(aliases)) {
      if (q.includes(key)) {
        const found = allExercises.find((e) => e.id === id);
        if (found) return found;
      }
    }
    return null;
  }

  function generateAssistantReply(rawQuery, ctx) {
    const query = (rawQuery || '').trim();
    const q = query.toLowerCase();
    const {
      state,
      currentDraft,
      formatWeight,
      getAllExercises,
      computeHealthMetrics,
      getLatestLoggedWeightKg,
      getExerciseGuide,
    } = ctx;

    const profile = state.profile || {};
    const unit = state.settings?.unit || 'kg';
    const latestKg = getLatestLoggedWeightKg();
    const metrics = computeHealthMetrics(profile, latestKg);
    const allExercises = getAllExercises();

    // 1. Urgent / Red-Flag Medical Safety Check
    if (
      /\b(chest pain|dizzy|dizziness|faint|fainting|shortness of breath|pass out|numbness|tingling|heart palpitation|blurred vision)\b/.test(
        q
      )
    ) {
      return (
        `🩺 **Doctor-Style Safety Guidance:**\n` +
        `Please **stop your workout immediately**, sit or lie down safely, and sip water slowly.\n` +
        `• Symptoms like chest pain, dizziness, fainting, or unusual shortness of breath should **never** be pushed through.\n` +
        `• If symptoms do not settle quickly or feel severe, seek in-person medical evaluation right away.\n` +
        `• Note: I am an AI fitness & wellness assistant—not a replacement for an in-person physician.`
      );
    }

    // 2. Joint Pain / Injury / Discomfort Guidance
    if (/\b(pain|hurt|hurts|ache|injury|injured|sore|soreness|knee|back|shoulder|wrist|ankle|cramp)\b/.test(q)) {
      if (q.includes('sore') || q.includes('doms')) {
        return (
          `🩺 **Muscle Soreness (DOMS) vs. Injury Advice:**\n` +
          `• **Normal soreness** feels dull and symmetrical 24–48 hours after training and eases once you warm up.\n` +
          `• **What to do:** Stay hydrated (${profile.dailyWaterGoalL || 3} L/day), hit your protein target, get 7–8 hours of sleep, and keep your Sunday Active Recovery walk.\n` +
          `• **Warning sign:** Sharp, stabbing, or one-sided joint pain means stop that movement and rest or consult a doctor/physiotherapist.`
        );
      }
      if (q.includes('knee')) {
        return (
          `🩺 **Knee Comfort & Training Adjustments:**\n` +
          `• **Check form:** Keep knees tracking over toes (not caving inward) on squats and lunges, and warm up 5 minutes on a bike or light walk first.\n` +
          `• **Safer swaps today:** Use **45° Leg Press** (moderate depth) or **Romanian Deadlift / Hip Thrust** to train legs with less knee shear.\n` +
          `• If there is swelling, locking, or sharp pain, rest the joint and consult an orthopedic doctor.`
        );
      }
      if (q.includes('back')) {
        return (
          `🩺 **Lower Back Protection Guidance:**\n` +
          `• **Brace first:** Take a deep breath into your belly before squatting or hinging, and keep a neutral flat spine—never round under load.\n` +
          `• **Safer swaps today:** Switch Bent-Over Barbell Rows for **Seated Cable Row** or **Wide-Grip Lat Pulldown** to support your spine.\n` +
          `• If pain radiates down your leg or causes numbness, stop lifting and get a medical checkup.`
        );
      }
      if (q.includes('shoulder')) {
        return (
          `🩺 **Shoulder Health & Form Guidance:**\n` +
          `• **Check alignment:** Tuck elbows ~45° on Bench Press & Overhead Press instead of flaring 90° out.\n` +
          `• **Strengthen stabilizers:** Add **Cable Face Pulls** light for 3×15 to protect your rotator cuff.\n` +
          `• Avoid painful overhead ranges and consult a physician if pain persists at rest or night.`
        );
      }
      return (
        `🩺 **General Joint & Recovery Advice:**\n` +
        `• Distinguish mild muscular fatigue from sharp joint pain—never lift through sharp pain.\n` +
        `• Drop working weight by 20–30%, focus on slow 3-second control, and warm up with light cardio first.\n` +
        `• If pain is accompanied by swelling, heat, or persists beyond a few days, consult a licensed doctor.`
      );
    }

    // 2.5. Barbell Plate Math, 1RM Estimator, Warm-Up Ramp & Progressive Overload
    if (/\b(plate|plates|barbell load|load bar)\b/.test(q)) {
      const m = q.match(/(\d+(?:\.\d+)?)\s*(lbs?|kg)?/);
      const askUnit = m?.[2]?.startsWith('lb') ? 'lbs' : m?.[2] === 'kg' ? 'kg' : unit;
      const target = m ? Number(m[1]) : askUnit === 'lbs' ? 135 : 60;
      const load = computePlateLoad(target, askUnit);
      const sideText = load.perSide.length
        ? load.perSide.map((p) => `${p} ${askUnit}`).join(' + ')
        : 'Empty bar only';
      return (
        `🏋️ **Barbell Plate Loading for ${target} ${askUnit}:**\n` +
        `• **Olympic Bar:** ${load.barWeight} ${askUnit}\n` +
        `• **Each Side:** **${sideText}**\n` +
        `• **Exact Total:** ${load.total} ${askUnit}` +
        (load.remainder > 0 ? ` (${load.remainder} ${askUnit} short of exact target — add micro-plates if available)` : '') +
        `\n\nTip: You can also use the **🏋️ Plates** button in the top bar anytime!`
      );
    }

    if (/\b(1rm|one rep max|max lift|epley|brzycki|lombardi)\b/.test(q)) {
      const nums = [...q.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
      const w = nums.length >= 2 ? nums[1] || nums[0] : nums[0] || 60;
      const cleanNums = q.replace(/\b1rm\b/g, '').match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
      const liftW = cleanNums[0] || w;
      const reps = Math.min(20, Math.max(1, Math.round(cleanNums[1] || 5)));
      const ormModel = state.settings?.ormFormula || 'epley';
      const est1RM = calculate1RM(liftW, reps, ormModel);
      const modelLabel = ormModel === 'brzycki' ? 'Brzycki' : ormModel === 'lombardi' ? 'Lombardi' : 'Epley';
      const work80 = Math.round(est1RM * 0.8 * 2) / 2;
      const work70 = Math.round(est1RM * 0.7 * 2) / 2;
      return (
        `📈 **1-Rep Max (1RM) Estimate (${modelLabel} Model):**\n` +
        `• Based on **${liftW} ${unit} × ${reps} reps**, your estimated **1RM is ${est1RM} ${unit}**.\n` +
        `• **Strength Zone (~80%):** ~${work80} ${unit} for 5–6 reps\n` +
        `• **Hypertrophy Zone (~70%):** ~${work70} ${unit} for 10–12 reps`
      );
    }

    if (/\b(warm ?up|ramp|prepare|stretch)\b/.test(q)) {
      return (
        `🔥 **5-Minute Smart Warm-Up Protocol (Injury Prevention):**\n` +
        `• **2–3 min Light Pulse:** Brisk treadmill incline walk, rowing, or arm swings + hip circles.\n` +
        `• **Ramp-Up Sets on Exercise #1:**\n` +
        `  1. Empty bar / light weight × 10 easy reps\n` +
        `  2. ~50% working weight × 6 crisp reps\n` +
        `  3. ~75% working weight × 3 fast reps\n` +
        `• Then rest 60 seconds and crush your first real working set!`
      );
    }

    if (/\b(overload|plateau|heavier|increase weight|progress faster)\b/.test(q)) {
      return (
        `🚀 **Double-Progression Rule (Never Plateau):**\n` +
        `• Suppose your target is **8–12 reps**. Stay at your current weight until every set hits **12 clean reps**.\n` +
        `• Next workout, add **+2.5 kg (or +5 lbs)** and work back up from 8 reps.\n` +
        `• Also aim for 7.5–8h sleep and hit your daily protein target so muscles actually adapt!`
      );
    }

    // 3. Specific Exercise Form & Step-by-Step Query
    const matchedEx = findBestMatchingExercise(q, allExercises);
    if (matchedEx && /\b(how|step|form|do|perform|explain|guide|muscle|machine|instruct|tip|what is)\b/.test(q) || (matchedEx && q.split(/\s+/).length <= 4)) {
      const guide = getExerciseGuide(matchedEx.id, matchedEx.category);
      const stepsText = guide.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
      return (
        `🏋️ **${matchedEx.name}** (${matchedEx.equipment || 'Gym'})\n` +
        `• **Targets:** ${guide.muscles}\n` +
        `• **Breathing:** ${guide.breathing}\n` +
        `• **Step-by-Step:**\n${stepsText}\n` +
        `• **Pro Cue:** ${matchedEx.tip || 'Control every rep smoothly.'}`
      );
    }

    // 4. Calories, Macros, Diet, BMI, Fat Loss
    if (
      /\b(calori|kcal|diet|eat|food|meal|protein|macro|carb|fat loss|lose weight|reduce weight|weight loss|bmi|bmr|tdee|water|hydrat)\b/.test(
        q
      )
    ) {
      const wKg = metrics.weightKg || 75;
      const proteinLow = Math.round(wKg * 1.6);
      const proteinHigh = Math.round(wKg * 2.0);
      const waterGoal = profile.dailyWaterGoalL || 3.0;
      const bmiText = metrics.bmi ? `${metrics.bmi} (${metrics.bmiCategory})` : 'Update height & weight in Profile';
      const intakeText = metrics.recommendedIntake ? `${metrics.recommendedIntake} kcal/day` : '1,900–2,200 kcal/day';
      const tdeeText = metrics.tdee ? `${metrics.tdee} kcal/day` : '—';

      return (
        `🩺 **Personalized Nutrition & Weight-Loss Plan:**\n` +
        `• **Current Stats:** Weight ${formatWeight(wKg)} ${unit} · BMI: **${bmiText}** · Maintenance (TDEE): **${tdeeText}**\n` +
        `• **Daily Calorie Target:** **${intakeText}** (a steady ~450 kcal deficit supports safe fat loss of ~0.4–0.6 kg/week without losing muscle).\n` +
        `• **Daily Protein Goal:** **${proteinLow}–${proteinHigh} g/day** (eggs, chicken, fish, paneer, tofu, Greek yogurt, lentils, whey) to keep you full and protect muscle.\n` +
        `• **Hydration & Habits:** Aim for **${waterGoal} L water/day**, 8,000–10,000 steps, and 7–8 hours of sleep.`
      );
    }

    // 5. Today's Workout / 6-Day Plan Query
    if (/\b(today|workout|plan|routine|schedule|split|next|chest|legs|upper|lower|abs|cardio)\b/.test(q)) {
      if (q.includes('chest') || q.includes('legs') || q.includes('upper') || q.includes('lower') || q.includes('abs') || q.includes('cardio')) {
        const catMap = [
          { key: 'chest', cat: 'chest' },
          { key: 'legs', cat: 'legs' },
          { key: 'upper', cat: 'upper' },
          { key: 'lower', cat: 'lower' },
          { key: 'abs', cat: 'abs' },
          { key: 'cardio', cat: 'cardio' },
        ];
        const hit = catMap.find((c) => q.includes(c.key));
        if (hit && !q.includes('today') && !q.includes('plan')) {
          const list = allExercises
            .filter((e) => e.category === hit.cat)
            .slice(0, 6)
            .map((e) => `• **${e.name}** (${e.defaultSets}×${e.defaultReps})`)
            .join('\n');
          return `💪 **Top ${hit.key.toUpperCase()} Exercises in Your Library:**\n${list}\n\nAsk me *"How to do [exercise name]"* for step-by-step form instructions!`;
        }
      }

      const dayTitle = currentDraft?.dayTitle || 'Today’s Session';
      const exNames = (currentDraft?.exercises || []).map((e) => e.name);
      const doneSets = (currentDraft?.exercises || []).reduce(
        (acc, ex) => acc + (ex.sets || []).filter((s) => s.done).length,
        0
      );
      const totalSets = (currentDraft?.exercises || []).reduce((acc, ex) => acc + (ex.sets || []).length, 0);

      return (
        `📅 **Your Active Session — Day ${currentDraft?.dayNumber || 1}: ${dayTitle}**\n` +
        `• **Progress:** ${doneSets} of ${totalSets} sets completed so far.\n` +
        `• **Exercises queued:** ${exNames.length ? exNames.join(', ') : 'Active Recovery / Walk'}\n` +
        `• **Coach Tip:** Warm up 5 minutes first, rest 60–90s between strength sets, and finish strong with your cardio/steps!`
      );
    }

    // 6. Helpful Conversational Fallback
    const persona = state.settings?.coachPersona || 'friendly';
    const personaIntro =
      persona === 'pro'
        ? `📊 **Aria — Pro Strength Analyst Mode:** Ready for telemetry, plate loading, and ${state.settings?.ormFormula || 'epley'} 1RM analysis.`
        : persona === 'clinical'
          ? `🩺 **Aria — Concise Wellness Mode:** Ask direct biomechanics, joint safety, or nutrition questions.`
          : `👋 **Hi! I’m Aria — your Iron Pulse Gym Workout AI Coach.**`;
    return (
      `${personaIntro}\n` +
      `You can type or tap **🎙️ Speak** to ask me anything, such as:\n` +
      `• *"How do I perform Barbell Bench Press step by step?"*\n` +
      `• *"Plates for 80 kg"* or *"1RM for 70 kg 6 reps"*\n` +
      `• *"How many calories and protein should I eat to lose weight?"*\n` +
      `• *"My knees hurt during squats — what safer exercises can I do?"*\n` +
      `• *"What is my workout routine today?"*\n\n` +
      `*(General fitness & wellness coaching — always consult a licensed doctor for medical diagnosis or acute injury.)*`
    );
  }

  function createAssistantController(ctx) {
    let isOpen = false;
    let autoSpeak = true;
    let recognition = null;
    let isListening = false;
    let speechCancelled = false;
    let selectedVoiceURI = '';
    try {
      selectedVoiceURI = localStorage.getItem('ironpulse_voice_uri') || '';
    } catch {
      selectedVoiceURI = '';
    }

    const messages = [
      {
        role: 'assistant',
        text:
          `👋 **Welcome to Iron Pulse Gym Workout! I’m Aria**, your AI Gym, Nutrition & Health Coach.\n` +
          `Ask me about **exercise steps**, **barbell plates**, **1RM math**, **calorie & protein goals**, or **recovery advice**.\n` +
          `Tap **🎙️ Speak** anytime—I speak back in a calm, natural voice!`,
      },
    ];

    function getBestVoicesList() {
      if (!('speechSynthesis' in window)) return [];
      const voices = window.speechSynthesis.getVoices() || [];
      return voices
        .slice()
        .filter((v) => /^en/i.test(v.lang))
        .sort((a, b) => scoreFemaleVoice(b) - scoreFemaleVoice(a));
    }

    function populateVoiceSelect() {
      const sel = document.getElementById('assistant-voice-select');
      if (!sel) return;
      const list = getBestVoicesList();
      if (!list.length) {
        sel.innerHTML = '<option value="">Default System Voice</option>';
        return;
      }
      const chosen =
        (selectedVoiceURI && list.find((v) => v.voiceURI === selectedVoiceURI)) || list[0];
      selectedVoiceURI = chosen.voiceURI;
      sel.innerHTML = list
        .slice(0, 12)
        .map((v) => {
          const isFem = scoreFemaleVoice(v) >= 200;
          const badge = isFem ? '👩 ' : '';
          const cleanName = v.name.replace(/Microsoft |Google |Desktop /g, '').slice(0, 32);
          return `<option value="${ctx.escapeHtml(v.voiceURI)}">${badge}${ctx.escapeHtml(cleanName)} (${ctx.escapeHtml(v.lang)})</option>`;
        })
        .join('');
      sel.value = selectedVoiceURI;
    }

    function stopSpeaking() {
      speechCancelled = true;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      document.getElementById('btn-assistant-stop-voice')?.classList.add('hidden');
      document.querySelector('.assistant-avatar')?.classList.remove('speaking');
    }

    function speakText(text) {
      if (!('speechSynthesis' in window)) return;
      stopSpeaking();
      const clean = stripForSpeech(text);
      if (!clean) return;

      speechCancelled = false;
      const sentences = splitSpeechSentences(clean);
      const sortedVoices = getBestVoicesList();
      const allVoices = window.speechSynthesis.getVoices() || [];
      const preferred =
        allVoices.find((v) => selectedVoiceURI && v.voiceURI === selectedVoiceURI) ||
        sortedVoices[0] ||
        allVoices.find((v) => /en/i.test(v.lang));

      const stopBtn = document.getElementById('btn-assistant-stop-voice');
      stopBtn?.classList.remove('hidden');
      document.querySelector('.assistant-avatar')?.classList.add('speaking');

      let idx = 0;
      function speakNext() {
        if (speechCancelled || idx >= sentences.length) {
          stopBtn?.classList.add('hidden');
          document.querySelector('.assistant-avatar')?.classList.remove('speaking');
          return;
        }
        const utter = new SpeechSynthesisUtterance(sentences[idx]);
        idx += 1;
        const rateVal = Number(ctx.state?.settings?.voiceRate);
        const pitchVal = Number(ctx.state?.settings?.voicePitch);
        utter.rate = Number.isFinite(rateVal) ? Math.min(1.3, Math.max(0.75, rateVal)) : 0.96;
        utter.pitch = Number.isFinite(pitchVal) ? Math.min(1.25, Math.max(0.85, pitchVal)) : 1.07;
        utter.volume = 1.0;
        if (preferred) {
          utter.voice = preferred;
          utter.lang = preferred.lang || 'en-US';
        }
        utter.onend = () => {
          if (!speechCancelled) {
            speakNext();
          }
        };
        utter.onerror = () => {
          stopBtn?.classList.add('hidden');
          document.querySelector('.assistant-avatar')?.classList.remove('speaking');
        };
        window.speechSynthesis.speak(utter);
      }
      speakNext();
    }

    function formatMsgHtml(text) {
      return ctx
        .escapeHtml(text)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br>');
    }

    function renderMessages() {
      const list = document.getElementById('assistant-messages');
      if (!list) return;
      list.innerHTML = messages
        .map(
          (m, idx) => `
          <div class="chat-msg ${m.role === 'user' ? 'chat-user' : 'chat-bot'}">
            <div class="chat-bubble">${formatMsgHtml(m.text)}</div>
            ${
              m.role === 'assistant'
                ? `<button type="button" class="btn btn-ghost btn-xs chat-speak-btn" data-speak-idx="${idx}" title="Listen aloud">🔊 Listen</button>`
                : ''
            }
          </div>
        `
        )
        .join('');
      list.scrollTop = list.scrollHeight;
    }

    function sendUserMessage(text, wasSpoken) {
      const trimmed = (text || '').trim();
      if (!trimmed) return;
      messages.push({ role: 'user', text: trimmed });
      const reply = generateAssistantReply(trimmed, ctx);
      messages.push({ role: 'assistant', text: reply });
      renderMessages();

      // Always speak back when asked by speaking, or when Auto-Speak is on
      if (wasSpoken || autoSpeak) {
        speakText(reply);
      }
    }

    function toggleDrawer(forceState) {
      isOpen = typeof forceState === 'boolean' ? forceState : !isOpen;
      const drawer = document.getElementById('assistant-drawer');
      if (!drawer) return;
      drawer.classList.toggle('hidden', !isOpen);
      if (isOpen) {
        renderMessages();
        document.getElementById('assistant-input')?.focus();
      }
    }

    function toggleVoiceInput() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const micBtn = document.getElementById('btn-assistant-mic');
      const statusEl = document.getElementById('assistant-voice-status');

      if (!SpeechRec) {
        ctx.showToast('Voice input is supported in Chrome or Edge browsers. Please type your question!');
        return;
      }

      if (isListening && recognition) {
        recognition.stop();
        return;
      }

      stopSpeaking();
      recognition = new SpeechRec();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      isListening = true;
      micBtn?.classList.add('listening');
      if (statusEl) {
        statusEl.textContent = '🎙️ Listening... Speak your question now';
        statusEl.classList.remove('hidden');
      }

      let finalTranscript = '';
      recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const t = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += t + ' ';
          } else {
            interim += t;
          }
        }
        const inputEl = document.getElementById('assistant-input');
        if (inputEl) inputEl.value = (finalTranscript + interim).trim();
      };

      recognition.onend = () => {
        isListening = false;
        micBtn?.classList.remove('listening');
        statusEl?.classList.add('hidden');
        const spokenText = (finalTranscript || document.getElementById('assistant-input')?.value || '').trim();
        if (spokenText) {
          document.getElementById('assistant-input').value = '';
          sendUserMessage(spokenText, true);
        }
      };

      recognition.onerror = (ev) => {
        isListening = false;
        micBtn?.classList.remove('listening');
        statusEl?.classList.add('hidden');
        if (ev.error !== 'aborted') {
          ctx.showToast(`Microphone error (${ev.error}). Check browser mic permission.`);
        }
      };

      recognition.start();
    }

    function bind() {
      document.getElementById('btn-open-assistant')?.addEventListener('click', () => toggleDrawer());
      document.getElementById('btn-close-assistant')?.addEventListener('click', () => toggleDrawer(false));

      document.getElementById('btn-assistant-send')?.addEventListener('click', () => {
        const inp = document.getElementById('assistant-input');
        const val = inp.value;
        inp.value = '';
        sendUserMessage(val, false);
      });

      document.getElementById('assistant-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const val = e.target.value;
          e.target.value = '';
          sendUserMessage(val, false);
        }
      });

      document.getElementById('btn-assistant-mic')?.addEventListener('click', toggleVoiceInput);
      document.getElementById('btn-assistant-stop-voice')?.addEventListener('click', stopSpeaking);

      const autoBtn = document.getElementById('btn-assistant-autospeak');
      autoBtn?.addEventListener('click', () => {
        autoSpeak = !autoSpeak;
        autoBtn.textContent = autoSpeak ? '🔊 Auto-Speak: ON' : '🔇 Auto-Speak: OFF';
        if (!autoSpeak) stopSpeaking();
      });

      document.getElementById('assistant-quick-chips')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-ask]');
        if (!chip) return;
        sendUserMessage(chip.dataset.ask, false);
      });

      document.getElementById('assistant-messages')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-speak-idx]');
        if (!btn) return;
        const m = messages[Number(btn.dataset.speakIdx)];
        if (m) speakText(m.text);
      });

      document.getElementById('assistant-voice-select')?.addEventListener('change', (e) => {
        selectedVoiceURI = e.target.value;
        try {
          localStorage.setItem('ironpulse_voice_uri', selectedVoiceURI);
        } catch {
          // ignore
        }
        speakText('Hi! I am Aria, your Iron Pulse Gym Workout coach. Ready when you are!');
      });

      if ('speechSynthesis' in window) {
        window.speechSynthesis.getVoices();
        populateVoiceSelect();
        window.speechSynthesis.onvoiceschanged = populateVoiceSelect;
      }
    }

    return { bind, toggleDrawer, sendUserMessage, computePlateLoad, calculate1RM, speakText };
  }

  global.GymAssistant = {
    createAssistantController,
    computePlateLoad,
    calculate1RM,
  };
})(window);
