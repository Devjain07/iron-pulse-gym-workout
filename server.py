#!/usr/bin/env python3
"""
IronPulse OS — Full-Stack Fitness Backend & Sync Server
Features:
  - Static asset serving with HTTP 206 Byte-Range streaming for HD MP4 video scrubbing
  - Versioned atomic state persistence (gym-records.json) for live Mobile <-> PC sync
  - Rolling checkpoint backups (backups/) with list & restore APIs
  - Server-computed analytics (/api/analytics) and CSV spreadsheet export (/api/export/csv)
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import socket
import ssl
import sys
import threading
import time
import unicodedata
from collections import defaultdict, deque
from datetime import datetime, timezone
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

from storage_backend import (
    PBKDF2_ITERS,
    SESSION_TTL_SEC,
    create_storage_backend,
    generate_totp_secret,
)

BASE_DIR = Path(__file__).resolve().parent
IS_VERCEL = bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))
STORAGE = create_storage_backend(BASE_DIR)
MAX_BACKUPS = 10

# --- Application Firewall (WAF) & Rate-Limit Config ---
ACCESS_PIN = os.environ.get("IRONPULSE_PIN", "").strip()
ALLOWED_HOSTS = {
    h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()
}
RATE_LOCK = threading.Lock()
GET_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
POST_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
AUTH_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
STRIKE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
BANNED_IPS: dict[str, float] = {}
USER_FAIL_COUNTS: dict[str, deque[float]] = defaultdict(deque)
USER_LOCKED_UNTIL: dict[str, float] = {}
RATE_WINDOW_SEC = 60.0
STRIKE_WINDOW_SEC = 300.0
BAN_DURATION_SEC = 600.0
USER_LOCKOUT_SEC = 120.0
MAX_STRIKES = 5
MAX_USER_FAILS = 5
MAX_GET_PER_MIN = 240
MAX_POST_PER_MIN = 60
MAX_AUTH_PER_MIN = 35
MAX_URI_LENGTH = 2048

SERVER_START_MONOTONIC = time.monotonic()
SERVER_STARTED_AT = datetime.now(timezone.utc).isoformat()
TELEMETRY_LOCK = threading.Lock()
TOTAL_REQUESTS = 0
API_REQUESTS = 0
WAF_BLOCKED_COUNT = 0
RATE_LIMITED_COUNT = 0
RECENT_EVENTS: deque[dict] = deque(maxlen=30)


def _persist_waf_event(ts: str, kind: str, masked_ip: str, detail: str) -> None:
    STORAGE.persist_waf_event(ts, kind, masked_ip, detail)


def record_telemetry(kind: str, ip: str, detail: str, is_api: bool = False) -> None:
    global TOTAL_REQUESTS, API_REQUESTS, WAF_BLOCKED_COUNT, RATE_LIMITED_COUNT
    ts = datetime.now(timezone.utc).isoformat()
    masked_ip = ip if ip in {"127.0.0.1", "::1"} else f"{ip[:24]}"
    should_persist = False
    with TELEMETRY_LOCK:
        if kind == "request":
            TOTAL_REQUESTS += 1
            if is_api:
                API_REQUESTS += 1
            return
        if kind in {"waf_block", "auto_ban", "host_block", "malware_block", "auth_lockout"}:
            WAF_BLOCKED_COUNT += 1
        elif kind == "rate_limit":
            RATE_LIMITED_COUNT += 1
        RECENT_EVENTS.appendleft(
            {
                "time": ts,
                "kind": kind,
                "ip": masked_ip,
                "detail": detail[:120],
            }
        )
        should_persist = True
    if should_persist:
        _persist_waf_event(ts, kind, masked_ip, detail)

BLOCKED_FILES = {
    "server.py",
    "storage_backend.py",
    "requirements.txt",
    "vercel.json",
    "gym-records.json",
    "gym-records.json.tmp",
    "ironpulse.db",
    "ironpulse.db-wal",
    "ironpulse.db-shm",
    "dockerfile",
    "render.yaml",
    "caddyfile",
    "deploy-and-playstore.md",
    "security.md",
}

FORBIDDEN_KEYS = {"__proto__", "constructor", "prototype"}

SUSPICIOUS_PATTERNS = re.compile(
    r"(\.\.|%2e%2e|\\|\x00|%00|<script|<iframe|<object|<embed|<svg|javascript:|vbscript:|data:text/html|onerror=|onload=|onmouseover=|onfocus=|document\.cookie|union\s+(?:all\s+)?select|;\s*(?:drop|delete|alter|insert)\b|benchmark\s*\(|sleep\s*\(|waitfor\s+delay|/etc/passwd|/proc/self|169\.254\.169\.254|file://|php://|wp-login|wp-admin|phpmyadmin|\.env|\.git|\.php$|\.asp$|\.aspx$|\.jsp$|\.cgi$|\.tmp$|\{\{.*\}\}|;\s*(?:cat|ls|whoami|curl|wget|bash|sh|powershell|cmd\.exe)\b)",
    re.IGNORECASE,
)

BAD_SCANNER_UAS = re.compile(
    r"\b(sqlmap|nikto|nmap|masscan|zgrab|gobuster|dirbuster|wpscan|acunetix|nuclei|hydra|havij|nessus|burpsuite|metasploit|ffuf|feroxbuster)\b",
    re.IGNORECASE,
)

XSS_VALUE_PATTERN = re.compile(
    r"(<script|<iframe|<object|<embed|javascript:|vbscript:|data:text/html|srcdoc\s*=|formaction\s*=|\bon(?:error|load|click|focus|mouseover|submit|toggle)\s*=|<svg\s+on)",
    re.IGNORECASE,
)

MALWARE_PAYLOAD_PATTERN = re.compile(
    r"(TVqQAAMAAAA|UEsDBBQ|\x7fELF|powershell(?:\.exe)?\s+-(?:e|enc|encodedcommand|w|windowstyle|nop)\b|cmd(?:\.exe)?\s+/c\b|wscript\.shell|activexobject|invoke-expression|\biex\s*\(|mshta(?:\.exe)?\b|certutil\s+-decode|bitsadmin|eval\s*\(\s*atob\s*\(|=cmd\||=hyperlink\s*\(.*cmd)",
    re.IGNORECASE,
)

DANGEROUS_WEBROOT_EXTENSIONS = {
    ".exe", ".dll", ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".hta", ".scr",
    ".pif", ".msi", ".jar", ".php", ".phtml", ".asp", ".aspx", ".jsp", ".cgi", ".sh",
}

ALLOWED_STATIC_EXTENSIONS = {
    ".html", ".css", ".js", ".json", ".webmanifest", ".svg", ".png", ".jpg",
    ".jpeg", ".webp", ".ico", ".mp4", ".webm", ".md", ".woff2", ".txt", ".xml",
}

CORE_INTEGRITY_FILES = [
    "index.html",
    "app.js",
    "assistant.js",
    "charts.js",
    "crypto-vault.js",
    "data.js",
    "mobile-db.js",
    "pictorials.js",
    "styles.css",
    "sw.js",
    "server.py",
    "storage_backend.py",
    "api/index.py",
    "manifest.webmanifest",
    "favicon.ico",
    "assets/icons/logo.svg",
    "privacy.html",
    ".well-known/security.txt",
    ".well-known/assetlinks.json",
]


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


BASELINE_HASHES: dict[str, str] = {
    fname: compute_file_sha256(BASE_DIR / fname)
    for fname in CORE_INTEGRITY_FILES
    if (BASE_DIR / fname).is_file()
}


def scan_webroot_malware() -> list[str]:
    rogue: list[str] = []
    skip_dirs = {".git", "backups", "__pycache__", "node_modules", ".vercel"}
    try:
        for root, dirs, files in os.walk(BASE_DIR):
            dirs[:] = [d for d in dirs if d not in skip_dirs]
            for fn in files:
                p = Path(root) / fn
                if p.suffix.lower() in DANGEROUS_WEBROOT_EXTENSIONS:
                    rogue.append(str(p.relative_to(BASE_DIR)).replace("\\", "/"))
    except OSError:
        pass
    return rogue[:50]


def verify_integrity_audit() -> dict:
    tampered = []
    current = {}
    for fname, expected in BASELINE_HASHES.items():
        p = BASE_DIR / fname
        if not p.is_file():
            tampered.append({"file": fname, "issue": "missing"})
            continue
        actual = compute_file_sha256(p)
        current[fname] = actual[:16]
        if not hmac.compare_digest(actual, expected):
            tampered.append({"file": fname, "issue": "modified"})
    rogue_files = scan_webroot_malware()
    return {
        "ok": len(tampered) == 0 and len(rogue_files) == 0,
        "totalChecked": len(BASELINE_HASHES),
        "tamperedCount": len(tampered),
        "tamperedFiles": tampered,
        "malwareScanClean": len(rogue_files) == 0,
        "rogueFiles": rogue_files,
        "hashesPreview": current,
    }

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "font-src 'self'; "
    "img-src 'self' data: blob:; "
    "media-src 'self'; "
    "connect-src 'self'; "
    "worker-src 'self'; "
    "manifest-src 'self'; "
    "frame-src 'none'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/json", ".json")

FAVICON_SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">'
    b'<defs><linearGradient id="ip-rim" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">'
    b'<stop offset="0%" stop-color="#00f3ff"/><stop offset="100%" stop-color="#bc13fe"/>'
    b'</linearGradient></defs>'
    b'<rect width="64" height="64" rx="14" fill="#04060d"/>'
    b'<polygon points="22,8 42,8 56,22 56,42 42,56 22,56 8,42 8,22" fill="#0b1020" stroke="url(#ip-rim)" stroke-width="2.6"/>'
    b'<rect x="4" y="24" width="4" height="16" rx="1.4" fill="#00f3ff"/>'
    b'<rect x="56" y="24" width="4" height="16" rx="1.4" fill="#bc13fe"/>'
    b'<path d="M13 32h7l3.5-8.5 4.2 15.5 4.3-19 4.2 17.5 3.3-9 2.8 3.5H51" '
    b'stroke="#00f3ff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>'
)


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def _preload_waf_events() -> None:
    rows = STORAGE.load_waf_events(30)
    with TELEMETRY_LOCK:
        for r in reversed(rows):
            RECENT_EVENTS.appendleft(r)


_preload_waf_events()


def record_user_audit(user_id: int | None, username: str, event_type: str, ip: str, detail: str) -> None:
    STORAGE.record_user_audit(user_id, username, event_type, ip, detail)


def get_db_user_count() -> int:
    return STORAGE.get_user_count()


def list_registered_users() -> list[dict]:
    return STORAGE.list_registered_users()


def register_user(username: str, display_name: str, password: str, client_ip: str = "", pw_mode: str = "pin") -> tuple[dict, str]:
    return STORAGE.register_user(username, display_name, password, client_ip=client_ip, pw_mode=pw_mode)


def verify_user_credentials(username: str, password: str, totp_code: str = "") -> tuple[dict | None, str]:
    return STORAGE.verify_user_credentials(username, password, totp_code=totp_code)


def change_user_password(user_id: int, current_password: str, new_password: str, new_mode: str | None = None) -> str:
    return STORAGE.change_user_password(user_id, current_password, new_password, new_mode=new_mode)


def enable_user_totp(user_id: int, secret_b32: str, totp_code: str) -> None:
    STORAGE.enable_user_totp(user_id, secret_b32, totp_code)


def disable_user_totp(user_id: int, current_password: str, totp_code: str = "") -> None:
    STORAGE.disable_user_totp(user_id, current_password, totp_code=totp_code)


def regenerate_user_recovery_key(user_id: int, current_password: str) -> str:
    return STORAGE.regenerate_user_recovery_key(user_id, current_password)


def recover_user_account(username: str, recovery_code: str, new_password: str, new_mode: str | None = None) -> tuple[dict, str]:
    return STORAGE.recover_user_account(username, recovery_code, new_password, new_mode=new_mode)


def create_user_session(user_id: int, ip_addr: str = "", user_agent: str = "") -> str:
    return STORAGE.create_user_session(user_id, ip_addr=ip_addr, user_agent=user_agent)


def lookup_user_session(raw_token: str | None) -> dict | None:
    return STORAGE.lookup_user_session(raw_token)


def revoke_user_sessions(user_id: int, target_session_id: str, current_session_id: str) -> int:
    return STORAGE.revoke_user_sessions(user_id, target_session_id, current_session_id)


def get_user_security_overview(user_id: int, current_session_id: str, user_key: str) -> dict:
    return STORAGE.get_user_security_overview(user_id, current_session_id, user_key)


def admin_unlock_target_user(target_username: str) -> bool:
    clean_u = (target_username or "").strip().lower()
    with RATE_LOCK:
        USER_FAIL_COUNTS.pop(clean_u, None)
        USER_LOCKED_UNTIL.pop(clean_u, None)
    return STORAGE.admin_unlock_target_user(clean_u)


def delete_user_session(raw_token: str | None) -> None:
    STORAGE.delete_user_session(raw_token)


def read_user_store(user_key: str) -> dict:
    return STORAGE.read_user_store(user_key)


def write_user_store(user_key: str, state_obj: dict) -> tuple[int, str]:
    return STORAGE.write_user_store(user_key, state_obj)


def list_user_backups(user_key: str) -> list[dict]:
    return STORAGE.list_user_backups(user_key)


def read_user_backup_state(user_key: str, snap_name: str) -> dict | None:
    return STORAGE.read_user_backup_state(user_key, snap_name)

def _safe_float(val: object, default: float = 0.0) -> float:
    try:
        num = float(val)  # type: ignore[arg-type]
        return num if (num == num and abs(num) != float("inf")) else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: object, default: int = 0) -> int:
    try:
        return int(float(val))  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return default


def _csv_safe_cell(val: object) -> object:
    if isinstance(val, str) and val and val[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + val
    return val


def compute_server_analytics(state_obj: dict | None) -> dict:
    if not isinstance(state_obj, dict) or state_obj.get("encryptedVault") is True:
        return {
            "encryptedVault": bool(isinstance(state_obj, dict) and state_obj.get("encryptedVault") is True),
            "totalWorkouts": 0,
            "totalSetsDone": 0,
            "totalVolumeKg": 0,
            "totalCaloriesBurned": 0,
            "totalCardioMinutes": 0,
            "latestWeightKg": None,
            "topPRs": [],
        }

    logs = state_obj.get("logs") or {}
    total_workouts = 0
    total_sets = 0
    total_vol = 0.0
    total_cal = 0.0
    total_cardio = 0.0
    latest_w = None
    prs: dict[str, dict] = {}

    for date_str in sorted(logs.keys()):
        log = logs[date_str]
        if not isinstance(log, dict):
            continue
        if log.get("completed") and not log.get("isRest"):
            total_workouts += 1
        bw = _safe_float(log.get("bodyWeight"), 0.0)
        if bw > 0:
            latest_w = bw
        total_cal += max(0.0, _safe_float(log.get("caloriesBurned"), 0.0))
        total_cardio += max(0.0, _safe_float(log.get("cardioMinutes"), 0.0))

        for ex in log.get("exercises") or []:
            if not isinstance(ex, dict):
                continue
            is_strength = ex.get("type") == "strength"
            for s in ex.get("sets") or []:
                if not isinstance(s, dict) or not s.get("done"):
                    continue
                total_sets += 1
                w = max(0.0, _safe_float(s.get("weight"), 0.0))
                r = max(0, _safe_int(s.get("reps"), 0))
                if is_strength:
                    total_vol += w * r
                    est_1rm = round(w * (1.0 + r / 30.0), 1) if w > 0 and r > 0 else 0
                    ex_id = ex.get("exerciseId") or ex.get("name", "unknown")
                    prev = prs.get(ex_id)
                    if not prev or est_1rm > prev["est1RmKg"]:
                        prs[ex_id] = {
                            "exerciseId": ex_id,
                            "name": ex.get("name", ex_id),
                            "maxWeightKg": w,
                            "reps": r,
                            "est1RmKg": est_1rm,
                            "date": date_str,
                        }

    top_prs = sorted(prs.values(), key=lambda x: x["est1RmKg"], reverse=True)[:10]
    return {
        "totalWorkouts": total_workouts,
        "totalSetsDone": total_sets,
        "totalVolumeKg": round(total_vol, 1),
        "totalCaloriesBurned": round(total_cal),
        "totalCardioMinutes": round(total_cardio),
        "latestWeightKg": latest_w,
        "topPRs": top_prs,
    }


def build_csv_export(state_obj: dict | None) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Date",
            "DayNumber",
            "DayTitle",
            "Completed",
            "BodyWeightKg",
            "CaloriesBurned",
            "CardioMinutes",
            "Steps",
            "WaterLiters",
            "RPE",
            "SetsDone",
            "VolumeKg",
            "WaistCm",
            "BodyFatPct",
            "Notes",
        ]
    )
    logs = (state_obj or {}).get("logs") or {}
    meas_map = {
        m.get("date"): m
        for m in ((state_obj or {}).get("measurements") or [])
        if isinstance(m, dict) and m.get("date")
    }
    if isinstance(state_obj, dict) and state_obj.get("encryptedVault") is True:
        writer.writerow(["ENCRYPTED_VAULT", "", "Zero-Knowledge AES-256-GCM Active (decrypt inside app before CSV export)", "", "", "", "", "", "", "", "", "", "", "", ""])
        return buf.getvalue().encode("utf-8")
    for date_str in sorted(logs.keys(), reverse=True):
        log = logs[date_str]
        if not isinstance(log, dict):
            continue
        sets_done = 0
        vol_kg = 0.0
        for ex in log.get("exercises") or []:
            if not isinstance(ex, dict):
                continue
            for s in ex.get("sets") or []:
                if isinstance(s, dict) and s.get("done"):
                    sets_done += 1
                    if ex.get("type") == "strength":
                        vol_kg += max(0.0, _safe_float(s.get("weight"), 0.0)) * max(0, _safe_int(s.get("reps"), 0))
        meas = meas_map.get(date_str, {})
        writer.writerow(
            [
                _csv_safe_cell(date_str),
                log.get("dayNumber", ""),
                _csv_safe_cell(log.get("dayTitle", "")),
                "Yes" if log.get("completed") else "No",
                log.get("bodyWeight") or "",
                log.get("caloriesBurned") or "",
                log.get("cardioMinutes") or "",
                log.get("steps") or "",
                log.get("waterLiters") or "",
                log.get("rpe") or "",
                sets_done,
                round(vol_kg, 1),
                meas.get("waistCm") or "",
                meas.get("bodyFatPct") or "",
                _csv_safe_cell((log.get("notes") or "").replace("\n", " ")),
            ]
        )
    return buf.getvalue().encode("utf-8")


class GymSyncHandler(SimpleHTTPRequestHandler):
    server_version = "IronPulseWAF/7.0"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def setup(self) -> None:
        super().setup()
        # Mitigate Slowloris / stalled-socket connection exhaustion
        try:
            if getattr(self, "connection", None) is not None and hasattr(self.connection, "settimeout"):
                self.connection.settimeout(15.0)
        except Exception:
            pass

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", CSP_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)")
        self.send_header("X-Permitted-Cross-Domain-Policies", "none")
        self.send_header("X-Download-Options", "noopen")
        self.send_header("X-DNS-Prefetch-Control", "off")
        self.send_header("Origin-Agent-Cluster", "?1")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if IS_VERCEL or self.headers.get("X-Forwarded-Proto") == "https" or os.environ.get("SSL_CERT"):
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, private")
            self.send_header("X-Robots-Tag", "noindex, nofollow")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _client_ip(self) -> str:
        if IS_VERCEL:
            for hdr in ("X-Vercel-Forwarded-For", "X-Real-Ip", "X-Forwarded-For"):
                raw = (self.headers.get(hdr) or "").split(",")[0].strip()
                if raw:
                    return raw
        peer_ip = self.client_address[0] if self.client_address else "unknown"
        trusted_proxies = {"127.0.0.1", "::1", "::ffff:127.0.0.1"} | {
            p.strip() for p in os.environ.get("TRUSTED_PROXIES", "").split(",") if p.strip()
        }
        if peer_ip in trusted_proxies:
            fwd = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
            if fwd:
                return fwd
        return peer_ip

    def _record_strike(self, ip: str, reason: str) -> None:
        # Never auto-ban the local owner's loopback address
        if ip in {"127.0.0.1", "::1", "::ffff:127.0.0.1"}:
            return
        now = time.monotonic()
        with RATE_LOCK:
            q = STRIKE_BUCKETS[ip]
            while q and now - q[0] > STRIKE_WINDOW_SEC:
                q.popleft()
            q.append(now)
            if len(q) >= MAX_STRIKES:
                BANNED_IPS[ip] = now + BAN_DURATION_SEC
                record_telemetry("auto_ban", ip, f"IP auto-banned ({reason})")
                print(f"[WAF AUTO-BAN] Temporarily banned {ip} for {int(BAN_DURATION_SEC)}s ({reason})")

    def _is_banned(self, ip: str) -> bool:
        now = time.monotonic()
        with RATE_LOCK:
            exp = BANNED_IPS.get(ip)
            if not exp:
                return False
            if now >= exp:
                del BANNED_IPS[ip]
                return False
            return True

    def _check_rate_limit(self, method: str) -> bool:
        ip = self._client_ip()
        now = time.monotonic()
        route = urlparse(self.path).path
        is_auth_post = method == "POST" and route in {
            "/api/auth/login",
            "/api/auth/register",
            "/api/auth/switch",
            "/api/auth/recover",
        }
        if is_auth_post:
            with RATE_LOCK:
                aq = AUTH_BUCKETS[ip]
                while aq and now - aq[0] > RATE_WINDOW_SEC:
                    aq.popleft()
                if len(aq) >= MAX_AUTH_PER_MIN:
                    return False
                aq.append(now)
        buckets = POST_BUCKETS if method == "POST" else GET_BUCKETS
        limit = MAX_POST_PER_MIN if method == "POST" else MAX_GET_PER_MIN
        with RATE_LOCK:
            q = buckets[ip]
            while q and now - q[0] > RATE_WINDOW_SEC:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
        return True

    def _is_user_locked(self, username: str) -> bool:
        clean_u = (username or "").strip().lower()
        if not clean_u:
            return False
        now = time.monotonic()
        with RATE_LOCK:
            exp = USER_LOCKED_UNTIL.get(clean_u)
            if not exp:
                return False
            if now >= exp:
                del USER_LOCKED_UNTIL[clean_u]
                return False
            return True

    def _record_user_auth_result(self, username: str, success: bool) -> None:
        clean_u = (username or "").strip().lower()
        if not clean_u:
            return
        now = time.monotonic()
        locked_now = False
        with RATE_LOCK:
            if success:
                USER_FAIL_COUNTS.pop(clean_u, None)
                USER_LOCKED_UNTIL.pop(clean_u, None)
            else:
                q = USER_FAIL_COUNTS[clean_u]
                while q and now - q[0] > STRIKE_WINDOW_SEC:
                    q.popleft()
                q.append(now)
                if len(q) >= MAX_USER_FAILS:
                    USER_LOCKED_UNTIL[clean_u] = now + USER_LOCKOUT_SEC
                    locked_now = True
        if success:
            STORAGE.reset_user_fails(clean_u)
        else:
            STORAGE.record_user_auth_fail(clean_u, (time.time() + USER_LOCKOUT_SEC) if locked_now else None)

    def _waf_allows(self, method: str) -> bool:
        ip = self._client_ip()
        is_api = self.path.startswith("/api/")
        record_telemetry("request", ip, f"{method} {self.path}", is_api=is_api)

        if self._is_banned(ip):
            record_telemetry("waf_block", ip, f"banned IP blocked ({method} {self.path})")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "IP temporarily banned by Iron Pulse Firewall (WAF)"})
            return False

        if len(self.path) > MAX_URI_LENGTH:
            self._record_strike(ip, "oversized URI")
            record_telemetry("waf_block", ip, f"oversized URI blocked ({len(self.path)} chars)")
            self._send_json(HTTPStatus.REQUEST_URI_TOO_LONG, {"error": "URI exceeds safe maximum length"})
            return False

        # Block CRLF header injection & null bytes across sensitive headers
        for hdr_name in ("User-Agent", "Host", "Origin", "Referer", "Cookie", "X-Forwarded-For", "X-IronPulse-Pin"):
            hval = self.headers.get(hdr_name) or ""
            if "\r" in hval or "\n" in hval or "\x00" in hval:
                self._record_strike(ip, f"header injection: {hdr_name}")
                record_telemetry("waf_block", ip, f"header injection blocked ({hdr_name})")
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Malformed request header blocked by Iron Pulse WAF"})
                return False

        # Block HTTP request smuggling (TE + CL conflict or unsupported chunked upload)
        if self.headers.get("Transfer-Encoding"):
            self._record_strike(ip, "Transfer-Encoding smuggling check")
            record_telemetry("waf_block", ip, "Transfer-Encoding blocked by anti-smuggling guard")
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Transfer-Encoding not supported on this endpoint"})
            return False

        ua_hdr = self.headers.get("User-Agent") or ""
        if BAD_SCANNER_UAS.search(ua_hdr):
            self._record_strike(ip, f"scanner/bad UA: {ua_hdr[:40]}")
            record_telemetry("waf_block", ip, f"scanner UA blocked: {ua_hdr[:50]}")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Automated scanner blocked by Iron Pulse WAF"})
            return False

        if ALLOWED_HOSTS:
            host_hdr = (self.headers.get("Host") or "").split(":")[0].strip().lower()
            if host_hdr and host_hdr not in ALLOWED_HOSTS:
                record_telemetry("host_block", ip, f"untrusted host: {host_hdr}")
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Untrusted Host header"})
                return False

        if method == "POST":
            origin_hdr = (self.headers.get("Origin") or "").strip()
            host_hdr = (self.headers.get("Host") or "").split(":")[0].strip().lower()
            if origin_hdr:
                orig_host = (urlparse(origin_hdr).hostname or "").lower()
                if origin_hdr.lower() == "null" or not orig_host or (host_hdr and orig_host != host_hdr):
                    self._record_strike(ip, f"cross-origin POST: {origin_hdr[:40]}")
                    record_telemetry("waf_block", ip, f"CSRF origin blocked: {origin_hdr[:50]}")
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": "Cross-origin POST blocked by CSRF guard"})
                    return False
            ct_hdr = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            cl_raw = self.headers.get("Content-Length") or "0"
            if cl_raw not in {"", "0"} and ct_hdr and ct_hdr != "application/json":
                self._record_strike(ip, f"invalid Content-Type: {ct_hdr[:30]}")
                record_telemetry("waf_block", ip, f"non-JSON POST blocked: {ct_hdr[:40]}")
                self._send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Only application/json payloads are permitted"})
                return False

        if not self._check_rate_limit(method):
            record_telemetry("rate_limit", ip, f"rate limit hit on {method} {self.path}")
            self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Rate limit exceeded. Slow down."})
            return False

        # Double-decode + Unicode NFKC normalization defeats %252e / overlong / fullwidth WAF evasion
        raw_decoded = unicodedata.normalize("NFKC", unquote(unquote(self.path)))
        parsed = urlparse(self.path)
        rel_path = unicodedata.normalize("NFKC", unquote(unquote(parsed.path))).lstrip("/")

        if SUSPICIOUS_PATTERNS.search(raw_decoded):
            self._record_strike(ip, f"suspicious pattern: {self.path}")
            record_telemetry("waf_block", ip, f"signature blocked: {self.path}")
            print(f"[WAF BLOCKED] Suspicious pattern from {ip}: {self.path}")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Blocked by Iron Pulse Firewall (WAF)"})
            return False

        # Block hidden files & directories except standard /.well-known/ paths (e.g. assetlinks & DevTools)
        if rel_path.startswith(".") and not rel_path.startswith(".well-known/"):
            self._record_strike(ip, f"hidden path: {rel_path}")
            record_telemetry("waf_block", ip, f"hidden path blocked: {rel_path}")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Access denied"})
            return False

        # Block direct downloads of backend scripts, database, backups, or disallowed extensions
        lower_rel = rel_path.lower()
        ext = Path(lower_rel).suffix
        is_special_route = (
            lower_rel == ""
            or lower_rel == "health"
            or lower_rel == "favicon.ico"
            or lower_rel.startswith("api/")
            or lower_rel.startswith(".well-known/")
        )
        if (
            lower_rel in BLOCKED_FILES
            or lower_rel.startswith("backups/")
            or lower_rel.endswith(".py")
            or lower_rel.endswith(".pyc")
            or (not is_special_route and ext and ext not in ALLOWED_STATIC_EXTENSIONS)
        ):
            self._record_strike(ip, f"protected file: {rel_path}")
            record_telemetry("waf_block", ip, f"protected file blocked: {rel_path}")
            print(f"[WAF BLOCKED] Protected file access attempt from {ip}: {rel_path}")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Protected resource"})
            return False

        return True

    @staticmethod
    def _is_valid_encrypted_vault(node: object) -> bool:
        if not isinstance(node, dict):
            return False
        expected_keys = {"encryptedVault", "cipher", "kdf", "iterations", "saltB64", "ivB64", "dataB64"}
        if set(node.keys()) != expected_keys:
            return False
        if node.get("encryptedVault") is not True:
            return False
        if node.get("cipher") != "AES-256-GCM" or node.get("kdf") != "PBKDF2-SHA256":
            return False
        iters = node.get("iterations")
        if not isinstance(iters, int) or iters < 100000 or iters > 2000000:
            return False
        b64_re = re.compile(r"^[A-Za-z0-9+/=]+$")
        for k, max_len in (("saltB64", 128), ("ivB64", 64), ("dataB64", 4_000_000)):
            val = node.get(k)
            if not isinstance(val, str) or not val or len(val) > max_len or not b64_re.match(val):
                return False
        return True

    @staticmethod
    def _has_unsafe_json(node: object, depth: int = 0) -> bool:
        if depth > 12:
            return True
        if isinstance(node, dict):
            if len(node) > 5000:
                return True
            for k, v in node.items():
                if not isinstance(k, str) or k in FORBIDDEN_KEYS:
                    return True
                if GymSyncHandler._has_unsafe_json(v, depth + 1):
                    return True
        elif isinstance(node, list):
            if len(node) > 1500:
                return True
            for item in node:
                if GymSyncHandler._has_unsafe_json(item, depth + 1):
                    return True
        elif isinstance(node, str):
            if len(node) > 4000 or "\x00" in node:
                return True
            if XSS_VALUE_PATTERN.search(node) or MALWARE_PAYLOAD_PATTERN.search(node):
                return True
        return False

    def _check_pin(self) -> bool:
        if not ACCESS_PIN:
            return True
        provided = (self.headers.get("X-IronPulse-Pin") or "").strip()
        if not hmac.compare_digest(provided, ACCESS_PIN):
            ip = self._client_ip()
            self._record_strike(ip, "invalid access PIN")
            record_telemetry("waf_block", ip, "invalid X-IronPulse-Pin attempt")
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Valid X-IronPulse-Pin required"})
            return False
        return True

    def _get_session_token(self) -> str | None:
        raw_cookie = self.headers.get("Cookie") or ""
        if not raw_cookie:
            return None
        jar = SimpleCookie()
        try:
            jar.load(raw_cookie)
        except Exception:
            return None
        morsel = jar.get("ironpulse_session")
        return morsel.value if morsel and morsel.value else None

    def _current_user(self) -> dict | None:
        return lookup_user_session(self._get_session_token())

    def _user_key(self) -> str:
        user = self._current_user()
        return f"user:{user['id']}" if user else "local"

    def _session_cookie_header(self, token: str, clear: bool = False) -> tuple[str, str]:
        is_tls = bool(IS_VERCEL or os.environ.get("SSL_CERT") or self.headers.get("X-Forwarded-Proto") == "https")
        max_age = 0 if clear else SESSION_TTL_SEC
        val = "" if clear else token
        parts = [
            f"ironpulse_session={val}",
            "Path=/",
            f"Max-Age={max_age}",
            "HttpOnly",
            "SameSite=Strict",
        ]
        if is_tls:
            parts.append("Secure")
        return ("Set-Cookie", "; ".join(parts))

    def _send_json(self, status: int, data: dict, extra_headers: list[tuple[str, str]] | None = None) -> None:
        body = json.dumps(data).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            if extra_headers:
                for k, v in extra_headers:
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            pass

    def _read_json_body(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length <= 0 or length > 8 * 1024 * 1024:
            return None
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
            return body if isinstance(body, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def _serve_range_file(self, file_path: Path) -> bool:
        range_hdr = self.headers.get("Range")
        if not range_hdr:
            return False
        raw_range = range_hdr.strip()
        file_size = file_path.stat().st_size
        m = re.match(r"bytes=(\d+)-(\d*)", raw_range)
        m_suffix = re.match(r"bytes=-(\d+)", raw_range) if not m else None
        if m:
            start = int(m.group(1))
            end = int(m.group(2)) if m.group(2) else file_size - 1
        elif m_suffix:
            suffix_len = int(m_suffix.group(1))
            if suffix_len <= 0:
                self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                return True
            start = max(0, file_size - suffix_len)
            end = file_size - 1
        else:
            return False

        end = min(end, file_size - 1)
        if start >= file_size or start > end:
            self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            return True

        chunk_len = end - start + 1
        ctype, _ = mimetypes.guess_type(str(file_path))
        try:
            self.send_response(HTTPStatus.PARTIAL_CONTENT)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
            self.send_header("Content-Length", str(chunk_len))
            self.end_headers()

            with file_path.open("rb") as fh:
                fh.seek(start)
                remaining = chunk_len
                while remaining > 0:
                    buf = fh.read(min(65536, remaining))
                    if not buf:
                        break
                    self.wfile.write(buf)
                    remaining -= len(buf)
        except ConnectionError:
            pass
        return True

    def do_GET(self) -> None:
        if not self._waf_allows("GET"):
            return
        route = urlparse(self.path).path

        if route == "/health":
            self._send_json(HTTPStatus.OK, {"status": "ok", "waf": "active"})
            return

        if route == "/favicon.ico":
            try:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "image/svg+xml")
                self.send_header("Content-Length", str(len(FAVICON_SVG)))
                self.end_headers()
                self.wfile.write(FAVICON_SVG)
            except ConnectionError:
                pass
            return

        if route == "/api/auth/me":
            user = self._current_user()
            accounts = list_registered_users()
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "authenticated": bool(user),
                    "user": user,
                    "totalUsers": len(accounts),
                    "accounts": accounts,
                    "cloudDbConnected": STORAGE.cloud_connected,
                    "storageMode": STORAGE.mode_name,
                },
            )
            return

        if route == "/api/auth/accounts":
            accounts = list_registered_users()
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "currentUser": self._current_user(),
                    "accounts": accounts,
                    "cloudDbConnected": STORAGE.cloud_connected,
                    "storageMode": STORAGE.mode_name,
                },
            )
            return

        if route == "/api/auth/security":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in to view account security settings"})
                return
            overview = get_user_security_overview(user["id"], user.get("sessionId", ""), f"user:{user['id']}")
            self._send_json(HTTPStatus.OK, {"ok": True, **overview})
            return

        if route == "/api/ping":
            srv = getattr(self, "server", None)
            addr = getattr(srv, "server_address", None)
            port = addr[1] if addr else 443
            host_hdr = (self.headers.get("Host") or "").strip()
            public_url = (
                f"https://{host_hdr}"
                if IS_VERCEL and host_hdr
                else (f"https://{host_hdr}" if self.headers.get("X-Forwarded-Proto") == "https" and host_hdr else f"http://{get_lan_ip()}:{port}")
            )
            user = self._current_user()
            user_key = f"user:{user['id']}" if user else "local"
            store = read_user_store(user_key)
            backups = len(list_user_backups(user_key))
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "appName": "Iron Pulse Gym Workout",
                    "serverEngine": self.server_version,
                    "lanUrl": public_url,
                    "version": store["version"],
                    "backupCount": backups,
                    "uptimeSec": int(time.monotonic() - SERVER_START_MONOTONIC),
                    "currentUser": user,
                    "multiUserDb": STORAGE.cloud_connected,
                    "cloudDbConnected": STORAGE.cloud_connected,
                    "storageMode": STORAGE.mode_name,
                    "isVercel": IS_VERCEL,
                    "totalUsers": get_db_user_count(),
                    "security": {
                        "waf": True,
                        "csp": True,
                        "rateLimit": True,
                        "multiUserSqlDb": STORAGE.cloud_connected,
                        "cloudStorage": STORAGE.mode_name,
                        "pinProtected": bool(ACCESS_PIN),
                        "tls": bool(IS_VERCEL or os.environ.get("SSL_CERT") or self.headers.get("X-Forwarded-Proto") == "https"),
                    },
                },
            )
            return

        if route == "/api/architecture":
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "appName": "Iron Pulse Gym Workout",
                    "serverEngine": self.server_version,
                    "language": "Python Standard Library + SQLite WAL (zero third-party pip packages)",
                    "endpoints": [
                        {"method": "GET", "path": "/health", "purpose": "Cloud liveness probe"},
                        {"method": "GET", "path": "/api/ping", "purpose": "Sync handshake, user status & LAN URL"},
                        {"method": "POST", "path": "/api/auth/register", "purpose": "Create salted PBKDF2 SQLite account"},
                        {"method": "POST", "path": "/api/auth/login", "purpose": "Authenticate & issue HttpOnly session cookie"},
                        {"method": "POST", "path": "/api/auth/logout", "purpose": "Revoke SQLite session & clear cookie"},
                        {"method": "GET", "path": "/api/auth/me", "purpose": "Check current authenticated user"},
                        {"method": "GET/POST", "path": "/api/state", "purpose": "Atomic per-user state sync (SQLite / JSON)"},
                        {"method": "GET", "path": "/api/analytics", "purpose": "Aggregated volume, calories & PRs"},
                        {"method": "GET", "path": "/api/monitor", "purpose": "Live request & WAF threat telemetry"},
                        {"method": "GET", "path": "/api/backups", "purpose": "List rolling per-user snapshots"},
                        {"method": "POST", "path": "/api/restore", "purpose": "Roll back to a saved snapshot"},
                        {"method": "GET", "path": "/api/export/csv", "purpose": "Download Excel-ready CSV history"},
                    ],
                    "wafDefenses": [
                        f"Sliding-window rate limits ({MAX_GET_PER_MIN} GET/min, {MAX_POST_PER_MIN} POST/min)",
                        f"Automatic IP ban for {int(BAN_DURATION_SEC)}s after {MAX_STRIKES} strikes (loopback exempt)",
                        "Blocks path traversal, SQLi/XSS patterns, .env/.git & direct .py downloads",
                        "Rejects prototype-pollution keys (__proto__, constructor, prototype)",
                        "Strict CSP, X-Frame-Options, Referrer-Policy, COOP & CORP headers",
                    ],
                    "sampleCode": (
                        "def write_store(state_obj: dict) -> tuple[int, str]:\n"
                        "    # Write temp file then atomically replace gym-records.json\n"
                        "    # so crashes or power loss never corrupt workout history.\n"
                        "    with FILE_LOCK:\n"
                        "        snap = BACKUP_DIR / f'snapshot-{stamp}-v{prev_ver}.json'\n"
                        "        tmp_file.write_text(json.dumps(payload, indent=2), encoding='utf-8')\n"
                        "        tmp_file.replace(DATA_FILE)\n"
                        "    return new_ver, now_iso"
                    ),
                },
            )
            return

        if route in {"/api/state", "/api/analytics", "/api/backups", "/api/export/csv", "/api/monitor", "/api/security/audit"} and not self._check_pin():
            return

        if route == "/api/security/audit":
            audit = verify_integrity_audit()
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": audit["ok"],
                    "serverEngine": self.server_version,
                    "fileIntegrity": audit,
                    "wafRules": {
                        "antiSlowlorisSocketTimeoutSec": 15,
                        "csrfSameOriginCheck": True,
                        "xssPayloadFilter": True,
                        "antiMalwarePayloadScanner": True,
                        "webrootMalwareScanClean": audit["malwareScanClean"],
                        "httpSmugglingGuard": True,
                        "unicodeDoubleDecodeWaf": True,
                        "authBruteForceLockout": True,
                        "scannerUaBlocking": True,
                        "strictExtensionAllowlist": True,
                        "persistentAuditLog": True,
                        "autoBanStrikes": MAX_STRIKES,
                        "banDurationSec": int(BAN_DURATION_SEC),
                    },
                },
            )
            return

        if route == "/api/monitor":
            srv = getattr(self, "server", None)
            addr = getattr(srv, "server_address", None)
            port = addr[1] if addr else 443
            host_hdr = (self.headers.get("Host") or "").strip()
            public_url = f"https://{host_hdr}" if IS_VERCEL and host_hdr else f"http://{get_lan_ip()}:{port}"
            user = self._current_user()
            user_key = f"user:{user['id']}" if user else "local"
            store = read_user_store(user_key)
            backups = len(list_user_backups(user_key))
            audit = verify_integrity_audit()
            now = time.monotonic()
            with RATE_LOCK:
                active_bans = sum(1 for exp in BANNED_IPS.values() if now < exp)
            with TELEMETRY_LOCK:
                total_reqs = TOTAL_REQUESTS
                api_reqs = API_REQUESTS
                blocked = WAF_BLOCKED_COUNT
                rate_limited = RATE_LIMITED_COUNT
                events = list(RECENT_EVENTS)
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "appName": "Iron Pulse Gym Workout",
                    "serverEngine": self.server_version,
                    "startedAt": SERVER_STARTED_AT,
                    "uptimeSec": int(now - SERVER_START_MONOTONIC),
                    "lanUrl": public_url,
                    "cloudDbConnected": STORAGE.cloud_connected,
                    "storageMode": STORAGE.mode_name,
                    "isVercel": IS_VERCEL,
                    "version": store["version"],
                    "updatedAt": store.get("updatedAt"),
                    "backupCount": backups,
                    "currentUser": user,
                    "totalUsers": get_db_user_count(),
                    "totalRequests": total_reqs,
                    "apiRequests": api_reqs,
                    "wafBlockedCount": blocked,
                    "rateLimitedCount": rate_limited,
                    "activeBannedIps": active_bans,
                    "security": {
                        "waf": True,
                        "csp": True,
                        "coep": True,
                        "rateLimit": True,
                        "antiSlowloris": True,
                        "csrfGuard": True,
                        "xssPayloadFilter": True,
                        "antiMalwareScanner": True,
                        "webrootMalwareScanClean": audit["malwareScanClean"],
                        "httpSmugglingGuard": True,
                        "authBruteForceShield": True,
                        "multiUserSqlDb": STORAGE.cloud_connected,
                        "cloudStorage": STORAGE.mode_name,
                        "httpOnlySessionCookies": True,
                        "fileIntegrityOk": audit["ok"],
                        "integrityCheckedCount": audit["totalChecked"],
                        "pinProtected": bool(ACCESS_PIN),
                        "tls": bool(IS_VERCEL or os.environ.get("SSL_CERT") or self.headers.get("X-Forwarded-Proto") == "https"),
                    },
                    "fileIntegrity": audit,
                    "analytics": compute_server_analytics(store.get("state")),
                    "recentEvents": events,
                },
            )
            return

        if route == "/api/state":
            res = read_user_store(self._user_key())
            res["cloudDbConnected"] = STORAGE.cloud_connected
            res["storageMode"] = STORAGE.mode_name
            self._send_json(HTTPStatus.OK, res)
            return

        if route == "/api/analytics":
            store = read_user_store(self._user_key())
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "version": store["version"],
                    "analytics": compute_server_analytics(store.get("state")),
                },
            )
            return

        if route == "/api/backups":
            self._send_json(HTTPStatus.OK, {"ok": True, "backups": list_user_backups(self._user_key())})
            return

        if route == "/api/export/csv":
            store = read_user_store(self._user_key())
            csv_bytes = build_csv_export(store.get("state"))
            try:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Disposition", 'attachment; filename="iron-pulse-gym-workout-records.csv"')
                self.send_header("Content-Length", str(len(csv_bytes)))
                self.end_headers()
                self.wfile.write(csv_bytes)
            except ConnectionError:
                pass
            return

        # Support Byte-Range streaming for MP4/media files
        rel = route.lstrip("/")
        if rel:
            candidate = (BASE_DIR / rel).resolve()
            try:
                candidate.relative_to(BASE_DIR)
                if candidate.is_file() and candidate.suffix.lower() in {".mp4", ".webm", ".mp3", ".wav"}:
                    if self._serve_range_file(candidate):
                        return
            except ValueError:
                pass

        try:
            super().do_GET()
        except ConnectionError:
            pass

    def do_HEAD(self) -> None:
        if not self._waf_allows("HEAD"):
            return
        route = urlparse(self.path).path
        if route == "/health":
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            return
        try:
            super().do_HEAD()
        except ConnectionError:
            pass

    def _complete_user_login_or_switch(self, username: str, password: str, totp_code: str, is_switch: bool) -> None:
        ip = self._client_ip()
        ua = self.headers.get("User-Agent") or "Browser"
        if self._is_user_locked(username):
            record_telemetry("auth_lockout", ip, f"account cooldown: {username[:24]}")
            record_user_audit(None, username, "lockout", ip, "Blocked due to brute-force cooldown")
            self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Too many failed attempts for this account. Wait 2 minutes."})
            return
        user, status = verify_user_credentials(username, password, totp_code)
        if status == "locked":
            record_telemetry("auth_lockout", ip, f"sqlite account cooldown: {username[:24]}")
            self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Too many failed attempts for this account. Wait 2 minutes."})
            return
        if status == "needs_2fa":
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": False,
                    "requires2fa": True,
                    "username": user["username"],
                    "displayName": user["displayName"],
                    "message": "Enter 6-digit 2FA authenticator code to finish signing in.",
                },
            )
            return
        if status == "bad_2fa":
            self._record_user_auth_result(username, False)
            self._record_strike(ip, "invalid 2FA code")
            record_telemetry("waf_block", ip, f"invalid 2FA code: {username[:24]}")
            record_user_audit(None, username, "failed_2fa", ip, "Rejected invalid 6-digit 2FA code")
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid 6-digit 2FA authenticator code"})
            return
        if status != "ok" or not user:
            self._record_user_auth_result(username, False)
            self._record_strike(ip, "failed account switch" if is_switch else "failed login")
            record_telemetry("waf_block", ip, f"failed {'switch' if is_switch else 'login'} attempt: {username[:24]}")
            record_user_audit(None, username, "failed_login", ip, "Invalid passcode attempt")
            msg = "Wrong numeric passcode for target user" if is_switch else "Invalid username or numeric passcode"
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": msg})
            return
        self._record_user_auth_result(username, True)
        delete_user_session(self._get_session_token())
        token = create_user_session(user["id"], ip_addr=ip, user_agent=ua)
        evt_kind = "auth_switch" if is_switch else "auth_login"
        record_telemetry(evt_kind, ip, f"{'switched to' if is_switch else 'logged in'}: {user['username']}")
        record_user_audit(user["id"], user["username"], evt_kind, ip, f"{'Switched into' if is_switch else 'Signed into'} account{' (2FA)' if user.get('has2fa') else ''}")
        self._send_json(
            HTTPStatus.OK,
            {"ok": True, "user": user, "accounts": list_registered_users()},
            extra_headers=[self._session_cookie_header(token)],
        )

    def do_POST(self) -> None:
        if not self._waf_allows("POST"):
            return
        if not self._check_pin():
            return
        route = urlparse(self.path).path

        if not STORAGE.cloud_connected and route != "/api/auth/logout":
            self._send_json(
                HTTPStatus.SERVICE_UNAVAILABLE,
                {
                    "ok": False,
                    "cloudDbMissing": True,
                    "storageMode": STORAGE.mode_name,
                    "error": "Cloud DB is not linked on Vercel yet. Attach free Upstash Redis or Neon Postgres in Vercel Dashboard -> Storage, then redeploy — your mobile workouts are still saved on-device via IndexedDB.",
                },
            )
            return

        if route == "/api/auth/register":
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid or unsafe registration payload"})
                return
            username = body.get("username")
            display_name = body.get("displayName") or ""
            password = body.get("password")
            pw_mode = body.get("passwordMode") or "pin"
            if not isinstance(username, str) or not isinstance(password, str) or not isinstance(display_name, str) or not isinstance(pw_mode, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Username and password are required"})
                return
            ip = self._client_ip()
            try:
                user, recovery_key = register_user(username, display_name, password, client_ip=ip, pw_mode=pw_mode)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            delete_user_session(self._get_session_token())
            token = create_user_session(user["id"], ip_addr=ip, user_agent=self.headers.get("User-Agent") or "Browser")
            record_telemetry("auth_register", ip, f"registered user: {user['username']}")
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "user": user, "recoveryKey": recovery_key, "accounts": list_registered_users()},
                extra_headers=[self._session_cookie_header(token)],
            )
            return

        if route in {"/api/auth/login", "/api/auth/switch"}:
            is_switch = route == "/api/auth/switch"
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid switch payload" if is_switch else "Invalid login payload"})
                return
            username = body.get("username")
            password = body.get("password")
            totp_code = body.get("totpCode") or ""
            if not isinstance(username, str) or not isinstance(password, str) or not isinstance(totp_code, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Username and numeric passcode required"})
                return
            self._complete_user_login_or_switch(username, password, totp_code, is_switch=is_switch)
            return

        if route == "/api/auth/logout":
            user = self._current_user()
            delete_user_session(self._get_session_token())
            if user:
                record_user_audit(user["id"], user["username"], "logout", self._client_ip(), "Signed out of session")
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "user": None},
                extra_headers=[self._session_cookie_header("", clear=True)],
            )
            return

        if route == "/api/auth/change-pin":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in before changing your numeric passcode"})
                return
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid passcode update payload"})
                return
            cur_pw = body.get("currentPassword")
            new_pw = body.get("newPassword")
            new_mode = body.get("passwordMode")
            if not isinstance(cur_pw, str) or not isinstance(new_pw, str) or (new_mode is not None and not isinstance(new_mode, str)):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Current and new passcodes are required"})
                return
            ip = self._client_ip()
            try:
                applied_mode = change_user_password(user["id"], cur_pw, new_pw, new_mode=new_mode)
            except PermissionError as exc:
                self._record_strike(ip, "wrong current pin")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            new_token = create_user_session(user["id"], ip_addr=ip, user_agent=self.headers.get("User-Agent") or "Browser")
            record_telemetry("auth_change_pin", ip, f"passcode updated ({applied_mode}): {user['username']}")
            record_user_audit(user["id"], user["username"], "change_pin", ip, f"Updated {applied_mode} & rotated all sessions")
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "pwMode": applied_mode, "message": "Secret updated securely"},
                extra_headers=[self._session_cookie_header(new_token)],
            )
            return

        if route == "/api/auth/2fa/setup":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in first to configure 2FA"})
                return
            body = self._read_json_body()
            cur_pw = body.get("currentPassword") if body and not self._has_unsafe_json(body) else None
            if not isinstance(cur_pw, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Current numeric passcode required"})
                return
            verified, status = verify_user_credentials(user["username"], cur_pw, "")
            if status not in {"ok", "needs_2fa"} or not verified:
                self._record_strike(self._client_ip(), "wrong pin on 2fa setup")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Current numeric passcode is incorrect"})
                return
            secret = generate_totp_secret()
            issuer = "IronPulseOS"
            label = quote(f"{issuer}:{user['username']}")
            otpauth_uri = f"otpauth://totp/{label}?secret={secret}&issuer={quote(issuer)}&digits=6&period=30"
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "secret": secret, "otpauthUri": otpauth_uri, "issuer": issuer, "account": user["username"]},
            )
            return

        if route == "/api/auth/2fa/verify-enable":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in first to enable 2FA"})
                return
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid 2FA verification payload"})
                return
            secret = body.get("secret")
            totp_code = body.get("totpCode")
            if not isinstance(secret, str) or not isinstance(totp_code, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Secret and 6-digit code are required"})
                return
            ip = self._client_ip()
            try:
                enable_user_totp(user["id"], secret, totp_code)
            except PermissionError as exc:
                self._record_strike(ip, "bad 2fa verify code")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            record_telemetry("auth_2fa_enable", ip, f"2FA enabled: {user['username']}")
            record_user_audit(user["id"], user["username"], "2fa_enabled", ip, "Enabled 6-digit TOTP 2FA authenticator")
            self._send_json(HTTPStatus.OK, {"ok": True, "has2fa": True, "accounts": list_registered_users()})
            return

        if route == "/api/auth/2fa/disable":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in first"})
                return
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid payload"})
                return
            cur_pw = body.get("currentPassword")
            totp_code = body.get("totpCode") or ""
            if not isinstance(cur_pw, str) or not isinstance(totp_code, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Current passcode required"})
                return
            ip = self._client_ip()
            try:
                disable_user_totp(user["id"], cur_pw, totp_code)
            except PermissionError as exc:
                self._record_strike(ip, "bad 2fa disable")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return
            record_telemetry("auth_2fa_disable", ip, f"2FA disabled: {user['username']}")
            record_user_audit(user["id"], user["username"], "2fa_disabled", ip, "Disabled 2FA authenticator")
            self._send_json(HTTPStatus.OK, {"ok": True, "has2fa": False, "accounts": list_registered_users()})
            return

        if route == "/api/auth/recovery/regenerate":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in first"})
                return
            body = self._read_json_body()
            cur_pw = body.get("currentPassword") if body and not self._has_unsafe_json(body) else None
            if not isinstance(cur_pw, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Current numeric passcode required"})
                return
            ip = self._client_ip()
            try:
                recovery_key = regenerate_user_recovery_key(user["id"], cur_pw)
            except PermissionError as exc:
                self._record_strike(ip, "wrong pin recovery regen")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return
            record_user_audit(user["id"], user["username"], "recovery_regen", ip, "Generated fresh one-time Recovery Key")
            self._send_json(HTTPStatus.OK, {"ok": True, "recoveryKey": recovery_key})
            return

        if route == "/api/auth/recover":
            body = self._read_json_body()
            if not body or self._has_unsafe_json(body):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid recovery payload"})
                return
            username = body.get("username")
            recovery_code = body.get("recoveryKey")
            new_pw = body.get("newPassword")
            new_mode = body.get("passwordMode")
            if not isinstance(username, str) or not isinstance(recovery_code, str) or not isinstance(new_pw, str) or (new_mode is not None and not isinstance(new_mode, str)):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Username, recovery key, and new passcode/passphrase are required"})
                return
            ip = self._client_ip()
            if self._is_user_locked(username):
                self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Account temporarily locked. Wait 2 minutes."})
                return
            try:
                user, next_recovery_key = recover_user_account(username, recovery_code, new_pw, new_mode=new_mode)
            except PermissionError as exc:
                self._record_user_auth_result(username, False)
                self._record_strike(ip, "failed account recovery")
                record_user_audit(None, username, "failed_recover", ip, "Invalid recovery key attempt")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": str(exc)})
                return
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            self._record_user_auth_result(username, True)
            delete_user_session(self._get_session_token())
            token = create_user_session(user["id"], ip_addr=ip, user_agent=self.headers.get("User-Agent") or "Browser")
            record_telemetry("auth_recover", ip, f"account recovered: {user['username']}")
            record_user_audit(user["id"], user["username"], "recovered", ip, "Reset passcode with Recovery Key & rotated sessions")
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "user": user, "recoveryKey": next_recovery_key, "accounts": list_registered_users()},
                extra_headers=[self._session_cookie_header(token)],
            )
            return

        if route == "/api/auth/sessions/revoke":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Sign in first"})
                return
            body = self._read_json_body()
            target = body.get("sessionId") if body and not self._has_unsafe_json(body) else None
            if not isinstance(target, str) or not re.fullmatch(r"[a-zA-Z0-9_]{4,24}", target):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Valid sessionId required"})
                return
            revoked = revoke_user_sessions(user["id"], target, user.get("sessionId", ""))
            record_user_audit(user["id"], user["username"], "session_revoke", self._client_ip(), f"Revoked {revoked} session(s)")
            self._send_json(HTTPStatus.OK, {"ok": True, "revokedCount": revoked})
            return

        if route == "/api/auth/unlock-check":
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "No active session"})
                return
            body = self._read_json_body()
            pw = body.get("password") if body and not self._has_unsafe_json(body) else None
            totp_code = body.get("totpCode") if body and isinstance(body.get("totpCode"), str) else ""
            if not isinstance(pw, str):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Passcode required"})
                return
            ip = self._client_ip()
            if self._is_user_locked(user["username"]):
                self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Account locked temporarily — wait 2 minutes."})
                return
            verified, status = verify_user_credentials(user["username"], pw, totp_code)
            if status == "needs_2fa":
                self._send_json(HTTPStatus.OK, {"ok": False, "requires2fa": True})
                return
            if status != "ok" or not verified:
                self._record_user_auth_result(user["username"], False)
                self._record_strike(ip, "failed quick unlock")
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Incorrect passcode or 2FA code"})
                return
            self._record_user_auth_result(user["username"], True)
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if route == "/api/auth/admin/unlock-user":
            user = self._current_user()
            if not user or user.get("role") != "admin":
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Admin privileges required"})
                return
            body = self._read_json_body()
            target_user = body.get("username") if body and not self._has_unsafe_json(body) else None
            if not isinstance(target_user, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]{3,32}", target_user.strip()):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Valid target username required"})
                return
            unlocked = admin_unlock_target_user(target_user)
            if not unlocked:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Target user not found"})
                return
            ip = self._client_ip()
            record_user_audit(user["id"], user["username"], "admin_unlock", ip, f"Cleared brute-force lockout for @{target_user.strip().lower()}")
            self._send_json(HTTPStatus.OK, {"ok": True, "unlockedUsername": target_user.strip().lower()})
            return

        if route == "/api/state":
            body = self._read_json_body()
            state_obj = body.get("state") if body else None
            is_vault = self._is_valid_encrypted_vault(state_obj)
            is_plain = (
                isinstance(state_obj, dict)
                and isinstance(state_obj.get("logs"), dict)
                and len(state_obj["logs"]) <= 3660
                and not self._has_unsafe_json(state_obj)
            )
            if not is_vault and not is_plain:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid or unsafe state payload"})
                return
            user_key = self._user_key()
            ver, updated_at = write_user_store(user_key, state_obj)
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "version": ver, "updatedAt": updated_at, "encryptedVault": is_vault, "userKey": user_key},
            )
            return

        if route == "/api/restore":
            body = self._read_json_body()
            name = body.get("name") if body else None
            if not isinstance(name, str) or not re.fullmatch(r"snapshot-[\w-]+\.json", name):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid backup name"})
                return
            user_key = self._user_key()
            try:
                snap_state = read_user_backup_state(user_key, name)
                if snap_state is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Backup not found"})
                    return
                if not isinstance(snap_state, dict):
                    raise ValueError("Corrupt snapshot")
                ver, updated_at = write_user_store(user_key, snap_state)
                self._send_json(HTTPStatus.OK, {"ok": True, "version": ver, "updatedAt": updated_at, "state": snap_state})
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def _method_blocked(self) -> None:
        self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "Method not allowed"})

    do_PUT = _method_blocked
    do_DELETE = _method_blocked
    do_PATCH = _method_blocked
    do_TRACE = _method_blocked
    do_CONNECT = _method_blocked
    do_OPTIONS = _method_blocked


class _KeepOpenBytesIO(io.BytesIO):
    """Prevent StreamRequestHandler.finish() from closing the buffer before WSGI reads it."""

    def close(self) -> None:
        pass


class _WsgiMockSocket:
    def __init__(self, raw_request: bytes, out_buf: io.BytesIO) -> None:
        self._in = io.BytesIO(raw_request)
        self._out = out_buf

    def makefile(self, mode: str, *args, **kwargs):
        return self._in if "r" in mode else self._out

    def settimeout(self, timeout: float | None) -> None:
        pass

    def sendall(self, data: bytes) -> None:
        self._out.write(data)

    def close(self) -> None:
        pass


class _WsgiMockServer:
    def __init__(self, host: str, port: int) -> None:
        self.server_address = (host, port)


def wsgi_app(environ: dict, start_response):
    """Pure-Python WSGI entrypoint for Vercel CLI / @vercel/python & WSGI servers."""
    method = (environ.get("REQUEST_METHOD") or "GET").upper()
    raw_uri = environ.get("RAW_URI") or environ.get("REQUEST_URI")
    if raw_uri:
        target = raw_uri
    else:
        path_info = environ.get("PATH_INFO") or "/"
        qs = environ.get("QUERY_STRING") or ""
        target = f"{path_info}?{qs}" if qs else path_info

    hdr_lines: list[str] = []
    has_connection = False
    for k, v in environ.items():
        if k.startswith("HTTP_") and isinstance(v, str):
            name = "-".join(part.capitalize() for part in k[5:].split("_"))
            if name.lower() == "connection":
                has_connection = True
                hdr_lines.append("Connection: close")
            else:
                hdr_lines.append(f"{name}: {v}")
    if environ.get("CONTENT_TYPE"):
        hdr_lines.append(f"Content-Type: {environ['CONTENT_TYPE']}")

    body = b""
    try:
        content_len = int(environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        content_len = 0
    if content_len > 0 and environ.get("wsgi.input") is not None:
        body = environ["wsgi.input"].read(min(content_len, 16 * 1024 * 1024))
        hdr_lines.append(f"Content-Length: {len(body)}")
    if not has_connection:
        hdr_lines.append("Connection: close")

    raw_req = (f"{method} {target} HTTP/1.1\r\n" + "\r\n".join(hdr_lines) + "\r\n\r\n").encode("latin-1") + body
    out_buf = _KeepOpenBytesIO()
    sock = _WsgiMockSocket(raw_req, out_buf)
    remote = environ.get("REMOTE_ADDR") or "127.0.0.1"
    try:
        srv_port = int(environ.get("SERVER_PORT") or (443 if IS_VERCEL else 8000))
    except ValueError:
        srv_port = 443
    mock_srv = _WsgiMockServer(environ.get("SERVER_NAME") or "localhost", srv_port)

    GymSyncHandler(sock, (remote, 0), mock_srv)
    raw_resp = out_buf.getvalue()
    io.BytesIO.close(out_buf)

    head_raw, _, resp_body = raw_resp.partition(b"\r\n\r\n")
    head_lines = head_raw.decode("latin-1").split("\r\n")
    status_line = head_lines[0] if head_lines else "HTTP/1.0 200 OK"
    status_text = status_line.split(" ", 1)[1] if " " in status_line else "200 OK"
    resp_headers: list[tuple[str, str]] = []
    for line in head_lines[1:]:
        if ":" in line:
            hk, hv = line.split(":", 1)
            if hk.strip().lower() not in {"server", "date", "connection", "keep-alive", "transfer-encoding"}:
                resp_headers.append((hk.strip(), hv.strip()))
    start_response(status_text, resp_headers)
    return [resp_body]


# Vercel / ASGI-WSGI Framework entrypoint alias
app = wsgi_app


class HardenedThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128
    # Prevent silent port-shadowing on Windows when an older listener is still bound
    allow_reuse_address = sys.platform != "win32"


def main() -> None:
    args = sys.argv[1:]
    local_only = "--local" in args or "--localhost" in args
    pos_args = [a for a in args if not a.startswith("-")]
    port = int(pos_args[0]) if pos_args else int(os.environ.get("PORT", "8000"))
    bind_host = "127.0.0.1" if local_only else os.environ.get("BIND_HOST", "0.0.0.0")
    server = HardenedThreadingHTTPServer((bind_host, port), GymSyncHandler)
    cert_file = os.environ.get("SSL_CERT")
    key_file = os.environ.get("SSL_KEY")
    proto = "http"
    if cert_file and key_file and Path(cert_file).exists() and Path(key_file).exists():
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(certfile=cert_file, keyfile=key_file)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        proto = "https"

    lan_ip = get_lan_ip()
    print(f"Iron Pulse Gym Workout Server (IronPulseWAF/7.0 + Anti-Malware Scanner + SQLite Multi-User Auth + Self-Only CSP + AES-256 Vault) listening on ({proto.upper()}):")
    print(f"  PC:     {proto}://localhost:{port}")
    if bind_host == "0.0.0.0":
        print(f"  Mobile: {proto}://{lan_ip}:{port}  (same Wi-Fi)")
    else:
        print("  Mode:   Loopback-only (127.0.0.1 — no LAN firewall prompt)")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
