(function (global) {
  'use strict';

  function stripForSpeech(text) {
    return String(text || '')
      .replace(/[*_`#]/g, '')
      .replace(/[•·]/g, ', ')
      .replace(/\n+/g, '. ')
      .replace(/\s{2,}/g, ' ')
      .trim();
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
    return (
      `👋 **Hi! I’m Dr. Pulse — your AI Fitness, Calorie & Health Coach.**\n` +
      `You can type or tap **🎙️ Speak** to ask me anything, such as:\n` +
      `• *"How do I perform Barbell Bench Press step by step?"*\n` +
      `• *"How many calories and protein should I eat to lose weight?"*\n` +
      `• *"My knees hurt during squats — what safer exercises can I do?"*\n` +
      `• *"What is my workout routine today?"*\n\n` +
      `*(Clinical note: General wellness & fitness guidance only — consult a physician for medical diagnosis or severe symptoms.)*`
    );
  }

  function createAssistantController(ctx) {
    let isOpen = false;
    let autoSpeak = true;
    let recognition = null;
    let isListening = false;
    const messages = [
      {
        role: 'assistant',
        text:
          `👋 **Welcome! I’m Dr. Pulse**, your AI Gym, Nutrition & Health Coach.\n` +
          `Ask me about **exercise steps**, **calorie & protein intake**, **weight loss**, or **joint & recovery advice**.\n` +
          `Tap **🎙️ Speak** to ask with your voice—I will listen and speak my answer back to you!`,
      },
    ];

    function stopSpeaking() {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      document.getElementById('btn-assistant-stop-voice')?.classList.add('hidden');
    }

    function speakText(text) {
      if (!('speechSynthesis' in window)) return;
      stopSpeaking();
      const clean = stripForSpeech(text);
      if (!clean) return;
      const utter = new SpeechSynthesisUtterance(clean);
      utter.rate = 1.02;
      utter.pitch = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find((v) => /en/i.test(v.lang) && /(natural|google|aria|samantha|daniel|zira)/i.test(v.name)) ||
        voices.find((v) => /en/i.test(v.lang));
      if (preferred) utter.voice = preferred;

      const stopBtn = document.getElementById('btn-assistant-stop-voice');
      utter.onstart = () => stopBtn?.classList.remove('hidden');
      utter.onend = () => stopBtn?.classList.add('hidden');
      utter.onerror = () => stopBtn?.classList.add('hidden');

      window.speechSynthesis.speak(utter);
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

      if ('speechSynthesis' in window) {
        window.speechSynthesis.getVoices();
      }
    }

    return { bind, toggleDrawer, sendUserMessage };
  }

  global.GymAssistant = {
    createAssistantController,
  };
})(window);
