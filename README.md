# Iron Pulse Gym Workout (`IronPulseWAF/6.0`)

Standalone, zero-dependency, self-contained **Smart 6-Day Fitness Tracker & Analytics Web App** built with vanilla HTML/CSS/JS + Python Standard Library + SQLite WAL.

Open this folder (`iron-pulse-gym-workout`) directly in **Antigravity CLI** / **Antigravity IDE** to run, inspect, or extend every part of the application with full source code, database, backups, assets, and tests included.

---

## Quick Start

### 1. Run Locally (PC Only — No Windows Firewall Prompt)
```powershell
python server.py 8000 --local
```
Open: `http://localhost:8000`

### 2. Run on PC + Mobile Wi-Fi
```powershell
python server.py 8000
```
Open on your phone (same Wi-Fi): the `Mobile: http://<PC-IP>:8000` URL printed in the console.

### 3. Run Mobile HTTPS Anywhere (Cloudflare Tunnel)
While `python server.py 8000 --local` is running, open a second terminal:
```powershell
cloudflared tunnel --url http://127.0.0.1:8000
```

### 4. Run Standalone Verification Suite
Start an isolated test server on port `8005` (`DATA_DIR` pointing to temp) and run:
```powershell
python tests/verify_project.py http://127.0.0.1:8005
```

---

## Project Structure & Included Data

- `server.py` — Hardened Python HTTP server (`IronPulseWAF/6.0`) with WAF filtering, CSRF guard, sliding-window rate limits, SHA-256 startup integrity audit (`/api/security/audit`), SQLite WAL multi-user accounts & sessions, rolling snapshots, and CSV export.
- `index.html`, `styles.css`, `app.js` — Main SPA (`Daily Log`, `6-Day Plan` + custom routines, `Exercises` + anatomy filter, `Progress` + 6-Axis Radar / 1RM / Waist / Strength Standards / Weekly AI Briefing, `Profile` + Body Tape Measurements / US Navy BF%, `Guide & Build`, `Settings`, `2-Sec Meal Logger`, `Multi-User Account Switcher` with 4–12 digit numbers-only passcodes, and Mobile Bottom Thumb Dock).
- `data.js` — Exercise catalog (`EXERCISE_CATALOG`), step-by-step form guides (`EXERCISE_GUIDES`), `FOOD_DATABASE`, and `STRENGTH_STANDARDS`.
- `charts.js` — Zero-library SVG line charts, 6-axis muscle symmetry radar (`renderMuscleRadarChart`), 1RM curve (`renderOrmLineChart`), bar charts, and daily score ring/graph.
- `pictorials.js` — Custom interactive body muscle SVG map, category icons, progress rings, and celebration bursts.
- `assistant.js` — Offline Coach "Aria" (conversational queries, plate loader `computePlateLoad`, 1RM estimator, Web Speech API).
- `crypto-vault.js` — Zero-knowledge browser encryption (`PBKDF2-SHA256` 600,000 iterations + `AES-256-GCM`).
- `sw.js`, `manifest.webmanifest`, `assets/` — Offline PWA shell (`ironpulse-pwa-v14`), app icons, and gym machine artwork.
- `ironpulse.db` — SQLite WAL multi-user database (`users`, `sessions`, `user_states`, `user_backups`).
- `gym-records.json` & `backups/` — Local single-user workout store and rolling server snapshot backups.
- `.well-known/`, `SECURITY.md`, `privacy.html`, `BUILD-FROM-SCRATCH.md`, `DEPLOY-AND-PLAYSTORE.md`, `Dockerfile`, `render.yaml`, `Caddyfile` — Security policies, documentation, and deployment configs.
- `docs/chat-history-readable.md` — Full build & upgrade logbook for future reference.
- `.git/` — Preserved Git repository history.
