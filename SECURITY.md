# Iron Pulse Gym Workout — Security Architecture & Global Trust Verification Guide

## 1. Zero Third-Party Tracking & Pure Self-Contained Security
- **100% Zero External Scripts/Fonts:** All HTML, CSS, SVG, JavaScript, and assets load strictly from `'self'` (`default-src 'self'; script-src 'self'; connect-src 'self'`). Zero external ad trackers or unknown third-party CDNs are contacted.
- **Zero-Knowledge Client Encryption (`crypto-vault.js`):** Optional **AES-256-GCM** encryption derived via **PBKDF2-HMAC-SHA-256 (600,000 iterations)** encrypts workout records locally inside your browser before saving to `localStorage` or syncing to `server.py`.

## 2. Built-In Server & Firewall Protections (`server.py` / `IronPulseWAF/5.1`)
- **Application Firewall (WAF):** Blocks path traversal (`..`, `%2e%2e`), SQLi/XSS payloads, exploit scanners (`sqlmap`, `nikto`, `nmap`, etc.), dangerous extensions (`.exe`, `.ps1`, `.bat`, `.sh`), hidden files (except `/.well-known/`), and backend files (`server.py`, `gym-records.json`, `backups/`).
- **Auto-Ban Penalty Box:** Repeated malicious probes (`5` strikes within `5 minutes`) automatically ban offending external IPs for `10 minutes`.
- **CSRF, Anti-Slowloris & SHA-256 Audit:** Verifies same-origin `Origin` headers on `POST`, enforces `15s` socket timeouts, validates `POST /api/state` against XSS & prototype-pollution keys (`__proto__`, `constructor`, `prototype`), and verifies SHA-256 file hashes via `GET /api/security/audit`.
- **No-Firewall-Prompt PC Mode:** Run `python server.py 8000 --local` to bind strictly to `127.0.0.1` when using only on your PC (avoids Windows Private/Public network firewall prompts).

## 3. Opening Directly Without Network Permission Popups
Browsers prompt for "Local Network Access" or Windows Defender Firewall permissions when connecting to raw private IP addresses (`http://192.168.x.x:8000`) over unencrypted HTTP.
To let anyone open your website directly on standard `443` HTTPS with a valid green padlock and zero firewall tweaks:
1. Push your repo to GitHub and deploy to **Render** (`render.yaml` / `Dockerfile`), **GitHub Pages**, or a cloud VPS behind **[Caddyfile](Caddyfile)** + **Cloudflare** (`TLS 1.3`).
2. Once hosted on a public HTTPS URL (or your own custom domain), every phone and browser trusts the SSL certificate automatically with no LAN network permission prompts.

## 4. Official Global Antivirus & Domain Reputation Portals
No local website can be certified globally without first having a **live public domain/URL**. Never place fake antivirus badges on a site. Once your public HTTPS domain is live, submit it to these official portals so security vendors verify and index your site:
- **Google Search Console / Safe Browsing:** https://search.google.com/search-console
- **Bing Webmaster / Microsoft Defender SmartScreen:** https://www.bing.com/webmasters
- **VirusTotal URL Scanner (Multi-Engine Check):** https://www.virustotal.com/
- **Norton Safe Web:** https://safeweb.norton.com/
- **TrustedSite / McAfee WebAdvisor:** https://www.trustedsite.com/
