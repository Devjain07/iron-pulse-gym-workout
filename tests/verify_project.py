import base64
import hashlib
import hmac
import http.cookiejar
import json
import re
import struct
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

GYM_DIR = Path(__file__).resolve().parent.parent
BASE_URL = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000").rstrip("/")


def http_req(url: str, method: str = "GET", body: bytes | None = None, headers: dict | None = None):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception as exc:
        return 0, str(exc).encode("utf-8")


# 1. DOM ID integrity check
html = (GYM_DIR / "index.html").read_text(encoding="utf-8")
html_ids = set(re.findall(r'id="([^"]+)"', html))
missing_ids = []
for js_name in ("app.js", "assistant.js", "pictorials.js", "crypto-vault.js"):
    js = (GYM_DIR / js_name).read_text(encoding="utf-8")
    for ref_id in set(re.findall(r"document\.getElementById\(\s*'([^']+)'\s*\)", js)):
        if ref_id not in html_ids:
            missing_ids.append(f"{js_name}: #{ref_id}")
print("DOM_ID_CHECK:", "PASS" if not missing_ids else f"MISSING {missing_ids}")

# 2. Local /api/ping
st, raw = http_req(f"{BASE_URL}/api/ping")
ping_json = json.loads(raw.decode("utf-8")) if st == 200 else {}
print("PING_CHECK:", st, ping_json.get("appName"), ping_json.get("serverEngine"))

# 3. Every sw.js APP_SHELL asset returns 200
sw_text = (GYM_DIR / "sw.js").read_text(encoding="utf-8")
shell_block = re.search(r"const APP_SHELL\s*=\s*\[(.*?)\];", sw_text, re.DOTALL)
shell_paths = re.findall(r"'(/[^']*)'", shell_block.group(1) if shell_block else "")
bad_shell = []
for path in shell_paths:
    s, _ = http_req(f"{BASE_URL}{path}")
    if s != 200:
        bad_shell.append((path, s))
print(f"APP_SHELL_CHECK ({len(shell_paths)} files):", "PASS" if not bad_shell else f"FAIL {bad_shell}")

# 4. WAF: proto-pollution POST -> 400
bad_payload = json.dumps({"state": {"logs": {}, "__proto__": {"admin": True}}}).encode("utf-8")
st_proto, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=bad_payload,
    headers={"Content-Type": "application/json"},
)
print("WAF_PROTO_CHECK:", st_proto)

# 5. WAF: External attacker 5 strikes -> auto-ban while localhost stays 200
attacker_hdr = {"X-Forwarded-For": "203.0.113.55"}
strike_statuses = []
for _ in range(5):
    s, _ = http_req(f"{BASE_URL}/.env", headers=attacker_hdr)
    strike_statuses.append(s)
s_banned, raw_ban = http_req(f"{BASE_URL}/api/ping", headers=attacker_hdr)
print("WAF_ATTACKER_STRIKES:", strike_statuses, "AFTER_BAN_PING:", s_banned, raw_ban.decode("utf-8"))

# 6. Local /api/monitor reflects blocked events & localhost is still 200
st_mon, raw_mon = http_req(f"{BASE_URL}/api/monitor")
mon_json = json.loads(raw_mon.decode("utf-8")) if st_mon == 200 else {}
print(
    "MONITOR_LOCAL_CHECK:",
    st_mon,
    f"totalRequests={mon_json.get('totalRequests')}",
    f"wafBlockedCount={mon_json.get('wafBlockedCount')}",
    f"activeBannedIps={mon_json.get('activeBannedIps')}",
    f"recentEvents={len(mon_json.get('recentEvents', []))}",
)

# 7. Check endpoints & WAF vectors
st_ana, _ = http_req(f"{BASE_URL}/api/analytics")
st_arch, _ = http_req(f"{BASE_URL}/api/architecture")
st_audit, _ = http_req(f"{BASE_URL}/api/security/audit")
st_doc, _ = http_req(f"{BASE_URL}/BUILD-FROM-SCRATCH.md")
st_py, _ = http_req(f"{BASE_URL}/server.py")
st_exe, _ = http_req(f"{BASE_URL}/payload.exe")
st_ua, _ = http_req(f"{BASE_URL}/", headers={"User-Agent": "sqlmap/1.7"})
st_csrf, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps({"state": {"logs": {}}}).encode("utf-8"),
    headers={"Content-Type": "application/json", "Origin": "https://evil-attacker.example"},
)
st_xss, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps({"state": {"logs": {"2026-11-30": {"notes": "<script>alert(1)</script>"}}}}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
print(
    "EXTRA_ENDPOINTS:",
    f"analytics={st_ana}",
    f"architecture={st_arch}",
    f"securityAudit={st_audit}",
    f"buildDoc={st_doc}",
    f"directServerPy={st_py}",
    f"exeBlocked={st_exe}",
    f"scannerUa={st_ua}",
    f"csrfPost={st_csrf}",
    f"xssJson={st_xss}",
)

# 8. Test encrypted vault envelope validation
valid_vault = {
    "state": {
        "encryptedVault": True,
        "cipher": "AES-256-GCM",
        "kdf": "PBKDF2-SHA256",
        "iterations": 600000,
        "saltB64": "AQIDBAUGBwgJCgsMDQ4PEA==",
        "ivB64": "AQIDBAUGBwgJCgsM",
        "dataB64": "dGVzdGNpcGhlcmJ5dGVzMTIzNA==",
    }
}
bad_vault = {"state": {"encryptedVault": True, "cipher": "AES-256-GCM", "iterations": 10}}
st_v_ok, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps(valid_vault).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
st_v_bad, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps(bad_vault).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
st_ana_enc, raw_ana_enc = http_req(f"{BASE_URL}/api/analytics")
print("VAULT_CHECK:", f"validSave={st_v_ok}", f"badRejected={st_v_bad}", f"analyticsEnc={st_ana_enc}", json.loads(raw_ana_enc).get("analytics", {}).get("encryptedVault"))

# 9. Verify zero external URLs & CSP
ext_urls = re.findall(r'(?:src|href)=["\'](https?://[^"\']+)["\']', html)
st_sectxt, _ = http_req(f"{BASE_URL}/.well-known/security.txt")
with urllib.request.urlopen(f"{BASE_URL}/", timeout=10) as r_home:
    csp_hdr = r_home.headers.get("Content-Security-Policy", "")
print("SELF_CONTAINED_CHECK:", f"extUrls={len(ext_urls)}", f"securityTxt={st_sectxt}", f"pureSelfCsp={'googleapis' not in csp_hdr and 'gstatic' not in csp_hdr}")

# 10. Multi-user SQLite Auth + Isolation Check
def make_cookie_opener():
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar)), jar


def opener_req(opener, url, method="GET", payload=None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    hdrs = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with opener.open(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


op_a, jar_a = make_cookie_opener()
op_b, _ = make_cookie_opener()
op_anon, _ = make_cookie_opener()

st_alpha_char, _ = opener_req(op_a, f"{BASE_URL}/api/auth/register", "POST", {"username": "alpha_user", "displayName": "Alpha", "password": "Abc123!"})
st_reg_a, _ = opener_req(op_a, f"{BASE_URL}/api/auth/register", "POST", {"username": "alpha_user", "displayName": "Alpha", "password": "123456"})
st_post_a, _ = opener_req(op_a, f"{BASE_URL}/api/state", "POST", {"state": {"logs": {"2026-11-30": {"date": "2026-11-30", "completed": True, "notes": "Alpha Bench PR"}}}})

st_reg_b, _ = opener_req(op_b, f"{BASE_URL}/api/auth/register", "POST", {"username": "beta_user", "displayName": "Beta", "password": "987654"})
st_get_b, res_get_b = opener_req(op_b, f"{BASE_URL}/api/state", "GET")
b_isolated = (st_get_b == 200 and res_get_b.get("exists") is False)

st_bad_pw, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/login", "POST", {"username": "alpha_user", "password": "0000"})
st_login_a, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/login", "POST", {"username": "alpha_user", "password": "123456"})
st_get_a2, res_get_a2 = opener_req(op_anon, f"{BASE_URL}/api/state", "GET")
a_recovered = (st_get_a2 == 200 and res_get_a2.get("exists") is True and res_get_a2.get("state", {}).get("logs", {}).get("2026-11-30", {}).get("notes") == "Alpha Bench PR")

st_sw_b, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/switch", "POST", {"username": "beta_user", "password": "987654"})
st_chpin, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/change-pin", "POST", {"currentPassword": "987654", "newPassword": "112233"})
st_login_b_new, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/switch", "POST", {"username": "beta_user", "password": "112233"})
_, res_me_sw = opener_req(op_anon, f"{BASE_URL}/api/auth/me", "GET")
_, res_accs = opener_req(op_anon, f"{BASE_URL}/api/auth/accounts", "GET")

st_logout_a, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/logout", "POST")
_, res_me_after = opener_req(op_anon, f"{BASE_URL}/api/auth/me", "GET")

print(
    "MULTI_USER_AUTH_CHECK:",
    f"nonDigitBlocked={st_alpha_char}",
    f"regA={st_reg_a}",
    f"saveA={st_post_a}",
    f"regB={st_reg_b}",
    f"bIsolated={b_isolated}",
    f"badPw={st_bad_pw}",
    f"loginA={st_login_a}",
    f"aRecovered={a_recovered}",
    f"switchToB={st_sw_b}",
    f"changePin={st_chpin}",
    f"reAuthNewPin={st_login_b_new}({res_me_sw.get('user', {}).get('username')})",
    f"accountsCount={len(res_accs.get('accounts', []))}",
    f"logout={st_logout_a}",
    f"afterAuth={res_me_after.get('authenticated')}",
)

# 11. Feature presence checks
data_js = (GYM_DIR / "data.js").read_text(encoding="utf-8")
charts_js = (GYM_DIR / "charts.js").read_text(encoding="utf-8")
app_js = (GYM_DIR / "app.js").read_text(encoding="utf-8")
print(
    "UPGRADE_BK_CHECK:",
    f"hasFoodDb={'FOOD_DATABASE' in data_js}",
    f"hasStandards={'STRENGTH_STANDARDS' in data_js}",
    f"hasRadar={'renderMuscleRadarChart' in charts_js}",
    f"hasOrmChart={'renderOrmLineChart' in charts_js}",
    f"hasNavyBf={'computeNavyBodyFatPct' in app_js}",
    f"hasLivePlayer={'renderLivePlayerBar' in app_js}",
    f"hasDeload={'renderStrengthStandardsAndDeload' in app_js}",
    f"hasCsvImport={'parseCsvLines' in app_js and 'renderSavedRoutines' in app_js}",
    f"hasPlateBar={'plate-load-inline' in app_js and 'checkAndCelebrateSetPR' in app_js}",
    f"hasBriefing={'renderWeeklyCoachBriefing' in app_js}",
    f"hasMobileDock={'mobile-bottom-dock' in html and 'data-dock-view' in app_js}",
)

# 12. Regression & Hardening Checks (WAF HEAD/Origin:null, Malformed Numeric + CSV Injection, JS/UI Integrity)
st_head_health, _ = http_req(f"{BASE_URL}/health", method="HEAD")
st_null_origin, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps({"state": {"logs": {}}}).encode("utf-8"),
    headers={"Content-Type": "application/json", "Origin": "null"},
)

# Malformed numeric strings + CSV formula injection test in an isolated user account
op_sec, _ = make_cookie_opener()
st_sec_reg, _ = opener_req(op_sec, f"{BASE_URL}/api/auth/register", "POST", {"username": "sec_probe", "displayName": "Sec", "password": "2468"})
st_sec_save, _ = opener_req(
    op_sec,
    f"{BASE_URL}/api/state",
    "POST",
    {
        "state": {
            "logs": {
                "2026-12-01": {
                    "date": "2026-12-01",
                    "dayNumber": 1,
                    "dayTitle": "+FORMULA_TITLE",
                    "completed": True,
                    "bodyWeight": "not_a_number",
                    "notes": "=HYPERLINK(\"http://evil\")",
                    "exercises": [
                        {
                            "exerciseId": "bench-press",
                            "name": "Barbell Bench Press",
                            "type": "strength",
                            "sets": [{"weight": "bad", "reps": "abc", "done": True}],
                        }
                    ],
                }
            }
        }
    },
)
st_sec_ana, res_sec_ana = opener_req(op_sec, f"{BASE_URL}/api/analytics", "GET")
csv_req = urllib.request.Request(f"{BASE_URL}/api/export/csv", method="GET")
with op_sec.open(csv_req, timeout=10) as csv_resp:
    csv_status = csv_resp.status
    csv_text = csv_resp.read().decode("utf-8")
csv_formula_safe = ("'+FORMULA_TITLE" in csv_text) and ("'=HYPERLINK" in csv_text)

js_integrity_ok = (
    "function getExerciseById(" in app_js
    and "let assistant = null;" in app_js
    and "mobile-bottom-nav" not in html
    and 'preload="none"' in html
)
print(
    "HARDENING_REGRESSION_CHECK:",
    f"headHealth={st_head_health}",
    f"nullOriginBlocked={st_null_origin}",
    f"secReg={st_sec_reg}",
    f"secSave={st_sec_save}",
    f"malformedAnalytics={st_sec_ana}({res_sec_ana.get('ok')})",
    f"csvExport={csv_status}",
    f"csvFormulaSafe={csv_formula_safe}",
    f"jsUiIntegrity={js_integrity_ok}",
)

# 13. IronPulseWAF/7.0 Anti-Virus, Double-Decode, Smuggling, Content-Type & Auth Lockout Checks
st_dbl_trav, _ = http_req(f"{BASE_URL}/%252e%252e/server.py")
st_smuggle, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=b'{"state":{"logs":{}}}',
    headers={"Content-Type": "application/json", "Transfer-Encoding": "chunked"},
)
st_bad_ct, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=b"plain=payload",
    headers={"Content-Type": "text/plain"},
)
st_malware_pe, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps({"state": {"logs": {"2026-12-01": {"notes": "TVqQAAMAAAAEAAAA"}}}}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)
st_malware_ps, _ = http_req(
    f"{BASE_URL}/api/state",
    method="POST",
    body=json.dumps({"state": {"logs": {"2026-12-01": {"notes": "powershell -enc SQBFAFgA"}}}}).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)

# Auth per-username brute-force lockout (5 bad attempts -> 6th returns 429)
lockout_statuses = []
for _ in range(6):
    st_lk, _ = opener_req(op_anon, f"{BASE_URL}/api/auth/login", "POST", {"username": "alpha_user", "password": "0000"})
    lockout_statuses.append(st_lk)

_, audit_json = opener_req(op_anon, f"{BASE_URL}/api/security/audit", "GET")
fi_audit = audit_json.get("fileIntegrity", {})
print(
    "WAF_V7_CHECK:",
    f"engine={audit_json.get('serverEngine')}",
    f"doubleDecode={st_dbl_trav}",
    f"smuggle={st_smuggle}",
    f"badContentType={st_bad_ct}",
    f"malwarePe={st_malware_pe}",
    f"malwarePs={st_malware_ps}",
    f"authLockout={lockout_statuses}",
    f"malwareScanClean={fi_audit.get('malwareScanClean')}",
    f"integrityFiles={fi_audit.get('totalChecked')}",
)

# 14. Pro Multi-User Security Login (2FA TOTP, Recovery Key, Active Sessions, Quick Lock & Data Preservation)
def _totp_now(secret_b32: str) -> str:
    padded = secret_b32.strip().upper() + "=" * ((8 - len(secret_b32.strip()) % 8) % 8)
    key = base64.b32decode(padded, casefold=True)
    msg = struct.pack(">Q", int(time.time() // 30))
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    pos = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[pos : pos + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code_int:06d}"

op_pro, _ = make_cookie_opener()
op_pro2, _ = make_cookie_opener()
st_pro_reg, res_pro_reg = opener_req(
    op_pro,
    f"{BASE_URL}/api/auth/register",
    "POST",
    {"username": "pro_athlete", "displayName": "Pro Athlete", "password": "246810"},
)
pro_rec_key = res_pro_reg.get("recoveryKey", "")
st_pro_save, _ = opener_req(
    op_pro,
    f"{BASE_URL}/api/state",
    "POST",
    {"state": {"logs": {"2026-12-04": {"date": "2026-12-04", "completed": True, "notes": "Deadlift 220kg Vault Safe"}}}},
)
st_2fa_setup, res_2fa_setup = opener_req(
    op_pro,
    f"{BASE_URL}/api/auth/2fa/setup",
    "POST",
    {"currentPassword": "246810"},
)
pro_secret = res_2fa_setup.get("secret", "")
pro_code = _totp_now(pro_secret) if pro_secret else "000000"
st_2fa_en, res_2fa_en = opener_req(
    op_pro,
    f"{BASE_URL}/api/auth/2fa/verify-enable",
    "POST",
    {"secret": pro_secret, "totpCode": pro_code},
)

# Second device logs in -> first hits requires2fa, then succeeds with TOTP
st_2fa_prompt, res_2fa_prompt = opener_req(
    op_pro2,
    f"{BASE_URL}/api/auth/login",
    "POST",
    {"username": "pro_athlete", "password": "246810"},
)
st_2fa_bad, _ = opener_req(
    op_pro2,
    f"{BASE_URL}/api/auth/login",
    "POST",
    {"username": "pro_athlete", "password": "246810", "totpCode": "000000"},
)
st_2fa_ok, res_2fa_ok = opener_req(
    op_pro2,
    f"{BASE_URL}/api/auth/login",
    "POST",
    {"username": "pro_athlete", "password": "246810", "totpCode": _totp_now(pro_secret)},
)

# Security overview + Quick Unlock + Session Revocation + Account Recovery
_, res_sec_ov = opener_req(op_pro2, f"{BASE_URL}/api/auth/security", "GET")
st_ul_bad, _ = opener_req(op_pro2, f"{BASE_URL}/api/auth/unlock-check", "POST", {"password": "999999"})
st_ul_ok, res_ul_ok = opener_req(
    op_pro2,
    f"{BASE_URL}/api/auth/unlock-check",
    "POST",
    {"password": "246810", "totpCode": _totp_now(pro_secret)},
)
st_rev_oth, res_rev_oth = opener_req(
    op_pro2,
    f"{BASE_URL}/api/auth/sessions/revoke",
    "POST",
    {"sessionId": "all_others"},
)
# Old op_pro session should now be invalidated
_, res_old_me = opener_req(op_pro, f"{BASE_URL}/api/auth/me", "GET")

# Recover account with single-use Recovery Key & confirm saved workout log survives
st_rec, res_rec = opener_req(
    op_pro,
    f"{BASE_URL}/api/auth/recover",
    "POST",
    {"username": "pro_athlete", "recoveryKey": pro_rec_key, "newPassword": "357911"},
)
st_rec_state, res_rec_state = opener_req(op_pro, f"{BASE_URL}/api/state", "GET")
pro_data_safe = (
    st_rec_state == 200
    and res_rec_state.get("state", {}).get("logs", {}).get("2026-12-04", {}).get("notes") == "Deadlift 220kg Vault Safe"
)
print(
    "PRO_SECURITY_LOGIN_CHECK:",
    f"regWithRecKey={st_pro_reg}({pro_rec_key.startswith('IPGW-')})",
    f"setup2fa={st_2fa_setup}/{st_2fa_en}({res_2fa_en.get('has2fa')})",
    f"challenge2fa={st_2fa_prompt}/{res_2fa_prompt.get('requires2fa')}",
    f"bad2fa={st_2fa_bad}",
    f"ok2fa={st_2fa_ok}({res_2fa_ok.get('ok')})",
    f"sessions={len(res_sec_ov.get('sessions', []))}",
    f"unlockCheck={st_ul_bad}/{st_ul_ok}({res_ul_ok.get('ok')})",
    f"revokeOthers={st_rev_oth}(revoked={res_rev_oth.get('revokedCount')},oldAuth={res_old_me.get('authenticated')})",
    f"recoverRotated={st_rec}(newKey={res_rec.get('recoveryKey', '').startswith('IPGW-')},dataSafe={pro_data_safe})",
)

assert st_pro_reg == 200 and pro_rec_key.startswith("IPGW-")
assert st_2fa_en == 200 and res_2fa_en.get("has2fa") is True
assert res_2fa_prompt.get("requires2fa") is True and st_2fa_bad == 401 and st_2fa_ok == 200 and res_2fa_ok.get("ok") is True
assert st_ul_bad == 401 and st_ul_ok == 200 and res_ul_ok.get("ok") is True
assert st_rev_oth == 200 and res_rev_oth.get("revokedCount", 0) >= 1 and res_old_me.get("authenticated") is False
assert st_rec == 200 and res_rec.get("recoveryKey", "").startswith("IPGW-") and res_rec.get("recoveryKey") != pro_rec_key
assert pro_data_safe is True

# 15. Pro Passphrase Mode & Admin Security Desk Check
op_phrase, _ = make_cookie_opener()
st_weak_pp, _ = opener_req(
    op_phrase,
    f"{BASE_URL}/api/auth/register",
    "POST",
    {"username": "phrase_user", "displayName": "Phrase", "password": "onlyletters", "passwordMode": "passphrase"},
)
st_reg_pp, res_reg_pp = opener_req(
    op_phrase,
    f"{BASE_URL}/api/auth/register",
    "POST",
    {"username": "phrase_user", "displayName": "Phrase", "password": "IronPulse!2026", "passwordMode": "passphrase"},
)
st_nonadmin_unlock, _ = opener_req(
    op_phrase,
    f"{BASE_URL}/api/auth/admin/unlock-user",
    "POST",
    {"username": "alpha_user"},
)
# Clear alpha_user's lockout first using op_a? Remember alpha_user is id=1 ('admin'), currently locked from Step 13.
# Instead test op_a's cookie directly (already admin!) clearing an artificially locked test user, then verify admin unlock works:
_, res_pp_sec = opener_req(op_phrase, f"{BASE_URL}/api/auth/security", "GET")
st_admin_unlock, res_admin_unlock = opener_req(
    op_a,
    f"{BASE_URL}/api/auth/admin/unlock-user",
    "POST",
    {"username": "alpha_user"},
)
st_alpha_after_unlock, _ = opener_req(
    op_anon,
    f"{BASE_URL}/api/auth/login",
    "POST",
    {"username": "alpha_user", "password": "123456"},
)
print(
    "PRO_PASSPHRASE_ADMIN_CHECK:",
    f"weakBlocked={st_weak_pp}",
    f"regPassphrase={st_reg_pp}({res_reg_pp.get('user', {}).get('pwMode')})",
    f"secScore={res_pp_sec.get('securityScore')}",
    f"nonAdminBlocked={st_nonadmin_unlock}",
    f"adminUnlock={st_admin_unlock}",
    f"loginAfterAdminUnlock={st_alpha_after_unlock}",
)
assert st_weak_pp == 400 and st_reg_pp == 200 and res_reg_pp.get("user", {}).get("pwMode") == "passphrase"
assert st_nonadmin_unlock == 403 and st_admin_unlock == 200 and st_alpha_after_unlock == 200

# 16. Vercel Serverless Entrypoint, Protected Configs & Mobile IndexedDB Layer Check
st_vj_blk, _ = http_req(f"{BASE_URL}/vercel.json")
st_sb_blk, _ = http_req(f"{BASE_URL}/storage_backend.py")
st_req_blk, _ = http_req(f"{BASE_URL}/requirements.txt")
st_api_blk, _ = http_req(f"{BASE_URL}/api/index.py")
st_mdb, _ = http_req(f"{BASE_URL}/mobile-db.js")
v_cfg = json.loads((GYM_DIR / "vercel.json").read_text(encoding="utf-8"))
has_api_entry = (GYM_DIR / "api" / "index.py").is_file()
has_ping_cloud = ("cloudDbConnected" in ping_json) and ("storageMode" in ping_json)
print(
    "VERCEL_READY_CHECK:",
    f"vercelJsonBlocked={st_vj_blk}",
    f"storageBackendBlocked={st_sb_blk}",
    f"requirementsBlocked={st_req_blk}",
    f"apiEntryBlocked={st_api_blk}",
    f"mobileDbServed={st_mdb}",
    f"hasApiEntry={has_api_entry}",
    f"hasPingCloud={has_ping_cloud}",
    f"rewrites={len(v_cfg.get('rewrites', []))}",
)
assert st_vj_blk == 403 and st_sb_blk == 403 and st_req_blk == 403 and st_api_blk == 403
assert st_mdb == 200 and has_api_entry and has_ping_cloud and len(v_cfg.get("rewrites", [])) >= 3
