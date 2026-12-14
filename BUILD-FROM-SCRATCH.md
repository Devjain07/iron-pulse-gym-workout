# Build Iron Pulse Gym Workout From Scratch (Complete Step-by-Step Developer Blueprint)

Welcome! This guide explains how **Iron Pulse Gym Workout** was built from zero using **zero third-party JavaScript frameworks or `pip` packages** — just clean, modular HTML5, CSS3, ES6 JavaScript, and Python Standard Library.

Use this blueprint to **teach others**, present a **college/portfolio walkthrough**, or rebuild the entire app step by step.

---

## Architecture at a Glance

```text
Browser / Mobile PWA
  ├── index.html          -> Layout, 6 Views (Log, Plan, Exercises, Progress, Profile, Guide & Build), Modals
  ├── styles.css          -> Cyber-HUD theme variables (Dark / Light), responsive grids, mobile bottom nav
  ├── data.js             -> 6-Day workout split, exercise library, 14-day sample generator
  ├── pictorials.js       -> Anatomical muscle SVG maps & step-by-step form guides
  ├── charts.js           -> Pure-SVG weight trend chart, volume/strength bars, 28-day heatmap
  ├── assistant.js        -> Aria AI coach (female neural TTS scoring, Epley 1RM, plate math, safety rules)
  ├── app.js              -> Client state controller (localStorage + optimistic API sync + live calculators)
  ├── manifest.webmanifest-> App name, Home-Screen icons (192/512/180px), standalone launch mode
  └── sw.js               -> Offline Service Worker (network-first shell cache)
         │
         ▼  HTTP / JSON + Range Video Streaming
Python Backend (`server.py` — IronPulseWAF/4.0)
  ├── ThreadingHTTPServer -> Multi-client LAN/Cloud hosting + HTTP 206 video scrubbing
  ├── IronPulseWAF/4.0    -> Rate limits, auto-ban strikes, prototype-pollution & XSS/SQLi guards, CSP headers
  ├── Atomic Persistence  -> Writes gym-records.json.tmp -> replaces gym-records.json + 10 rolling backups/
  └── Live REST APIs      -> /health, /api/ping, /api/state, /api/analytics, /api/monitor, /api/export/csv
```

---

## Step-by-Step Build Order (From Empty Folder to Production)

### Step 1 — Create the Project Structure
Create a folder named `gym-tracker/` with subfolders `assets/icons/` and `assets/machines/`.
Keeping each responsibility in its own file (`data.js`, `charts.js`, `pictorials.js`, `assistant.js`, `app.js`, `server.py`) lets you demonstrate clean separation of concerns without needing Webpack or Vite.

### Step 2 — Design the UI & Theme System (`index.html` + `styles.css`)
1. Define CSS custom properties (`--bg`, `--bg-card`, `--accent`, `--border`, `--text`) under `:root` and `[data-theme="light"]`.
2. Build a single `.app-shell` containing 6 `.view-panel` sections controlled by `data-view` tabs so switching tabs is instant (zero page reloads).
3. Add a `.mobile-bottom-nav` bar shown below `768px` so phones feel like a native app.

### Step 3 — Model Workout State & 6-Day Progression (`data.js` + `app.js`)
1. Store user state cleanly under one JSON structure: `settings`, `profile`, `plan` (7 days: 6 training + 1 recovery), `customExercises`, and `logs` keyed by `YYYY-MM-DD`.
2. Every change saves immediately to `localStorage` (`ironpulse_gym_tracker_v1`) and schedules a debounced `POST /api/state` sync when running on `server.py`.
3. Power **Progressive Overload** with:
   * `Copy Last Session` — looks up the latest previous completed session for the same split day.
   * **Epley 1-Rep Max PR detection** — computes `weight * (1 + reps / 30)` across completed sets.

### Step 4 — Build Zero-Dependency Charts & Exercise Guides (`charts.js` + `pictorials.js`)
1. Map chronological logs onto SVG viewBox coordinates (`x`, `y`) to draw smooth weight-loss polylines and bar graphs without importing heavy external libraries.
2. Pair each exercise category (`chest`, `legs`, `upper`, `lower`, `abs`, `cardio`) with custom SVG body highlights and equipment photos (`assets/machines/`).

### Step 5 — Add Calculators & Realistic Female Voice AI (`assistant.js`)
1. Implement greedy barbell loading (`computePlateLoad`) matching standard `20 kg` / `15 kg` / `45 lbs` Olympic bars.
2. Use the browser’s `SpeechRecognition` and `SpeechSynthesis` APIs:
   * Rank installed English voices with `scoreFemaleVoice` so Aria picks natural/neural female voices first (`Aria`, `Jenny`, `Sonia`, `Google Female`, `Samantha`, `Zira`).
   * Clean units (`kg` -> `kilograms`, `1RM` -> `one rep max`) and queue replies sentence by sentence (`rate: 0.96`, `pitch: 1.07`) for human pacing.

### Step 6 — Write the Hardened Python Server (`server.py`)
1. Subclass `SimpleHTTPRequestHandler` inside `ThreadingHTTPServer`.
2. Protect every route with `_waf_allows()`:
   * Sliding-window rate limiting (`MAX_GET_PER_MIN = 240`, `MAX_POST_PER_MIN = 45`).
   * Pattern blocking (`..`, `.env`, `.git`, `<script`, SQLi probes) + auto-banning external abusive IPs after `5` strikes while keeping owner loopback exempt.
   * Recursive JSON check (`_has_unsafe_json`) rejecting prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
   * Strict `Content-Security-Policy` + `Cross-Origin-*` headers.
3. Save `gym-records.json` **atomically** (write temp file → replace target) while pruning up to `10` rolling snapshots in `backups/`.
4. Expose `/api/monitor` to power the in-app **🛡️ Monitor** dashboard in real time.

### Step 7 — Make It an Installable PWA & Deploy Online
1. Add `manifest.webmanifest` + custom `192x192` / `512x512` PNG icons + `sw.js` (`CACHE_NAME = 'ironpulse-pwa-v3'`).
2. Run locally anytime:
   ```powershell
   python server.py 8000
   ```
3. Push to GitHub and deploy to **Render** (`render.yaml` / `Dockerfile`), or expose temporarily with Cloudflare Tunnel (`cloudflared tunnel --protocol http2 --url http://127.0.0.1:8000`).

---

## Live Presentation Checklist (Showing Others)
When presenting **Iron Pulse Gym Workout**:
1. Open the **`Guide & Build`** tab and click **`⚡ Load Demo Showcase`** so charts, heatmaps, and PRs immediately display realistic data.
2. Click **`GET /api/monitor`** in the Live API Explorer right inside **`Guide & Build`** to prove live backend telemetry + latency.
3. Click **`🏋️ Tools`** in the top bar to demo the visual colored **Plate Loader** and **1RM & Training Zones**.
4. Tap **`Ask Aria AI`** and click a quick chip so everyone hears the female voice coach respond live.
5. Open **`🛡️ Monitor`** to demonstrate `IronPulseWAF/4.0` tracking live requests and blocked attacks.
