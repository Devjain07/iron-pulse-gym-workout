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
from collections import defaultdict, deque
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
DATA_ROOT = Path(os.environ.get("DATA_DIR", str(BASE_DIR))).resolve()
DATA_ROOT.mkdir(parents=True, exist_ok=True)
DATA_FILE = DATA_ROOT / "gym-records.json"
BACKUP_DIR = DATA_ROOT / "backups"
FILE_LOCK = threading.Lock()
MAX_BACKUPS = 10

# --- Application Firewall (WAF) & Rate-Limit Config ---
ACCESS_PIN = os.environ.get("IRONPULSE_PIN", "").strip()
ALLOWED_HOSTS = {
    h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()
}
RATE_LOCK = threading.Lock()
GET_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
POST_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
STRIKE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
BANNED_IPS: dict[str, float] = {}
RATE_WINDOW_SEC = 60.0
STRIKE_WINDOW_SEC = 300.0
BAN_DURATION_SEC = 600.0
MAX_STRIKES = 5
MAX_GET_PER_MIN = 240
MAX_POST_PER_MIN = 45

SERVER_START_MONOTONIC = time.monotonic()
SERVER_STARTED_AT = datetime.now(timezone.utc).isoformat()
TELEMETRY_LOCK = threading.Lock()
TOTAL_REQUESTS = 0
API_REQUESTS = 0
WAF_BLOCKED_COUNT = 0
RATE_LIMITED_COUNT = 0
RECENT_EVENTS: deque[dict] = deque(maxlen=30)


def record_telemetry(kind: str, ip: str, detail: str, is_api: bool = False) -> None:
    global TOTAL_REQUESTS, API_REQUESTS, WAF_BLOCKED_COUNT, RATE_LIMITED_COUNT
    with TELEMETRY_LOCK:
        if kind == "request":
            TOTAL_REQUESTS += 1
            if is_api:
                API_REQUESTS += 1
            return
        if kind in {"waf_block", "auto_ban", "host_block"}:
            WAF_BLOCKED_COUNT += 1
        elif kind == "rate_limit":
            RATE_LIMITED_COUNT += 1
        masked_ip = ip if ip in {"127.0.0.1", "::1"} else f"{ip[:24]}"
        RECENT_EVENTS.appendleft(
            {
                "time": datetime.now(timezone.utc).isoformat(),
                "kind": kind,
                "ip": masked_ip,
                "detail": detail[:120],
            }
        )

BLOCKED_FILES = {
    "server.py",
    "gym-records.json",
    "gym-records.json.tmp",
    "dockerfile",
    "render.yaml",
    "caddyfile",
    "deploy-and-playstore.md",
    "security.md",
}

FORBIDDEN_KEYS = {"__proto__", "constructor", "prototype"}

SUSPICIOUS_PATTERNS = re.compile(
    r"(\.\.|%2e%2e|\\|\x00|%00|<script|<iframe|<svg|javascript:|onerror=|onload=|document\.cookie|union\s+select|benchmark\(|/etc/passwd|wp-login|wp-admin|phpmyadmin|\.env|\.git|\.php$|\.asp$|\.cgi$|\.tmp$)",
    re.IGNORECASE,
)

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data:; "
    "media-src 'self'; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "frame-ancestors 'none'"
)

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/json", ".json")

FAVICON_SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    b'<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    b'<stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#8b5cf6"/>'
    b'</linearGradient></defs>'
    b'<rect width="64" height="64" rx="14" fill="#040812"/>'
    b'<path d="M32 8L53 14v18c0 13-9 21-21 26C20 53 11 45 11 32V14z" fill="#091021" stroke="url(#g)" stroke-width="3"/>'
    b'<path d="M16 32h7l4-10 5 18 5-12 3 4h8" fill="none" stroke="#00f5d4" stroke-width="4" '
    b'stroke-linecap="round" stroke-linejoin="round"/></svg>'
)


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def read_store() -> dict:
    with FILE_LOCK:
        if not DATA_FILE.exists():
            return {"exists": False, "version": 0, "state": None, "updatedAt": None}
        try:
            payload = json.loads(DATA_FILE.read_text(encoding="utf-8"))
            return {
                "exists": True,
                "version": int(payload.get("version") or 1),
                "state": payload.get("state"),
                "updatedAt": payload.get("updatedAt"),
            }
        except (OSError, json.JSONDecodeError):
            return {"exists": False, "version": 0, "state": None, "updatedAt": None}


def _prune_backups() -> None:
    if not BACKUP_DIR.exists():
        return
    files = sorted(BACKUP_DIR.glob("snapshot-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in files[MAX_BACKUPS:]:
        try:
            stale.unlink()
        except OSError:
            pass


def write_store(state_obj: dict) -> tuple[int, str]:
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    tmp_file = BASE_DIR / "gym-records.json.tmp"
    with FILE_LOCK:
        prev_ver = 0
        if DATA_FILE.exists():
            try:
                prev_data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
                prev_ver = int(prev_data.get("version") or 1)
                BACKUP_DIR.mkdir(parents=True, exist_ok=True)
                stamp = now.strftime("%Y%m%d-%H%M%S")
                snap = BACKUP_DIR / f"snapshot-{stamp}-v{prev_ver}.json"
                if not snap.exists():
                    snap.write_text(json.dumps(prev_data, indent=2), encoding="utf-8")
                    _prune_backups()
            except (OSError, json.JSONDecodeError):
                pass

        new_ver = prev_ver + 1
        payload = {"version": new_ver, "updatedAt": now_iso, "state": state_obj}
        tmp_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        tmp_file.replace(DATA_FILE)
    return new_ver, now_iso


def compute_server_analytics(state_obj: dict | None) -> dict:
    if not isinstance(state_obj, dict):
        return {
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
        if log.get("bodyWeight"):
            latest_w = float(log["bodyWeight"])
        total_cal += float(log.get("caloriesBurned") or 0)
        total_cardio += float(log.get("cardioMinutes") or 0)

        for ex in log.get("exercises") or []:
            is_strength = ex.get("type") == "strength"
            for s in ex.get("sets") or []:
                if not s.get("done"):
                    continue
                total_sets += 1
                w = float(s.get("weight") or 0)
                r = int(s.get("reps") or 0)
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
            "Notes",
        ]
    )
    logs = (state_obj or {}).get("logs") or {}
    for date_str in sorted(logs.keys(), reverse=True):
        log = logs[date_str]
        if not isinstance(log, dict):
            continue
        sets_done = 0
        vol_kg = 0.0
        for ex in log.get("exercises") or []:
            for s in ex.get("sets") or []:
                if s.get("done"):
                    sets_done += 1
                    if ex.get("type") == "strength":
                        vol_kg += float(s.get("weight") or 0) * int(s.get("reps") or 0)
        writer.writerow(
            [
                date_str,
                log.get("dayNumber", ""),
                log.get("dayTitle", ""),
                "Yes" if log.get("completed") else "No",
                log.get("bodyWeight") or "",
                log.get("caloriesBurned") or "",
                log.get("cardioMinutes") or "",
                log.get("steps") or "",
                log.get("waterLiters") or "",
                log.get("rpe") or "",
                sets_done,
                round(vol_kg, 1),
                (log.get("notes") or "").replace("\n", " "),
            ]
        )
    return buf.getvalue().encode("utf-8")


class GymSyncHandler(SimpleHTTPRequestHandler):
    server_version = "IronPulseWAF/4.0"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", CSP_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Permitted-Cross-Domain-Policies", "none")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if self.headers.get("X-Forwarded-Proto") == "https" or os.environ.get("SSL_CERT"):
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _client_ip(self) -> str:
        fwd = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return fwd or (self.client_address[0] if self.client_address else "unknown")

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

    def _waf_allows(self, method: str) -> bool:
        ip = self._client_ip()
        is_api = self.path.startswith("/api/")
        record_telemetry("request", ip, f"{method} {self.path}", is_api=is_api)

        if self._is_banned(ip):
            record_telemetry("waf_block", ip, f"banned IP blocked ({method} {self.path})")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "IP temporarily banned by Iron Pulse Firewall (WAF)"})
            return False

        if ALLOWED_HOSTS:
            host_hdr = (self.headers.get("Host") or "").split(":")[0].strip().lower()
            if host_hdr and host_hdr not in ALLOWED_HOSTS:
                record_telemetry("host_block", ip, f"untrusted host: {host_hdr}")
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Untrusted Host header"})
                return False

        if not self._check_rate_limit(method):
            record_telemetry("rate_limit", ip, f"rate limit hit on {method} {self.path}")
            self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "Rate limit exceeded. Slow down."})
            return False

        raw_decoded = unquote(self.path)
        parsed = urlparse(self.path)
        rel_path = unquote(parsed.path).lstrip("/")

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

        # Block direct downloads of backend scripts, database, backups, or server configs
        lower_rel = rel_path.lower()
        if (
            lower_rel in BLOCKED_FILES
            or lower_rel.startswith("backups/")
            or lower_rel.endswith(".py")
            or lower_rel.endswith(".pyc")
        ):
            self._record_strike(ip, f"protected file: {rel_path}")
            record_telemetry("waf_block", ip, f"protected file blocked: {rel_path}")
            print(f"[WAF BLOCKED] Protected file access attempt from {ip}: {rel_path}")
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Protected resource"})
            return False

        return True

    @staticmethod
    def _has_unsafe_json(node: object, depth: int = 0) -> bool:
        if depth > 12:
            return True
        if isinstance(node, dict):
            for k, v in node.items():
                if not isinstance(k, str) or k in FORBIDDEN_KEYS:
                    return True
                if GymSyncHandler._has_unsafe_json(v, depth + 1):
                    return True
        elif isinstance(node, list):
            if len(node) > 1000:
                return True
            for item in node:
                if GymSyncHandler._has_unsafe_json(item, depth + 1):
                    return True
        elif isinstance(node, str) and len(node) > 4000:
            return True
        return False

    def _check_pin(self) -> bool:
        if not ACCESS_PIN:
            return True
        provided = (self.headers.get("X-IronPulse-Pin") or "").strip()
        if not hmac.compare_digest(provided, ACCESS_PIN):
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Valid X-IronPulse-Pin required"})
            return False
        return True

    def _send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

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
        m = re.match(r"bytes=(\d+)-(\d*)", range_hdr.strip())
        if not m:
            return False

        file_size = file_path.stat().st_size
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) else file_size - 1
        end = min(end, file_size - 1)
        if start >= file_size or start > end:
            self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            return True

        chunk_len = end - start + 1
        ctype, _ = mimetypes.guess_type(str(file_path))
        self.send_response(HTTPStatus.PARTIAL_CONTENT)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Content-Length", str(chunk_len))
        self.end_headers()

        try:
            with file_path.open("rb") as fh:
                fh.seek(start)
                remaining = chunk_len
                while remaining > 0:
                    buf = fh.read(min(65536, remaining))
                    if not buf:
                        break
                    self.wfile.write(buf)
                    remaining -= len(buf)
        except (BrokenPipeError, ConnectionResetError):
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
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Content-Length", str(len(FAVICON_SVG)))
            self.end_headers()
            self.wfile.write(FAVICON_SVG)
            return

        if route == "/api/ping":
            port = self.server.server_address[1]
            store = read_store()
            backups = len(list(BACKUP_DIR.glob("snapshot-*.json"))) if BACKUP_DIR.exists() else 0
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "appName": "Iron Pulse Gym Workout",
                    "serverEngine": self.server_version,
                    "lanUrl": f"http://{get_lan_ip()}:{port}",
                    "version": store["version"],
                    "backupCount": backups,
                    "uptimeSec": int(time.monotonic() - SERVER_START_MONOTONIC),
                    "security": {
                        "waf": True,
                        "csp": True,
                        "rateLimit": True,
                        "pinProtected": bool(ACCESS_PIN),
                        "tls": bool(os.environ.get("SSL_CERT") or self.headers.get("X-Forwarded-Proto") == "https"),
                    },
                },
            )
            return

        if route in {"/api/state", "/api/analytics", "/api/backups", "/api/export/csv", "/api/monitor"} and not self._check_pin():
            return

        if route == "/api/monitor":
            port = self.server.server_address[1]
            store = read_store()
            backups = len(list(BACKUP_DIR.glob("snapshot-*.json"))) if BACKUP_DIR.exists() else 0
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
                    "lanUrl": f"http://{get_lan_ip()}:{port}",
                    "version": store["version"],
                    "updatedAt": store.get("updatedAt"),
                    "backupCount": backups,
                    "totalRequests": total_reqs,
                    "apiRequests": api_reqs,
                    "wafBlockedCount": blocked,
                    "rateLimitedCount": rate_limited,
                    "activeBannedIps": active_bans,
                    "security": {
                        "waf": True,
                        "csp": True,
                        "rateLimit": True,
                        "pinProtected": bool(ACCESS_PIN),
                        "tls": bool(os.environ.get("SSL_CERT") or self.headers.get("X-Forwarded-Proto") == "https"),
                    },
                    "analytics": compute_server_analytics(store.get("state")),
                    "recentEvents": events,
                },
            )
            return

        if route == "/api/state":
            self._send_json(HTTPStatus.OK, read_store())
            return

        if route == "/api/analytics":
            store = read_store()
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
            with FILE_LOCK:
                items = []
                if BACKUP_DIR.exists():
                    for p in sorted(BACKUP_DIR.glob("snapshot-*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
                        items.append({"name": p.name, "sizeBytes": p.stat().st_size})
            self._send_json(HTTPStatus.OK, {"ok": True, "backups": items})
            return

        if route == "/api/export/csv":
            store = read_store()
            csv_bytes = build_csv_export(store.get("state"))
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="iron-pulse-gym-workout-records.csv"')
            self.send_header("Content-Length", str(len(csv_bytes)))
            self.end_headers()
            self.wfile.write(csv_bytes)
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
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self) -> None:
        if not self._waf_allows("POST"):
            return
        if not self._check_pin():
            return
        route = urlparse(self.path).path

        if route == "/api/state":
            body = self._read_json_body()
            state_obj = body.get("state") if body else None
            if (
                not isinstance(state_obj, dict)
                or not isinstance(state_obj.get("logs"), dict)
                or len(state_obj["logs"]) > 3660
                or self._has_unsafe_json(state_obj)
            ):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid or unsafe state payload"})
                return
            ver, updated_at = write_store(state_obj)
            self._send_json(HTTPStatus.OK, {"ok": True, "version": ver, "updatedAt": updated_at})
            return

        if route == "/api/restore":
            body = self._read_json_body()
            name = body.get("name") if body else None
            if not isinstance(name, str) or not re.fullmatch(r"snapshot-[\w-]+\.json", name):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid backup name"})
                return
            target = (BACKUP_DIR / name).resolve()
            if not target.exists():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Backup not found"})
                return
            try:
                snap_payload = json.loads(target.read_text(encoding="utf-8"))
                snap_state = snap_payload.get("state")
                if not isinstance(snap_state, dict):
                    raise ValueError("Corrupt snapshot")
                ver, updated_at = write_store(snap_state)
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


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), GymSyncHandler)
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
    print(f"Iron Pulse Gym Workout Server (IronPulseWAF/4.0 + CSP + RateLimit) listening on ({proto.upper()}):")
    print(f"  PC:     {proto}://localhost:{port}")
    print(f"  Mobile: {proto}://{lan_ip}:{port}  (same Wi-Fi)")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
