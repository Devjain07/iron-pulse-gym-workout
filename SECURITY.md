# IronPulse Security Architecture & Third-Party Verification Guide

## 1. Built-In Server & Application Protections (`server.py` / `IronPulseWAF/3.0`)
- **Application Firewall (WAF):** Blocks path traversal (`..`, `%2e%2e`), XSS/SQLi probe strings, hidden dotfiles (except `/.well-known/assetlinks.json`), and direct HTTP access to backend files (`server.py`, `gym-records.json`, `backups/`, configs).
- **Auto-Ban Penalty Box:** Repeated malicious/scanner probes (`5` WAF blocks within `5 minutes`) automatically ban the offending IP for `10 minutes`.
- **Rate Limiting:** Per-IP sliding-window limits (`240 GET/min`, `45 POST/min`) returning `429 Too Many Requests`.
- **Prototype-Pollution & Payload Guard:** Rejects oversized payloads, deep nesting (`>12`), and dangerous keys (`__proto__`, `constructor`, `prototype`).
- **Browser Hardening Headers:** `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy`, and `Strict-Transport-Security` (when served over HTTPS).
- **Optional PIN Lock:** Set `IRONPULSE_PIN` in your server environment to require `X-IronPulse-Pin` on all data/backup/export endpoints.

## 2. Adding Edge Firewall & SSL/TLS Padlock (Public Deployment)
1. Host IronPulse on a named HTTPS domain (e.g., Render, Railway, or VPS with `Caddyfile`).
2. Put your domain DNS behind **Cloudflare** (Proxied / Orange Cloud) for:
   - Free Universal SSL/TLS (`TLS 1.3` green padlock)
   - DDoS mitigation & Bot Fight Mode
   - Cloud Edge WAF rules before traffic ever reaches your server

## 3. Obtaining Official McAfee / TrustedSite Verification
McAfee SECURE (now **TrustedSite**) and **McAfee WebAdvisor** only verify **live public domains** owned by you—never place an unverified seal on a local site:
1. Deploy your site to your public HTTPS domain (e.g., `https://ironpulse.yourdomain.com`).
2. Register your domain at [trustedsite.com](https://www.trustedsite.com/) (and check domain reputation via McAfee SiteAdvisor / WebAdvisor).
3. Pass their automated vulnerability scan and install the domain-verified trustmark script they issue for your account.
