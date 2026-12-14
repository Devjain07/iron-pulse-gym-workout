# Deploying Iron Pulse to Vercel (Mobile Phone Access Without a Laptop Terminal)

Your project is pre-configured for **Vercel** (`vercel.json`, `api/index.py`, `requirements.txt`, `storage_backend.py`) plus permanent **on-device IndexedDB mobile storage** (`mobile-db.js`).

---

## Option 1: 1-Click Deploy on Vercel (Zero Laptop Terminal Needed After Deploy)

1. Push this project folder (`iron-pulse-gym-workout`) to a GitHub repository.
2. Open [vercel.com/new](https://vercel.com/new), import your GitHub repository, and click **Deploy** (leave Root Directory as `./` — Vercel reads `vercel.json` and `api/index.py` automatically).
3. **Link a Free Cloud Database (Recommended for Syncing Across Phones & Laptops):**
   - In your Vercel Project Dashboard, open the **Storage** tab → click **Create Database**:
     - **Option A — Upstash Redis / Vercel KV (Zero Extra Python Deps):** Create an Upstash Redis database and connect it (`KV_REST_API_URL` + `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`).
     - **Option B — Neon Postgres / Vercel Postgres (`pg8000` included in `requirements.txt`):** Create a Postgres database and connect it (`POSTGRES_URL` or `DATABASE_URL`).
   - Trigger **Redeploy** once so the environment variables take effect.
4. **Open on Your Mobile Phone:**
   - Open your `https://<your-app>.vercel.app` URL in Chrome (Android) or Safari (iPhone).
   - Tap **📲 Install App** (or "Add to Home Screen") to run it as a full-screen mobile app.
   - Sign up or log in anytime, edit workouts/plans/meals/profiles from your phone — everything stores persistently in Vercel Cloud DB **and** mirrors locally in IndexedDB for offline gym sessions.

> **Using Before Linking a Cloud DB?**
> Even before attaching Upstash Redis or Neon Postgres, opening your Vercel URL on a mobile phone automatically activates **Permanent On-Device Mobile DB (`IndexedDB`)**, supporting multiple user accounts, workout editing, rolling snapshots, encrypted AES-256 export, and Excel/CSV export directly on your phone.

---

## Option 2: Self-Hosted Render / Docker HTTPS

- **Render:** Connect GitHub repo on [render.com](https://render.com) (auto-reads `render.yaml`).
- **Docker:**
  ```bash
  docker build -t ironpulse-fitness .
  docker run -d -p 8000:8000 -v ironpulse_data:/data --name ironpulse ironpulse-fitness
  ```

---

## Optional: Publish on Google Play Store (Signed `.aab`)

Once your live HTTPS domain (e.g., `https://ironpulse.vercel.app`) is active:
1. Run Bubblewrap against your live manifest:
   ```bash
   npm install -g @bubblewrap/cli
   mkdir ironpulse-android && cd ironpulse-android
   bubblewrap init --manifest https://<your-domain>/manifest.webmanifest
   bubblewrap build
   ```
2. Update `.well-known/assetlinks.json` with your Play App Signing SHA-256 fingerprint, redeploy, and link `https://<your-domain>/privacy.html` in Google Play Console.
