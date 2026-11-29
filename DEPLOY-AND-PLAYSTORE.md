# Deploying IronPulse to a Named HTTPS Server & Google Play Store

Because publishing an official app on **Google Play** requires a **public HTTPS domain**, a **signed Android App Bundle (`.aab`)**, and your **Google Play Console Developer Account** ($25 one-time fee + identity verification), follow these two phases:

---

## Phase 1: Put IronPulse on a Named Public HTTPS Server

`server.py`, `Dockerfile`, and `render.yaml` are already configured for cloud hosting (`PORT`, `DATA_DIR`, and `/health`).

### Option A: Render (Easiest Named HTTPS URL + Persistent Disk)
1. Push the `gym-tracker/` folder to a GitHub repository.
2. Sign in to [render.com](https://render.com) → **New → Blueprint** (or **Web Service**) and connect your GitHub repo.
3. Render automatically reads `render.yaml` and deploys your app to a named HTTPS domain like:
   `https://ironpulse-fitness.onrender.com`
   *(You can also attach your own custom domain like `https://ironpulse.yourdomain.com` in Render's Custom Domains tab.)*

### Option B: Railway / Fly.io / Any Cloud VPS (Docker)
Run using the included `Dockerfile`:
```bash
docker build -t ironpulse-fitness .
docker run -d -p 8000:8000 -v ironpulse_data:/data --name ironpulse ironpulse-fitness
```
Place Caddy or Nginx with HTTPS in front of port `8000` on your domain.

---

## Phase 2: Package Signed `.aab` & Publish on Google Play Store

Once your named HTTPS server is live (e.g., `https://ironpulse-fitness.onrender.com`):

### 1. Generate the Signed Android App Bundle (`.aab`) with Bubblewrap
Install **Node.js (LTS)** and **Java JDK 17** on your PC, then run:
```bash
npm install -g @bubblewrap/cli
mkdir ironpulse-android && cd ironpulse-android
bubblewrap init --manifest https://ironpulse-fitness.onrender.com/manifest.webmanifest
bubblewrap build
```
Bubblewrap will:
- Download the Android SDK / build tools automatically if needed.
- Ask for your package ID (use `com.ironpulse.fitness` to match `.well-known/assetlinks.json`).
- Generate a signing keystore (keep this `.keystore` file backed up safely!) and output `app-release-bundle.aab`.

### 2. Verify Domain Ownership (Remove Browser Bar in Android App)
1. Copy the SHA-256 fingerprint printed by `bubblewrap` (or from **Google Play Console → App Integrity → App Signing**).
2. Paste it into `.well-known/assetlinks.json` replacing `REPLACE_WITH_YOUR_PLAY_STORE_APP_SIGNING_SHA256_FINGERPRINT`.
3. Re-deploy so `https://<your-domain>/.well-known/assetlinks.json` serves your real SHA-256 fingerprint.

### 3. Submit to Google Play Console
1. Sign up / log in at [play.google.com/console](https://play.google.com/console) ($25 one-time developer fee + ID verification).
2. Click **Create app** → upload `app-release-bundle.aab`.
3. Under **App content → Privacy policy**, enter your live URL:
   `https://<your-domain>/privacy.html`
4. Upload store screenshots (you can use the `1920×1080` captures or `assets/icons/icon-512.png`), complete Google's Data Safety & Health App declaration, and submit for review.
