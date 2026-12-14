"""
IronPulse OS — Pluggable Persistence Layer
Supports:
  1. Upstash Redis / Vercel KV REST API (zero third-party deps via urllib)
  2. PostgreSQL (Neon / Supabase / Vercel Postgres via pg8000)
  3. Local SQLite WAL + JSON files (default self-hosted PC / Docker mode)
  4. Vercel Preview safe no-op mode when no Cloud DB env var is linked yet
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import struct
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

PBKDF2_ITERS = 200_000
SESSION_TTL_SEC = 7 * 24 * 3600
MAX_BACKUPS = 10
USER_LOCKOUT_SEC = 120.0
AVATAR_PALETTE = ("#00f3ff", "#bc13fe", "#10b981", "#f59e0b", "#ff007f", "#38bdf8")


def _pbkdf2_hash(secret_val: str, salt_bytes: bytes | None = None) -> tuple[str, str]:
    salt = salt_bytes or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", secret_val.encode("utf-8"), salt, PBKDF2_ITERS).hex()
    return salt.hex(), digest


def _pbkdf2_verify(secret_val: str, salt_hex: str, expected_hash: str) -> bool:
    if not salt_hex or not expected_hash:
        return False
    try:
        salt = bytes.fromhex(salt_hex)
    except ValueError:
        return False
    _, cand = _pbkdf2_hash(secret_val, salt)
    return hmac.compare_digest(cand, expected_hash)


def _normalize_recovery_code(code: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (code or "").upper())


def generate_recovery_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    chars = "".join(secrets.choice(alphabet) for _ in range(12))
    return f"IPGW-{chars[0:4]}-{chars[4:8]}-{chars[8:12]}"


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def verify_totp_code(secret_b32: str, code: str, window: int = 1) -> bool:
    clean_code = re.sub(r"\s+", "", str(code or ""))
    if not secret_b32 or not re.fullmatch(r"\d{6}", clean_code):
        return False
    padded = secret_b32.strip().upper() + "=" * ((8 - len(secret_b32.strip()) % 8) % 8)
    try:
        key = base64.b32decode(padded, casefold=True)
    except Exception:
        return False
    step_now = int(time.time() // 30)
    for offset in range(-window, window + 1):
        msg = struct.pack(">Q", step_now + offset)
        digest = hmac.new(key, msg, hashlib.sha1).digest()
        pos = digest[-1] & 0x0F
        binary = struct.unpack(">I", digest[pos : pos + 4])[0] & 0x7FFFFFFF
        cand = f"{binary % 1_000_000:06d}"
        if hmac.compare_digest(cand, clean_code):
            return True
    return False


def validate_secret_for_mode(secret: str, mode: str = "pin") -> str:
    clean_mode = "passphrase" if mode == "passphrase" else "pin"
    if clean_mode == "pin":
        if not re.fullmatch(r"\d{4,12}", secret):
            raise ValueError("Password must be 4-12 digits (numbers only, no letters or symbols)")
        return "pin"
    if not (8 <= len(secret) <= 64) or secret != secret.strip():
        raise ValueError("Pro Passphrase must be 8-64 characters without leading/trailing spaces")
    classes = sum(
        [
            bool(re.search(r"[a-z]", secret)),
            bool(re.search(r"[A-Z]", secret)),
            bool(re.search(r"\d", secret)),
            bool(re.search(r"[^a-zA-Z0-9\s]", secret)),
        ]
    )
    if classes < 2 or not re.search(r"[a-zA-Z]", secret):
        raise ValueError("Pro Passphrase must include letters and at least one number or symbol")
    return "passphrase"


def _format_user_dict(rec: dict) -> dict:
    uid = int(rec["id"])
    return {
        "id": uid,
        "username": rec["username"],
        "displayName": rec.get("displayName") or rec.get("display_name") or rec["username"],
        "role": rec.get("role") or ("admin" if uid == 1 else "athlete"),
        "has2fa": bool(rec.get("totp_secret")),
        "hasRecoveryKey": bool(rec.get("recovery_hash")),
        "avatarColor": rec.get("avatar_color") or rec.get("avatarColor") or "#00f3ff",
        "pwMode": rec.get("pw_mode") if rec.get("pw_mode") in {"pin", "passphrase"} else "pin",
        "lastLoginAt": rec.get("last_login_at") or rec.get("lastLoginAt") or "",
    }


def _compute_security_score(uinfo: dict, backup_count: int) -> int:
    score = 25
    score += 20 if uinfo.get("pwMode") == "passphrase" else 12
    if uinfo.get("has2fa"):
        score += 30
    if uinfo.get("hasRecoveryKey"):
        score += 15
    if backup_count > 0:
        score += 10
    return min(100, score)


class UpstashKvBackend:
    """Persistent Vercel Cloud storage using Upstash Redis / Vercel KV REST API (stdlib only)."""

    mode_name = "upstash-kv"
    cloud_connected = True

    def __init__(self, rest_url: str, rest_token: str) -> None:
        self.url = rest_url.rstrip("/")
        self.token = rest_token
        self._lock = threading.RLock()

    def _cmd(self, *args: object) -> object:
        data = json.dumps(list(args)).encode("utf-8")
        req = urllib.request.Request(
            self.url,
            data=data,
            method="POST",
            headers={
                "Authorization": f"Bearer {self.token}",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        if isinstance(payload, dict) and payload.get("error"):
            raise RuntimeError(str(payload["error"]))
        return payload.get("result") if isinstance(payload, dict) else None

    def _get_json(self, key: str, default: object = None) -> object:
        raw = self._cmd("GET", key)
        if not raw:
            return default
        try:
            return json.loads(str(raw))
        except json.JSONDecodeError:
            return default

    def _set_json(self, key: str, obj: object, ex_sec: int | None = None) -> None:
        raw = json.dumps(obj)
        if ex_sec and ex_sec > 0:
            self._cmd("SET", key, raw, "EX", int(ex_sec))
        else:
            self._cmd("SET", key, raw)

    def _get_user_by_id(self, user_id: int) -> dict | None:
        res = self._get_json(f"ip:user:{user_id}")
        return res if isinstance(res, dict) else None

    def _get_user_by_name(self, username: str) -> dict | None:
        uid = self._cmd("GET", f"ip:uname:{username}")
        if not uid:
            return None
        return self._get_user_by_id(int(uid))

    def _save_user(self, rec: dict) -> None:
        self._set_json(f"ip:user:{int(rec['id'])}", rec)

    def persist_waf_event(self, ts: str, kind: str, masked_ip: str, detail: str) -> None:
        try:
            with self._lock:
                events = self._get_json("ip:waf_events", [])
                if not isinstance(events, list):
                    events = []
                events.insert(0, {"time": ts, "kind": kind, "ip": masked_ip, "detail": detail[:120]})
                self._set_json("ip:waf_events", events[:80])
        except Exception:
            pass

    def load_waf_events(self, limit: int = 30) -> list[dict]:
        try:
            events = self._get_json("ip:waf_events", [])
            return events[:limit] if isinstance(events, list) else []
        except Exception:
            return []

    def record_user_audit(self, user_id: int | None, username: str, event_type: str, ip: str, detail: str) -> None:
        clean_u = (username or "unknown").strip().lower()[:32]
        now_iso = datetime.now(timezone.utc).isoformat()
        try:
            with self._lock:
                key = f"ip:audit:{clean_u}"
                logs = self._get_json(key, [])
                if not isinstance(logs, list):
                    logs = []
                logs.insert(
                    0,
                    {
                        "eventType": event_type[:32],
                        "ip": (ip or "unknown")[:48],
                        "detail": detail[:160],
                        "createdAt": now_iso,
                    },
                )
                self._set_json(key, logs[:40])
        except Exception:
            pass

    def get_user_count(self) -> int:
        ids = self._get_json("ip:user_ids", [])
        return len(ids) if isinstance(ids, list) else 0

    def list_registered_users(self) -> list[dict]:
        ids = self._get_json("ip:user_ids", [])
        if not isinstance(ids, list):
            return []
        out = []
        for uid in ids[:50]:
            rec = self._get_user_by_id(int(uid))
            if rec:
                out.append(_format_user_dict(rec))
        return out

    def register_user(
        self, username: str, display_name: str, password: str, client_ip: str = "", pw_mode: str = "pin"
    ) -> tuple[dict, str]:
        clean_u = username.strip().lower()
        if not re.fullmatch(r"[a-z0-9_.-]{3,32}", clean_u):
            raise ValueError("Username must be 3-32 chars (letters, numbers, _, ., -)")
        validated_mode = validate_secret_for_mode(password, pw_mode)
        disp = (display_name or clean_u).strip()[:48] or clean_u
        salt_hex, pw_hash = _pbkdf2_hash(password)
        recovery_plain = generate_recovery_code()
        rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(recovery_plain))
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            if self._cmd("GET", f"ip:uname:{clean_u}"):
                raise ValueError("Username already exists")
            user_id = int(self._cmd("INCR", "ip:user_seq") or 1)
            ids = self._get_json("ip:user_ids", [])
            if not isinstance(ids, list):
                ids = []
            role = "admin" if len(ids) == 0 else "athlete"
            avatar_color = AVATAR_PALETTE[len(ids) % len(AVATAR_PALETTE)]
            rec = {
                "id": user_id,
                "username": clean_u,
                "display_name": disp,
                "pw_salt": salt_hex,
                "pw_hash": pw_hash,
                "created_at": now_iso,
                "role": role,
                "totp_secret": "",
                "recovery_salt": rec_salt,
                "recovery_hash": rec_hash,
                "failed_attempts": 0,
                "locked_until": 0.0,
                "last_login_at": now_iso,
                "last_login_ip": client_ip[:48],
                "avatar_color": avatar_color,
                "pw_mode": validated_mode,
            }
            self._cmd("SET", f"ip:uname:{clean_u}", str(user_id))
            self._save_user(rec)
            ids.append(user_id)
            self._set_json("ip:user_ids", ids)
        self.record_user_audit(
            user_id, clean_u, "register", client_ip, f"Created account ({role}, {validated_mode}) with Recovery Key"
        )
        return _format_user_dict(rec), recovery_plain

    def verify_user_credentials(self, username: str, password: str, totp_code: str = "") -> tuple[dict | None, str]:
        clean_u = username.strip().lower()
        if not isinstance(password, str) or not (4 <= len(password) <= 64):
            return None, "invalid"
        row = self._get_user_by_name(clean_u)
        if not row:
            return None, "invalid"
        if float(row.get("locked_until") or 0) > time.time():
            return None, "locked"
        if not _pbkdf2_verify(password, row["pw_salt"], row["pw_hash"]):
            return None, "invalid"
        totp_secret = (row.get("totp_secret") or "").strip()
        if totp_secret:
            if not totp_code:
                return _format_user_dict(row), "needs_2fa"
            if not verify_totp_code(totp_secret, totp_code):
                return None, "bad_2fa"
        return _format_user_dict(row), "ok"

    def change_user_password(
        self, user_id: int, current_password: str, new_password: str, new_mode: str | None = None
    ) -> str:
        with self._lock:
            row = self._get_user_by_id(user_id)
            if not row:
                raise PermissionError("User account not found")
            if not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                raise PermissionError("Current passcode / passphrase is incorrect")
            target_mode = validate_secret_for_mode(new_password, new_mode or row.get("pw_mode") or "pin")
            new_salt, new_hash = _pbkdf2_hash(new_password)
            row["pw_salt"] = new_salt
            row["pw_hash"] = new_hash
            row["pw_mode"] = target_mode
            row["failed_attempts"] = 0
            row["locked_until"] = 0.0
            self._save_user(row)
            self._clear_all_user_sessions(user_id)
            return target_mode

    def enable_user_totp(self, user_id: int, secret_b32: str, totp_code: str) -> None:
        clean_secret = re.sub(r"\s+", "", (secret_b32 or "").upper())
        if not re.fullmatch(r"[A-Z2-7]{16,64}", clean_secret):
            raise ValueError("Invalid authenticator secret format")
        if not verify_totp_code(clean_secret, totp_code):
            raise PermissionError("6-digit authenticator code does not match — verify your device time and try again")
        with self._lock:
            row = self._get_user_by_id(user_id)
            if not row:
                raise PermissionError("User account not found")
            row["totp_secret"] = clean_secret
            self._save_user(row)

    def disable_user_totp(self, user_id: int, current_password: str, totp_code: str = "") -> None:
        with self._lock:
            row = self._get_user_by_id(user_id)
            if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                raise PermissionError("Current passcode / passphrase is incorrect")
            secret = (row.get("totp_secret") or "").strip()
            if secret and totp_code and not verify_totp_code(secret, totp_code):
                raise PermissionError("Invalid 6-digit authenticator code")
            row["totp_secret"] = ""
            self._save_user(row)

    def regenerate_user_recovery_key(self, user_id: int, current_password: str) -> str:
        with self._lock:
            row = self._get_user_by_id(user_id)
            if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                raise PermissionError("Current passcode / passphrase is incorrect")
            plain = generate_recovery_code()
            rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(plain))
            row["recovery_salt"] = rec_salt
            row["recovery_hash"] = rec_hash
            self._save_user(row)
            return plain

    def recover_user_account(
        self, username: str, recovery_code: str, new_password: str, new_mode: str | None = None
    ) -> tuple[dict, str]:
        clean_u = (username or "").strip().lower()
        norm_rec = _normalize_recovery_code(recovery_code)
        if len(norm_rec) < 8:
            raise PermissionError("Invalid recovery key format")
        with self._lock:
            row = self._get_user_by_name(clean_u)
            if not row or not _pbkdf2_verify(norm_rec, row.get("recovery_salt", ""), row.get("recovery_hash", "")):
                raise PermissionError("Username or recovery key is invalid")
            target_mode = validate_secret_for_mode(new_password, new_mode or row.get("pw_mode") or "pin")
            pw_salt, pw_hash = _pbkdf2_hash(new_password)
            next_recovery = generate_recovery_code()
            next_rec_salt, next_rec_hash = _pbkdf2_hash(_normalize_recovery_code(next_recovery))
            row["pw_salt"] = pw_salt
            row["pw_hash"] = pw_hash
            row["pw_mode"] = target_mode
            row["recovery_salt"] = next_rec_salt
            row["recovery_hash"] = next_rec_hash
            row["failed_attempts"] = 0
            row["locked_until"] = 0.0
            self._save_user(row)
            self._clear_all_user_sessions(int(row["id"]))
            return _format_user_dict(row), next_recovery

    def _clear_all_user_sessions(self, user_id: int) -> None:
        slist = self._get_json(f"ip:user_sessions:{user_id}", [])
        if isinstance(slist, list):
            for s in slist:
                th = s.get("token_hash")
                if th:
                    self._cmd("DEL", f"ip:sess:{th}")
        self._set_json(f"ip:user_sessions:{user_id}", [])

    def create_user_session(self, user_id: int, ip_addr: str = "", user_agent: str = "") -> str:
        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        session_id = secrets.token_hex(6)
        now = time.time()
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_ua = re.sub(r"[\x00-\x1f<>]", "", (user_agent or "Browser"))[:80]
        clean_ip = (ip_addr or "unknown")[:48]
        with self._lock:
            self._set_json(
                f"ip:sess:{token_hash}",
                {
                    "token_hash": token_hash,
                    "user_id": user_id,
                    "expires_at": now + SESSION_TTL_SEC,
                    "created_at": now_iso,
                    "session_id": session_id,
                    "ip_addr": clean_ip,
                    "user_agent": clean_ua,
                    "last_seen_at": now_iso,
                },
                ex_sec=SESSION_TTL_SEC,
            )
            slist = self._get_json(f"ip:user_sessions:{user_id}", [])
            if not isinstance(slist, list):
                slist = []
            slist = [s for s in slist if float(s.get("expires_at") or 0) > now][:9]
            slist.insert(
                0,
                {
                    "token_hash": token_hash,
                    "session_id": session_id,
                    "ip_addr": clean_ip,
                    "user_agent": clean_ua,
                    "created_at": now_iso,
                    "last_seen_at": now_iso,
                    "expires_at": now + SESSION_TTL_SEC,
                },
            )
            self._set_json(f"ip:user_sessions:{user_id}", slist)
            row = self._get_user_by_id(user_id)
            if row:
                row["failed_attempts"] = 0
                row["locked_until"] = 0.0
                row["last_login_at"] = now_iso
                row["last_login_ip"] = clean_ip
                self._save_user(row)
        return raw_token

    def lookup_user_session(self, raw_token: str | None) -> dict | None:
        if not raw_token:
            return None
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        s = self._get_json(f"ip:sess:{token_hash}")
        if not isinstance(s, dict):
            return None
        if float(s.get("expires_at") or 0) < time.time():
            self._cmd("DEL", f"ip:sess:{token_hash}")
            return None
        row = self._get_user_by_id(int(s["user_id"]))
        if not row:
            return None
        user = _format_user_dict(row)
        user["sessionId"] = s.get("session_id") or ""
        return user

    def delete_user_session(self, raw_token: str | None) -> None:
        if not raw_token:
            return
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        s = self._get_json(f"ip:sess:{token_hash}")
        self._cmd("DEL", f"ip:sess:{token_hash}")
        if isinstance(s, dict) and s.get("user_id"):
            uid = int(s["user_id"])
            slist = self._get_json(f"ip:user_sessions:{uid}", [])
            if isinstance(slist, list):
                slist = [x for x in slist if x.get("token_hash") != token_hash]
                self._set_json(f"ip:user_sessions:{uid}", slist)

    def revoke_user_sessions(self, user_id: int, target_session_id: str, current_session_id: str) -> int:
        with self._lock:
            slist = self._get_json(f"ip:user_sessions:{user_id}", [])
            if not isinstance(slist, list):
                return 0
            keep = []
            revoked = 0
            for s in slist:
                sid = s.get("session_id") or ""
                should_del = (sid != current_session_id) and (
                    target_session_id == "all_others" or sid == target_session_id
                )
                if should_del:
                    th = s.get("token_hash")
                    if th:
                        self._cmd("DEL", f"ip:sess:{th}")
                    revoked += 1
                else:
                    keep.append(s)
            self._set_json(f"ip:user_sessions:{user_id}", keep)
            return revoked

    def get_user_security_overview(self, user_id: int, current_session_id: str, user_key: str) -> dict:
        row = self._get_user_by_id(user_id)
        if not row:
            return {}
        backups = self.list_user_backups(user_key)
        slist = self._get_json(f"ip:user_sessions:{user_id}", [])
        if not isinstance(slist, list):
            slist = []
        now = time.time()
        sessions = [
            {
                "sessionId": s.get("session_id") or "",
                "ip": s.get("ip_addr") or "cloud",
                "userAgent": s.get("user_agent") or "Browser",
                "createdAt": s.get("created_at") or "",
                "lastSeenAt": s.get("last_seen_at") or s.get("created_at") or "",
                "isCurrent": bool(current_session_id and s.get("session_id") == current_session_id),
            }
            for s in slist
            if float(s.get("expires_at") or 0) > now
        ]
        audits = self._get_json(f"ip:audit:{row['username']}", [])
        if not isinstance(audits, list):
            audits = []
        uinfo = _format_user_dict(row)
        managed = []
        if uinfo["role"] == "admin":
            for mr in self.list_registered_users():
                full_r = self._get_user_by_id(mr["id"]) or {}
                item = dict(mr)
                item["failedAttempts"] = int(full_r.get("failed_attempts") or 0)
                item["isLocked"] = bool(float(full_r.get("locked_until") or 0) > now)
                managed.append(item)
        return {
            "user": uinfo,
            "securityScore": _compute_security_score(uinfo, len(backups)),
            "lastLoginIp": row.get("last_login_ip") or "",
            "pbkdf2Iters": PBKDF2_ITERS,
            "sessionTtlDays": int(SESSION_TTL_SEC // 86400),
            "backupCount": len(backups),
            "sessions": sessions[:12],
            "recentAudit": audits[:15],
            "managedUsers": managed,
        }

    def record_user_auth_fail(self, username: str, lock_until_wall: float | None) -> None:
        clean_u = (username or "").strip().lower()
        row = self._get_user_by_name(clean_u)
        if row:
            row["failed_attempts"] = int(row.get("failed_attempts") or 0) + 1
            if lock_until_wall:
                row["locked_until"] = lock_until_wall
            self._save_user(row)

    def reset_user_fails(self, username: str) -> None:
        clean_u = (username or "").strip().lower()
        row = self._get_user_by_name(clean_u)
        if row:
            row["failed_attempts"] = 0
            row["locked_until"] = 0.0
            self._save_user(row)

    def admin_unlock_target_user(self, target_username: str) -> bool:
        clean_u = (target_username or "").strip().lower()
        row = self._get_user_by_name(clean_u)
        if not row:
            return False
        row["failed_attempts"] = 0
        row["locked_until"] = 0.0
        self._save_user(row)
        return True

    def read_user_store(self, user_key: str) -> dict:
        data = self._get_json(f"ip:state:{user_key}")
        if not isinstance(data, dict) or data.get("state") is None:
            return {"exists": False, "version": 0, "state": None, "updatedAt": None}
        return {
            "exists": True,
            "version": int(data.get("version") or 1),
            "updatedAt": data.get("updatedAt"),
            "state": data.get("state"),
        }

    def write_user_store(self, user_key: str, state_obj: dict) -> tuple[int, str]:
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        with self._lock:
            prev = self._get_json(f"ip:state:{user_key}")
            prev_ver = 0
            if isinstance(prev, dict) and prev.get("state") is not None:
                prev_ver = int(prev.get("version") or 1)
                stamp = now.strftime("%Y%m%d-%H%M%S")
                snap_name = f"snapshot-{stamp}-v{prev_ver}.json"
                snap_payload_str = json.dumps(
                    {"version": prev_ver, "updatedAt": prev.get("updatedAt"), "state": prev.get("state")},
                    indent=2,
                )
                snaps = self._get_json(f"ip:backups:{user_key}", [])
                if not isinstance(snaps, list):
                    snaps = []
                snaps.insert(
                    0,
                    {
                        "name": snap_name,
                        "sizeBytes": len(snap_payload_str.encode("utf-8")),
                        "payload": prev,
                    },
                )
                self._set_json(f"ip:backups:{user_key}", snaps[:MAX_BACKUPS])
            new_ver = prev_ver + 1
            self._set_json(f"ip:state:{user_key}", {"version": new_ver, "updatedAt": now_iso, "state": state_obj})
            return new_ver, now_iso

    def list_user_backups(self, user_key: str) -> list[dict]:
        snaps = self._get_json(f"ip:backups:{user_key}", [])
        if not isinstance(snaps, list):
            return []
        return [{"name": s["name"], "sizeBytes": int(s.get("sizeBytes") or 0)} for s in snaps if isinstance(s, dict)]

    def read_user_backup_state(self, user_key: str, snap_name: str) -> dict | None:
        snaps = self._get_json(f"ip:backups:{user_key}", [])
        if not isinstance(snaps, list):
            return None
        for s in snaps:
            if isinstance(s, dict) and s.get("name") == snap_name:
                payload = s.get("payload")
                return payload.get("state") if isinstance(payload, dict) else None
        return None


class PostgresBackend:
    """Persistent cloud PostgreSQL backend (Neon / Supabase / Vercel Postgres via pg8000)."""

    mode_name = "postgres"
    cloud_connected = True

    def __init__(self, dsn: str, driver_mod: object) -> None:
        self.dsn = dsn
        self._driver = driver_mod
        self._lock = threading.RLock()
        self._init_schema()

    def _conn(self):
        if getattr(self._driver, "__name__", "") == "pg8000":
            from urllib.parse import unquote, urlparse
            import ssl as _ssl
            u = urlparse(self.dsn)
            need_ssl = "sslmode=disable" not in self.dsn and (
                "sslmode=require" in self.dsn
                or "sslmode=verify" in self.dsn
                or bool(os.environ.get("VERCEL"))
            )
            ctx = _ssl.create_default_context() if need_ssl else None
            kwargs = {
                "user": unquote(u.username or "postgres"),
                "password": unquote(u.password or ""),
                "host": u.hostname or "localhost",
                "port": int(u.port or 5432),
                "database": (u.path or "/postgres").lstrip("/") or "postgres",
            }
            if ctx is not None:
                kwargs["ssl_context"] = ctx
            return self._driver.connect(**kwargs)  # type: ignore[attr-defined]
        return self._driver.connect(self.dsn)  # type: ignore[attr-defined]

    def _init_schema(self) -> None:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                for stmt in (
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id SERIAL PRIMARY KEY,
                        username TEXT UNIQUE NOT NULL,
                        display_name TEXT NOT NULL,
                        pw_salt TEXT NOT NULL,
                        pw_hash TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        role TEXT NOT NULL DEFAULT 'athlete',
                        totp_secret TEXT NOT NULL DEFAULT '',
                        recovery_salt TEXT NOT NULL DEFAULT '',
                        recovery_hash TEXT NOT NULL DEFAULT '',
                        failed_attempts INTEGER NOT NULL DEFAULT 0,
                        locked_until DOUBLE PRECISION NOT NULL DEFAULT 0,
                        last_login_at TEXT NOT NULL DEFAULT '',
                        last_login_ip TEXT NOT NULL DEFAULT '',
                        avatar_color TEXT NOT NULL DEFAULT '#00f3ff',
                        pw_mode TEXT NOT NULL DEFAULT 'pin'
                    )
                    """,
                    """
                    CREATE TABLE IF NOT EXISTS sessions (
                        token_hash TEXT PRIMARY KEY,
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        expires_at DOUBLE PRECISION NOT NULL,
                        created_at TEXT NOT NULL,
                        session_id TEXT NOT NULL DEFAULT '',
                        ip_addr TEXT NOT NULL DEFAULT '',
                        user_agent TEXT NOT NULL DEFAULT '',
                        last_seen_at TEXT NOT NULL DEFAULT ''
                    )
                    """,
                    """
                    CREATE TABLE IF NOT EXISTS user_states (
                        user_key TEXT PRIMARY KEY,
                        version INTEGER NOT NULL,
                        updated_at TEXT NOT NULL,
                        state_json TEXT NOT NULL
                    )
                    """,
                    """
                    CREATE TABLE IF NOT EXISTS user_backups (
                        id SERIAL PRIMARY KEY,
                        user_key TEXT NOT NULL,
                        name TEXT NOT NULL,
                        size_bytes INTEGER NOT NULL,
                        payload_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    )
                    """,
                    """
                    CREATE TABLE IF NOT EXISTS waf_events (
                        id SERIAL PRIMARY KEY,
                        created_at TEXT NOT NULL,
                        kind TEXT NOT NULL,
                        ip TEXT NOT NULL,
                        detail TEXT NOT NULL
                    )
                    """,
                    """
                    CREATE TABLE IF NOT EXISTS auth_audit_logs (
                        id SERIAL PRIMARY KEY,
                        user_id INTEGER,
                        username TEXT NOT NULL,
                        event_type TEXT NOT NULL,
                        ip TEXT NOT NULL,
                        detail TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    )
                    """,
                ):
                    cur.execute(stmt)
                conn.commit()
            finally:
                conn.close()

    @staticmethod
    def _row_dict(cur, row) -> dict | None:
        if not row:
            return None
        cols = [d[0] for d in cur.description]
        return dict(zip(cols, row))

    def persist_waf_event(self, ts: str, kind: str, masked_ip: str, detail: str) -> None:
        try:
            with self._lock:
                conn = self._conn()
                try:
                    cur = conn.cursor()
                    cur.execute(
                        "INSERT INTO waf_events (created_at, kind, ip, detail) VALUES (%s, %s, %s, %s)",
                        (ts, kind, masked_ip, detail[:120]),
                    )
                    conn.commit()
                finally:
                    conn.close()
        except Exception:
            pass

    def load_waf_events(self, limit: int = 30) -> list[dict]:
        try:
            with self._lock:
                conn = self._conn()
                try:
                    cur = conn.cursor()
                    cur.execute("SELECT created_at, kind, ip, detail FROM waf_events ORDER BY id DESC LIMIT %s", (limit,))
                    return [{"time": r[0], "kind": r[1], "ip": r[2], "detail": r[3]} for r in cur.fetchall()]
                finally:
                    conn.close()
        except Exception:
            return []

    def record_user_audit(self, user_id: int | None, username: str, event_type: str, ip: str, detail: str) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_u = (username or "unknown").strip().lower()[:32]
        try:
            with self._lock:
                conn = self._conn()
                try:
                    cur = conn.cursor()
                    cur.execute(
                        "INSERT INTO auth_audit_logs (user_id, username, event_type, ip, detail, created_at) VALUES (%s, %s, %s, %s, %s, %s)",
                        (user_id, clean_u, event_type[:32], (ip or "unknown")[:48], detail[:160], now_iso),
                    )
                    conn.commit()
                finally:
                    conn.close()
        except Exception:
            pass

    def get_user_count(self) -> int:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT COUNT(*) FROM users")
                r = cur.fetchone()
                return int(r[0]) if r else 0
            finally:
                conn.close()

    def list_registered_users(self) -> list[dict]:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    "SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, last_login_at FROM users ORDER BY id ASC LIMIT 50"
                )
                cols = [d[0] for d in cur.description]
                return [_format_user_dict(dict(zip(cols, r))) for r in cur.fetchall()]
            finally:
                conn.close()

    def register_user(
        self, username: str, display_name: str, password: str, client_ip: str = "", pw_mode: str = "pin"
    ) -> tuple[dict, str]:
        clean_u = username.strip().lower()
        if not re.fullmatch(r"[a-z0-9_.-]{3,32}", clean_u):
            raise ValueError("Username must be 3-32 chars (letters, numbers, _, ., -)")
        validated_mode = validate_secret_for_mode(password, pw_mode)
        disp = (display_name or clean_u).strip()[:48] or clean_u
        salt_hex, pw_hash = _pbkdf2_hash(password)
        recovery_plain = generate_recovery_code()
        rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(recovery_plain))
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT COUNT(*) FROM users")
                existing_cnt = int(cur.fetchone()[0])
                role = "admin" if existing_cnt == 0 else "athlete"
                avatar_color = AVATAR_PALETTE[existing_cnt % len(AVATAR_PALETTE)]
                try:
                    cur.execute(
                        """
                        INSERT INTO users (
                            username, display_name, pw_salt, pw_hash, created_at,
                            role, recovery_salt, recovery_hash, avatar_color, pw_mode, last_login_at, last_login_ip
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        RETURNING id
                        """,
                        (
                            clean_u, disp, salt_hex, pw_hash, now_iso,
                            role, rec_salt, rec_hash, avatar_color, validated_mode, now_iso, client_ip[:48],
                        ),
                    )
                    user_id = int(cur.fetchone()[0])
                    conn.commit()
                except Exception as exc:
                    conn.rollback()
                    if "unique" in str(exc).lower() or "duplicate" in str(exc).lower():
                        raise ValueError("Username already exists") from exc
                    raise
            finally:
                conn.close()
        self.record_user_audit(
            user_id, clean_u, "register", client_ip, f"Created account ({role}, {validated_mode}) with Recovery Key"
        )
        return (
            {
                "id": user_id,
                "username": clean_u,
                "displayName": disp,
                "role": role,
                "has2fa": False,
                "hasRecoveryKey": True,
                "avatarColor": avatar_color,
                "pwMode": validated_mode,
                "lastLoginAt": now_iso,
            },
            recovery_plain,
        )

    def verify_user_credentials(self, username: str, password: str, totp_code: str = "") -> tuple[dict | None, str]:
        clean_u = username.strip().lower()
        if not isinstance(password, str) or not (4 <= len(password) <= 64):
            return None, "invalid"
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    "SELECT id, username, display_name, pw_salt, pw_hash, role, totp_secret, recovery_hash, avatar_color, pw_mode, last_login_at, locked_until FROM users WHERE username = %s",
                    (clean_u,),
                )
                row = self._row_dict(cur, cur.fetchone())
                if not row:
                    return None, "invalid"
                if float(row.get("locked_until") or 0) > time.time():
                    return None, "locked"
                if not _pbkdf2_verify(password, row["pw_salt"], row["pw_hash"]):
                    return None, "invalid"
                totp_secret = (row.get("totp_secret") or "").strip()
                if totp_secret:
                    if not totp_code:
                        return _format_user_dict(row), "needs_2fa"
                    if not verify_totp_code(totp_secret, totp_code):
                        return None, "bad_2fa"
                return _format_user_dict(row), "ok"
            finally:
                conn.close()

    def change_user_password(
        self, user_id: int, current_password: str, new_password: str, new_mode: str | None = None
    ) -> str:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT pw_salt, pw_hash, pw_mode FROM users WHERE id = %s", (user_id,))
                row = self._row_dict(cur, cur.fetchone())
                if not row:
                    raise PermissionError("User account not found")
                if not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                target_mode = validate_secret_for_mode(new_password, new_mode or row.get("pw_mode") or "pin")
                new_salt, new_hash = _pbkdf2_hash(new_password)
                cur.execute(
                    "UPDATE users SET pw_salt = %s, pw_hash = %s, pw_mode = %s, failed_attempts = 0, locked_until = 0 WHERE id = %s",
                    (new_salt, new_hash, target_mode, user_id),
                )
                cur.execute("DELETE FROM sessions WHERE user_id = %s", (user_id,))
                conn.commit()
                return target_mode
            finally:
                conn.close()

    def enable_user_totp(self, user_id: int, secret_b32: str, totp_code: str) -> None:
        clean_secret = re.sub(r"\s+", "", (secret_b32 or "").upper())
        if not re.fullmatch(r"[A-Z2-7]{16,64}", clean_secret):
            raise ValueError("Invalid authenticator secret format")
        if not verify_totp_code(clean_secret, totp_code):
            raise PermissionError("6-digit authenticator code does not match — verify your device time and try again")
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("UPDATE users SET totp_secret = %s WHERE id = %s", (clean_secret, user_id))
                conn.commit()
            finally:
                conn.close()

    def disable_user_totp(self, user_id: int, current_password: str, totp_code: str = "") -> None:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT pw_salt, pw_hash, totp_secret FROM users WHERE id = %s", (user_id,))
                row = self._row_dict(cur, cur.fetchone())
                if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                secret = (row.get("totp_secret") or "").strip()
                if secret and totp_code and not verify_totp_code(secret, totp_code):
                    raise PermissionError("Invalid 6-digit authenticator code")
                cur.execute("UPDATE users SET totp_secret = '' WHERE id = %s", (user_id,))
                conn.commit()
            finally:
                conn.close()

    def regenerate_user_recovery_key(self, user_id: int, current_password: str) -> str:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT pw_salt, pw_hash FROM users WHERE id = %s", (user_id,))
                row = self._row_dict(cur, cur.fetchone())
                if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                plain = generate_recovery_code()
                rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(plain))
                cur.execute(
                    "UPDATE users SET recovery_salt = %s, recovery_hash = %s WHERE id = %s",
                    (rec_salt, rec_hash, user_id),
                )
                conn.commit()
                return plain
            finally:
                conn.close()

    def recover_user_account(
        self, username: str, recovery_code: str, new_password: str, new_mode: str | None = None
    ) -> tuple[dict, str]:
        clean_u = (username or "").strip().lower()
        norm_rec = _normalize_recovery_code(recovery_code)
        if len(norm_rec) < 8:
            raise PermissionError("Invalid recovery key format")
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    "SELECT id, username, display_name, role, totp_secret, recovery_salt, recovery_hash, avatar_color, pw_mode, last_login_at FROM users WHERE username = %s",
                    (clean_u,),
                )
                row = self._row_dict(cur, cur.fetchone())
                if not row or not _pbkdf2_verify(norm_rec, row["recovery_salt"], row["recovery_hash"]):
                    raise PermissionError("Username or recovery key is invalid")
                target_mode = validate_secret_for_mode(new_password, new_mode or row.get("pw_mode") or "pin")
                pw_salt, pw_hash = _pbkdf2_hash(new_password)
                next_recovery = generate_recovery_code()
                next_rec_salt, next_rec_hash = _pbkdf2_hash(_normalize_recovery_code(next_recovery))
                cur.execute(
                    "UPDATE users SET pw_salt=%s, pw_hash=%s, pw_mode=%s, recovery_salt=%s, recovery_hash=%s, failed_attempts=0, locked_until=0 WHERE id=%s",
                    (pw_salt, pw_hash, target_mode, next_rec_salt, next_rec_hash, int(row["id"])),
                )
                cur.execute("DELETE FROM sessions WHERE user_id = %s", (int(row["id"]),))
                conn.commit()
                uinfo = _format_user_dict(row)
                uinfo["pwMode"] = target_mode
                return uinfo, next_recovery
            finally:
                conn.close()

    def create_user_session(self, user_id: int, ip_addr: str = "", user_agent: str = "") -> str:
        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        session_id = secrets.token_hex(6)
        now = time.time()
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_ua = re.sub(r"[\x00-\x1f<>]", "", (user_agent or "Browser"))[:80]
        clean_ip = (ip_addr or "unknown")[:48]
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("DELETE FROM sessions WHERE expires_at < %s", (now,))
                cur.execute(
                    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at, session_id, ip_addr, user_agent, last_seen_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                    (token_hash, user_id, now + SESSION_TTL_SEC, now_iso, session_id, clean_ip, clean_ua, now_iso),
                )
                cur.execute(
                    "UPDATE users SET failed_attempts = 0, locked_until = 0, last_login_at = %s, last_login_ip = %s WHERE id = %s",
                    (now_iso, clean_ip, user_id),
                )
                conn.commit()
            finally:
                conn.close()
        return raw_token

    def lookup_user_session(self, raw_token: str | None) -> dict | None:
        if not raw_token:
            return None
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        now = time.time()
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT u.id, u.username, u.display_name, u.role, u.totp_secret, u.recovery_hash,
                           u.avatar_color, u.pw_mode, u.last_login_at, s.expires_at, s.session_id, s.last_seen_at
                    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = %s
                    """,
                    (token_hash,),
                )
                row = self._row_dict(cur, cur.fetchone())
                if not row:
                    return None
                if float(row["expires_at"]) < now:
                    cur.execute("DELETE FROM sessions WHERE token_hash = %s", (token_hash,))
                    conn.commit()
                    return None
                if (row.get("last_seen_at") or "")[:16] != now_iso[:16]:
                    cur.execute("UPDATE sessions SET last_seen_at = %s WHERE token_hash = %s", (now_iso, token_hash))
                    conn.commit()
                user = _format_user_dict(row)
                user["sessionId"] = row.get("session_id") or ""
                return user
            finally:
                conn.close()

    def delete_user_session(self, raw_token: str | None) -> None:
        if not raw_token:
            return
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("DELETE FROM sessions WHERE token_hash = %s", (token_hash,))
                conn.commit()
            finally:
                conn.close()

    def revoke_user_sessions(self, user_id: int, target_session_id: str, current_session_id: str) -> int:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                if target_session_id == "all_others":
                    cur.execute("DELETE FROM sessions WHERE user_id = %s AND session_id != %s", (user_id, current_session_id))
                else:
                    cur.execute("DELETE FROM sessions WHERE user_id = %s AND session_id = %s AND session_id != %s", (user_id, target_session_id, current_session_id))
                revoked = int(cur.rowcount or 0)
                conn.commit()
                return revoked
            finally:
                conn.close()

    def get_user_security_overview(self, user_id: int, current_session_id: str, user_key: str) -> dict:
        backups = self.list_user_backups(user_key)
        now_wall = time.time()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, failed_attempts, locked_until, last_login_at, last_login_ip FROM users WHERE id = %s", (user_id,))
                urow = self._row_dict(cur, cur.fetchone())
                if not urow:
                    return {}
                cur.execute("SELECT session_id, ip_addr, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = %s ORDER BY created_at DESC LIMIT 12", (user_id,))
                sessions = [
                    {"sessionId": r[0] or "", "ip": r[1] or "cloud", "userAgent": r[2] or "Browser", "createdAt": r[3], "lastSeenAt": r[4] or r[3], "isCurrent": bool(current_session_id and r[0] == current_session_id)}
                    for r in cur.fetchall()
                ]
                cur.execute("SELECT event_type, ip, detail, created_at FROM auth_audit_logs WHERE user_id = %s ORDER BY id DESC LIMIT 15", (user_id,))
                audits = [{"eventType": r[0], "ip": r[1], "detail": r[2], "createdAt": r[3]} for r in cur.fetchall()]
                uinfo = _format_user_dict(urow)
                managed = []
                if uinfo["role"] == "admin":
                    cur.execute("SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, failed_attempts, locked_until, last_login_at FROM users ORDER BY id ASC LIMIT 50")
                    cols = [d[0] for d in cur.description]
                    for mr_t in cur.fetchall():
                        mr = dict(zip(cols, mr_t))
                        md = _format_user_dict(mr)
                        md["failedAttempts"] = int(mr.get("failed_attempts") or 0)
                        md["isLocked"] = bool(float(mr.get("locked_until") or 0) > now_wall)
                        managed.append(md)
                return {
                    "user": uinfo,
                    "securityScore": _compute_security_score(uinfo, len(backups)),
                    "lastLoginIp": urow.get("last_login_ip") or "",
                    "pbkdf2Iters": PBKDF2_ITERS,
                    "sessionTtlDays": int(SESSION_TTL_SEC // 86400),
                    "backupCount": len(backups),
                    "sessions": sessions,
                    "recentAudit": audits,
                    "managedUsers": managed,
                }
            finally:
                conn.close()

    def record_user_auth_fail(self, username: str, lock_until_wall: float | None) -> None:
        clean_u = (username or "").strip().lower()
        try:
            with self._lock:
                conn = self._conn()
                try:
                    cur = conn.cursor()
                    if lock_until_wall:
                        cur.execute("UPDATE users SET failed_attempts = failed_attempts + 1, locked_until = %s WHERE username = %s", (lock_until_wall, clean_u))
                    else:
                        cur.execute("UPDATE users SET failed_attempts = failed_attempts + 1 WHERE username = %s", (clean_u,))
                    conn.commit()
                finally:
                    conn.close()
        except Exception:
            pass

    def reset_user_fails(self, username: str) -> None:
        clean_u = (username or "").strip().lower()
        try:
            with self._lock:
                conn = self._conn()
                try:
                    cur = conn.cursor()
                    cur.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE username = %s", (clean_u,))
                    conn.commit()
                finally:
                    conn.close()
        except Exception:
            pass

    def admin_unlock_target_user(self, target_username: str) -> bool:
        clean_u = (target_username or "").strip().lower()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE username = %s", (clean_u,))
                ok = bool(cur.rowcount)
                conn.commit()
                return ok
            finally:
                conn.close()

    def read_user_store(self, user_key: str) -> dict:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT version, updated_at, state_json FROM user_states WHERE user_key = %s", (user_key,))
                r = cur.fetchone()
                if not r:
                    return {"exists": False, "version": 0, "state": None, "updatedAt": None}
                return {"exists": True, "version": int(r[0]), "updatedAt": r[1], "state": json.loads(r[2])}
            except Exception:
                return {"exists": False, "version": 0, "state": None, "updatedAt": None}
            finally:
                conn.close()

    def write_user_store(self, user_key: str, state_obj: dict) -> tuple[int, str]:
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT version, updated_at, state_json FROM user_states WHERE user_key = %s", (user_key,))
                row = cur.fetchone()
                prev_ver = 0
                if row:
                    prev_ver = int(row[0])
                    stamp = now.strftime("%Y%m%d-%H%M%S")
                    snap_name = f"snapshot-{stamp}-v{prev_ver}.json"
                    snap_payload = json.dumps(
                        {"version": prev_ver, "updatedAt": row[1], "state": json.loads(row[2])},
                        indent=2,
                    )
                    cur.execute(
                        "INSERT INTO user_backups (user_key, name, size_bytes, payload_json, created_at) VALUES (%s, %s, %s, %s, %s)",
                        (user_key, snap_name, len(snap_payload.encode("utf-8")), snap_payload, now_iso),
                    )
                    cur.execute(
                        "DELETE FROM user_backups WHERE user_key = %s AND id NOT IN (SELECT id FROM user_backups WHERE user_key = %s ORDER BY id DESC LIMIT %s)",
                        (user_key, user_key, MAX_BACKUPS),
                    )
                new_ver = prev_ver + 1
                cur.execute(
                    """
                    INSERT INTO user_states (user_key, version, updated_at, state_json)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (user_key) DO UPDATE SET
                        version = EXCLUDED.version,
                        updated_at = EXCLUDED.updated_at,
                        state_json = EXCLUDED.state_json
                    """,
                    (user_key, new_ver, now_iso, json.dumps(state_obj)),
                )
                conn.commit()
                return new_ver, now_iso
            finally:
                conn.close()

    def list_user_backups(self, user_key: str) -> list[dict]:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT name, size_bytes FROM user_backups WHERE user_key = %s ORDER BY id DESC", (user_key,))
                return [{"name": r[0], "sizeBytes": int(r[1])} for r in cur.fetchall()]
            finally:
                conn.close()

    def read_user_backup_state(self, user_key: str, snap_name: str) -> dict | None:
        with self._lock:
            conn = self._conn()
            try:
                cur = conn.cursor()
                cur.execute("SELECT payload_json FROM user_backups WHERE user_key = %s AND name = %s ORDER BY id DESC LIMIT 1", (user_key, snap_name))
                r = cur.fetchone()
                return json.loads(r[0]).get("state") if r else None
            finally:
                conn.close()


class VercelNoDbBackend:
    """Safe stateless fallback when deployed on Vercel before attaching KV or Postgres."""

    mode_name = "vercel-browser-only"
    cloud_connected = False

    def persist_waf_event(self, ts: str, kind: str, masked_ip: str, detail: str) -> None:
        pass

    def load_waf_events(self, limit: int = 30) -> list[dict]:
        return []

    def record_user_audit(self, user_id: int | None, username: str, event_type: str, ip: str, detail: str) -> None:
        pass

    def get_user_count(self) -> int:
        return 0

    def list_registered_users(self) -> list[dict]:
        return []

    def _missing_db_error(self) -> None:
        raise RuntimeError(
            "Cloud Storage not yet linked on Vercel. Add Upstash Redis or Neon Postgres in Vercel Dashboard -> Storage, then redeploy — or keep training directly with offline Phone Storage."
        )

    def register_user(self, *args, **kwargs):
        self._missing_db_error()

    def verify_user_credentials(self, *args, **kwargs):
        return None, "no_cloud_db"

    def change_user_password(self, *args, **kwargs):
        self._missing_db_error()

    def enable_user_totp(self, *args, **kwargs):
        self._missing_db_error()

    def disable_user_totp(self, *args, **kwargs):
        self._missing_db_error()

    def regenerate_user_recovery_key(self, *args, **kwargs):
        self._missing_db_error()

    def recover_user_account(self, *args, **kwargs):
        self._missing_db_error()

    def create_user_session(self, *args, **kwargs) -> str:
        return ""

    def lookup_user_session(self, raw_token: str | None) -> dict | None:
        return None

    def delete_user_session(self, raw_token: str | None) -> None:
        pass

    def revoke_user_sessions(self, *args, **kwargs) -> int:
        return 0

    def get_user_security_overview(self, *args, **kwargs) -> dict:
        return {}

    def record_user_auth_fail(self, *args, **kwargs) -> None:
        pass

    def reset_user_fails(self, *args, **kwargs) -> None:
        pass

    def admin_unlock_target_user(self, *args, **kwargs) -> bool:
        return False

    def read_user_store(self, user_key: str) -> dict:
        return {"exists": False, "version": 0, "state": None, "updatedAt": None}

    def write_user_store(self, user_key: str, state_obj: dict) -> tuple[int, str]:
        self._missing_db_error()
        return 0, ""

    def list_user_backups(self, user_key: str) -> list[dict]:
        return []

    def read_user_backup_state(self, user_key: str, snap_name: str) -> dict | None:
        return None


class SqliteLocalBackend:
    """Default local SQLite WAL + JSON storage engine for desktop/Docker self-hosting."""

    mode_name = "sqlite-local"
    cloud_connected = True

    def __init__(self, data_root: Path) -> None:
        self.data_root = data_root
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.data_file = self.data_root / "gym-records.json"
        self.backup_dir = self.data_root / "backups"
        self.db_file = self.data_root / "ironpulse.db"
        self._file_lock = threading.Lock()
        self._db_lock = threading.RLock()
        self._init_db()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_file), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    @staticmethod
    def _ensure_column(conn: sqlite3.Connection, table: str, col: str, ddl: str) -> None:
        cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if col not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")

    def _init_db(self) -> None:
        with self._db_lock:
            conn = self._conn()
            try:
                conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        username TEXT UNIQUE NOT NULL,
                        display_name TEXT NOT NULL,
                        pw_salt TEXT NOT NULL,
                        pw_hash TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS sessions (
                        token_hash TEXT PRIMARY KEY,
                        user_id INTEGER NOT NULL,
                        expires_at REAL NOT NULL,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
                    );
                    CREATE TABLE IF NOT EXISTS user_states (
                        user_key TEXT PRIMARY KEY,
                        version INTEGER NOT NULL,
                        updated_at TEXT NOT NULL,
                        state_json TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS user_backups (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_key TEXT NOT NULL,
                        name TEXT NOT NULL,
                        size_bytes INTEGER NOT NULL,
                        payload_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS waf_events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        created_at TEXT NOT NULL,
                        kind TEXT NOT NULL,
                        ip TEXT NOT NULL,
                        detail TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS auth_audit_logs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER,
                        username TEXT NOT NULL,
                        event_type TEXT NOT NULL,
                        ip TEXT NOT NULL,
                        detail TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    """
                )
                for table, col, ddl in (
                    ("users", "role", "TEXT NOT NULL DEFAULT 'athlete'"),
                    ("users", "totp_secret", "TEXT NOT NULL DEFAULT ''"),
                    ("users", "recovery_salt", "TEXT NOT NULL DEFAULT ''"),
                    ("users", "recovery_hash", "TEXT NOT NULL DEFAULT ''"),
                    ("users", "failed_attempts", "INTEGER NOT NULL DEFAULT 0"),
                    ("users", "locked_until", "REAL NOT NULL DEFAULT 0"),
                    ("users", "last_login_at", "TEXT NOT NULL DEFAULT ''"),
                    ("users", "last_login_ip", "TEXT NOT NULL DEFAULT ''"),
                    ("users", "avatar_color", "TEXT NOT NULL DEFAULT '#00f3ff'"),
                    ("users", "pw_mode", "TEXT NOT NULL DEFAULT 'pin'"),
                    ("sessions", "session_id", "TEXT NOT NULL DEFAULT ''"),
                    ("sessions", "ip_addr", "TEXT NOT NULL DEFAULT ''"),
                    ("sessions", "user_agent", "TEXT NOT NULL DEFAULT ''"),
                    ("sessions", "last_seen_at", "TEXT NOT NULL DEFAULT ''"),
                ):
                    self._ensure_column(conn, table, col, ddl)
                conn.commit()
            finally:
                conn.close()

    def persist_waf_event(self, ts: str, kind: str, masked_ip: str, detail: str) -> None:
        try:
            with self._db_lock:
                conn = self._conn()
                try:
                    conn.execute(
                        "INSERT INTO waf_events (created_at, kind, ip, detail) VALUES (?, ?, ?, ?)",
                        (ts, kind, masked_ip, detail[:120]),
                    )
                    conn.execute("DELETE FROM waf_events WHERE id NOT IN (SELECT id FROM waf_events ORDER BY id DESC LIMIT 200)")
                    conn.commit()
                finally:
                    conn.close()
        except sqlite3.Error:
            pass

    def load_waf_events(self, limit: int = 30) -> list[dict]:
        with self._db_lock:
            conn = self._conn()
            try:
                rows = conn.execute("SELECT created_at, kind, ip, detail FROM waf_events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
                return [{"time": r["created_at"], "kind": r["kind"], "ip": r["ip"], "detail": r["detail"]} for r in rows]
            except sqlite3.Error:
                return []
            finally:
                conn.close()

    def record_user_audit(self, user_id: int | None, username: str, event_type: str, ip: str, detail: str) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_u = (username or "unknown").strip().lower()[:32]
        try:
            with self._db_lock:
                conn = self._conn()
                try:
                    conn.execute(
                        "INSERT INTO auth_audit_logs (user_id, username, event_type, ip, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                        (user_id, clean_u, event_type[:32], (ip or "unknown")[:48], detail[:160], now_iso),
                    )
                    conn.execute(
                        "DELETE FROM auth_audit_logs WHERE username = ? AND id NOT IN (SELECT id FROM auth_audit_logs WHERE username = ? ORDER BY id DESC LIMIT 40)",
                        (clean_u, clean_u),
                    )
                    conn.commit()
                finally:
                    conn.close()
        except sqlite3.Error:
            pass

    def get_user_count(self) -> int:
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
                return int(row["cnt"]) if row else 0
            finally:
                conn.close()

    def list_registered_users(self) -> list[dict]:
        with self._db_lock:
            conn = self._conn()
            try:
                rows = conn.execute(
                    "SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, last_login_at FROM users ORDER BY id ASC LIMIT 50"
                ).fetchall()
                return [_format_user_dict(dict(r)) for r in rows]
            finally:
                conn.close()

    def register_user(
        self, username: str, display_name: str, password: str, client_ip: str = "", pw_mode: str = "pin"
    ) -> tuple[dict, str]:
        clean_u = username.strip().lower()
        if not re.fullmatch(r"[a-z0-9_.-]{3,32}", clean_u):
            raise ValueError("Username must be 3-32 chars (letters, numbers, _, ., -)")
        validated_mode = validate_secret_for_mode(password, pw_mode)
        disp = (display_name or clean_u).strip()[:48] or clean_u
        salt_hex, pw_hash = _pbkdf2_hash(password)
        recovery_plain = generate_recovery_code()
        rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(recovery_plain))
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._db_lock:
            conn = self._conn()
            try:
                existing_cnt = int(conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"])
                role = "admin" if existing_cnt == 0 else "athlete"
                avatar_color = AVATAR_PALETTE[existing_cnt % len(AVATAR_PALETTE)]
                cur = conn.execute(
                    """
                    INSERT INTO users (
                        username, display_name, pw_salt, pw_hash, created_at,
                        role, recovery_salt, recovery_hash, avatar_color, pw_mode, last_login_at, last_login_ip
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (clean_u, disp, salt_hex, pw_hash, now_iso, role, rec_salt, rec_hash, avatar_color, validated_mode, now_iso, client_ip[:48]),
                )
                conn.commit()
                user_id = int(cur.lastrowid)
            except sqlite3.IntegrityError:
                raise ValueError("Username already exists")
            finally:
                conn.close()
        self.record_user_audit(
            user_id, clean_u, "register", client_ip, f"Created account ({role}, {validated_mode}) with Recovery Key"
        )
        return (
            {
                "id": user_id,
                "username": clean_u,
                "displayName": disp,
                "role": role,
                "has2fa": False,
                "hasRecoveryKey": True,
                "avatarColor": avatar_color,
                "pwMode": validated_mode,
                "lastLoginAt": now_iso,
            },
            recovery_plain,
        )

    def verify_user_credentials(self, username: str, password: str, totp_code: str = "") -> tuple[dict | None, str]:
        clean_u = username.strip().lower()
        if not isinstance(password, str) or not (4 <= len(password) <= 64):
            return None, "invalid"
        now_wall = time.time()
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute(
                    "SELECT id, username, display_name, pw_salt, pw_hash, role, totp_secret, recovery_hash, avatar_color, pw_mode, last_login_at, locked_until FROM users WHERE username = ?",
                    (clean_u,),
                ).fetchone()
                if not row:
                    return None, "invalid"
                if float(row["locked_until"] or 0) > now_wall:
                    return None, "locked"
                if not _pbkdf2_verify(password, row["pw_salt"], row["pw_hash"]):
                    return None, "invalid"
                totp_secret = (row["totp_secret"] or "").strip()
                if totp_secret:
                    if not totp_code:
                        return _format_user_dict(dict(row)), "needs_2fa"
                    if not verify_totp_code(totp_secret, totp_code):
                        return None, "bad_2fa"
                return _format_user_dict(dict(row)), "ok"
            finally:
                conn.close()

    def change_user_password(
        self, user_id: int, current_password: str, new_password: str, new_mode: str | None = None
    ) -> str:
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT pw_salt, pw_hash, pw_mode FROM users WHERE id = ?", (user_id,)).fetchone()
                if not row:
                    raise PermissionError("User account not found")
                if not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                target_mode = validate_secret_for_mode(new_password, new_mode or (row["pw_mode"] or "pin"))
                new_salt, new_hash = _pbkdf2_hash(new_password)
                conn.execute(
                    "UPDATE users SET pw_salt = ?, pw_hash = ?, pw_mode = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?",
                    (new_salt, new_hash, target_mode, user_id),
                )
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                conn.commit()
                return target_mode
            finally:
                conn.close()

    def enable_user_totp(self, user_id: int, secret_b32: str, totp_code: str) -> None:
        clean_secret = re.sub(r"\s+", "", (secret_b32 or "").upper())
        if not re.fullmatch(r"[A-Z2-7]{16,64}", clean_secret):
            raise ValueError("Invalid authenticator secret format")
        if not verify_totp_code(clean_secret, totp_code):
            raise PermissionError("6-digit authenticator code does not match — verify your device time and try again")
        with self._db_lock:
            conn = self._conn()
            try:
                conn.execute("UPDATE users SET totp_secret = ? WHERE id = ?", (clean_secret, user_id))
                conn.commit()
            finally:
                conn.close()

    def disable_user_totp(self, user_id: int, current_password: str, totp_code: str = "") -> None:
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT pw_salt, pw_hash, totp_secret FROM users WHERE id = ?", (user_id,)).fetchone()
                if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                secret = (row["totp_secret"] or "").strip()
                if secret and totp_code and not verify_totp_code(secret, totp_code):
                    raise PermissionError("Invalid 6-digit authenticator code")
                conn.execute("UPDATE users SET totp_secret = '' WHERE id = ?", (user_id,))
                conn.commit()
            finally:
                conn.close()

    def regenerate_user_recovery_key(self, user_id: int, current_password: str) -> str:
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT pw_salt, pw_hash FROM users WHERE id = ?", (user_id,)).fetchone()
                if not row or not _pbkdf2_verify(current_password, row["pw_salt"], row["pw_hash"]):
                    raise PermissionError("Current passcode / passphrase is incorrect")
                plain = generate_recovery_code()
                rec_salt, rec_hash = _pbkdf2_hash(_normalize_recovery_code(plain))
                conn.execute("UPDATE users SET recovery_salt = ?, recovery_hash = ? WHERE id = ?", (rec_salt, rec_hash, user_id))
                conn.commit()
                return plain
            finally:
                conn.close()

    def recover_user_account(
        self, username: str, recovery_code: str, new_password: str, new_mode: str | None = None
    ) -> tuple[dict, str]:
        clean_u = (username or "").strip().lower()
        norm_rec = _normalize_recovery_code(recovery_code)
        if len(norm_rec) < 8:
            raise PermissionError("Invalid recovery key format")
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute(
                    "SELECT id, username, display_name, role, totp_secret, recovery_salt, recovery_hash, avatar_color, pw_mode, last_login_at FROM users WHERE username = ?",
                    (clean_u,),
                ).fetchone()
                if not row or not _pbkdf2_verify(norm_rec, row["recovery_salt"], row["recovery_hash"]):
                    raise PermissionError("Username or recovery key is invalid")
                target_mode = validate_secret_for_mode(new_password, new_mode or (row["pw_mode"] or "pin"))
                pw_salt, pw_hash = _pbkdf2_hash(new_password)
                next_recovery = generate_recovery_code()
                next_rec_salt, next_rec_hash = _pbkdf2_hash(_normalize_recovery_code(next_recovery))
                conn.execute(
                    "UPDATE users SET pw_salt = ?, pw_hash = ?, pw_mode = ?, recovery_salt = ?, recovery_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?",
                    (pw_salt, pw_hash, target_mode, next_rec_salt, next_rec_hash, int(row["id"])),
                )
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (int(row["id"]),))
                conn.commit()
                uinfo = _format_user_dict(dict(row))
                uinfo["pwMode"] = target_mode
                return uinfo, next_recovery
            finally:
                conn.close()

    def create_user_session(self, user_id: int, ip_addr: str = "", user_agent: str = "") -> str:
        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        session_id = secrets.token_hex(6)
        now = time.time()
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_ua = re.sub(r"[\x00-\x1f<>]", "", (user_agent or "Browser"))[:80]
        clean_ip = (ip_addr or "unknown")[:48]
        with self._db_lock:
            conn = self._conn()
            try:
                conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
                conn.execute(
                    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at, session_id, ip_addr, user_agent, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (token_hash, user_id, now + SESSION_TTL_SEC, now_iso, session_id, clean_ip, clean_ua, now_iso),
                )
                conn.execute(
                    "DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10)",
                    (user_id, user_id),
                )
                conn.execute(
                    "UPDATE users SET failed_attempts = 0, locked_until = 0, last_login_at = ?, last_login_ip = ? WHERE id = ?",
                    (now_iso, clean_ip, user_id),
                )
                conn.commit()
            finally:
                conn.close()
        return raw_token

    def lookup_user_session(self, raw_token: str | None) -> dict | None:
        if not raw_token:
            return None
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        now = time.time()
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute(
                    """
                    SELECT u.id, u.username, u.display_name, u.role, u.totp_secret, u.recovery_hash,
                           u.avatar_color, u.pw_mode, u.last_login_at, s.expires_at, s.session_id, s.last_seen_at
                    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?
                    """,
                    (token_hash,),
                ).fetchone()
                if not row:
                    return None
                if float(row["expires_at"]) < now:
                    conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                    conn.commit()
                    return None
                if (row["last_seen_at"] or "")[:16] != now_iso[:16]:
                    conn.execute("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?", (now_iso, token_hash))
                    conn.commit()
                user = _format_user_dict(dict(row))
                user["sessionId"] = row["session_id"] or ""
                return user
            finally:
                conn.close()

    def delete_user_session(self, raw_token: str | None) -> None:
        if not raw_token:
            return
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        with self._db_lock:
            conn = self._conn()
            try:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                conn.commit()
            finally:
                conn.close()

    def revoke_user_sessions(self, user_id: int, target_session_id: str, current_session_id: str) -> int:
        with self._db_lock:
            conn = self._conn()
            try:
                if target_session_id == "all_others":
                    cur = conn.execute("DELETE FROM sessions WHERE user_id = ? AND session_id != ?", (user_id, current_session_id))
                else:
                    cur = conn.execute("DELETE FROM sessions WHERE user_id = ? AND session_id = ? AND session_id != ?", (user_id, target_session_id, current_session_id))
                conn.commit()
                return int(cur.rowcount or 0)
            finally:
                conn.close()

    def get_user_security_overview(self, user_id: int, current_session_id: str, user_key: str) -> dict:
        backups = self.list_user_backups(user_key)
        now_wall = time.time()
        with self._db_lock:
            conn = self._conn()
            try:
                urow = conn.execute(
                    "SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, failed_attempts, locked_until, last_login_at, last_login_ip FROM users WHERE id = ?",
                    (user_id,),
                ).fetchone()
                if not urow:
                    return {}
                sess_rows = conn.execute(
                    "SELECT session_id, ip_addr, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 12",
                    (user_id,),
                ).fetchall()
                audit_rows = conn.execute(
                    "SELECT event_type, ip, detail, created_at FROM auth_audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 15",
                    (user_id,),
                ).fetchall()
                sessions = [
                    {"sessionId": s["session_id"] or "", "ip": s["ip_addr"] or "loopback", "userAgent": s["user_agent"] or "Browser", "createdAt": s["created_at"], "lastSeenAt": s["last_seen_at"] or s["created_at"], "isCurrent": bool(current_session_id and s["session_id"] == current_session_id)}
                    for s in sess_rows
                ]
                audits = [
                    {"eventType": a["event_type"], "ip": a["ip"], "detail": a["detail"], "createdAt": a["created_at"]}
                    for a in audit_rows
                ]
                uinfo = _format_user_dict(dict(urow))
                managed = []
                if uinfo["role"] == "admin":
                    for mr in conn.execute("SELECT id, username, display_name, role, totp_secret, recovery_hash, avatar_color, pw_mode, failed_attempts, locked_until, last_login_at FROM users ORDER BY id ASC LIMIT 50").fetchall():
                        md = _format_user_dict(dict(mr))
                        md["failedAttempts"] = int(mr["failed_attempts"] or 0)
                        md["isLocked"] = bool(float(mr["locked_until"] or 0) > now_wall)
                        managed.append(md)
                return {
                    "user": uinfo,
                    "securityScore": _compute_security_score(uinfo, len(backups)),
                    "lastLoginIp": urow["last_login_ip"] or "",
                    "pbkdf2Iters": PBKDF2_ITERS,
                    "sessionTtlDays": int(SESSION_TTL_SEC // 86400),
                    "backupCount": len(backups),
                    "sessions": sessions,
                    "recentAudit": audits,
                    "managedUsers": managed,
                }
            finally:
                conn.close()

    def record_user_auth_fail(self, username: str, lock_until_wall: float | None) -> None:
        clean_u = (username or "").strip().lower()
        try:
            with self._db_lock:
                conn = self._conn()
                try:
                    if lock_until_wall:
                        conn.execute("UPDATE users SET failed_attempts = failed_attempts + 1, locked_until = ? WHERE username = ?", (lock_until_wall, clean_u))
                    else:
                        conn.execute("UPDATE users SET failed_attempts = failed_attempts + 1 WHERE username = ?", (clean_u,))
                    conn.commit()
                finally:
                    conn.close()
        except sqlite3.Error:
            pass

    def reset_user_fails(self, username: str) -> None:
        clean_u = (username or "").strip().lower()
        try:
            with self._db_lock:
                conn = self._conn()
                try:
                    conn.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE username = ?", (clean_u,))
                    conn.commit()
                finally:
                    conn.close()
        except sqlite3.Error:
            pass

    def admin_unlock_target_user(self, target_username: str) -> bool:
        clean_u = (target_username or "").strip().lower()
        with self._db_lock:
            conn = self._conn()
            try:
                cur = conn.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE username = ?", (clean_u,))
                conn.commit()
                return bool(cur.rowcount)
            finally:
                conn.close()

    def _read_local_json_store(self) -> dict:
        with self._file_lock:
            if not self.data_file.exists():
                return {"exists": False, "version": 0, "state": None, "updatedAt": None}
            try:
                payload = json.loads(self.data_file.read_text(encoding="utf-8"))
                return {
                    "exists": True,
                    "version": int(payload.get("version") or 1),
                    "state": payload.get("state"),
                    "updatedAt": payload.get("updatedAt"),
                }
            except (OSError, json.JSONDecodeError):
                return {"exists": False, "version": 0, "state": None, "updatedAt": None}

    def _prune_local_backups(self) -> None:
        if not self.backup_dir.exists():
            return
        files = sorted(self.backup_dir.glob("snapshot-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in files[MAX_BACKUPS:]:
            try:
                stale.unlink()
            except OSError:
                pass

    def _write_local_json_store(self, state_obj: dict) -> tuple[int, str]:
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        tmp_file = self.data_root / "gym-records.json.tmp"
        with self._file_lock:
            prev_ver = 0
            if self.data_file.exists():
                try:
                    prev_data = json.loads(self.data_file.read_text(encoding="utf-8"))
                    prev_ver = int(prev_data.get("version") or 1)
                    self.backup_dir.mkdir(parents=True, exist_ok=True)
                    stamp = now.strftime("%Y%m%d-%H%M%S")
                    snap = self.backup_dir / f"snapshot-{stamp}-v{prev_ver}.json"
                    if not snap.exists():
                        snap.write_text(json.dumps(prev_data, indent=2), encoding="utf-8")
                        self._prune_local_backups()
                except (OSError, json.JSONDecodeError):
                    pass
            new_ver = prev_ver + 1
            payload = {"version": new_ver, "updatedAt": now_iso, "state": state_obj}
            tmp_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            tmp_file.replace(self.data_file)
        return new_ver, now_iso

    def read_user_store(self, user_key: str) -> dict:
        if user_key == "local":
            return self._read_local_json_store()
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT version, updated_at, state_json FROM user_states WHERE user_key = ?", (user_key,)).fetchone()
                if not row:
                    return {"exists": False, "version": 0, "state": None, "updatedAt": None}
                return {"exists": True, "version": int(row["version"]), "updatedAt": row["updated_at"], "state": json.loads(row["state_json"])}
            except (json.JSONDecodeError, OSError):
                return {"exists": False, "version": 0, "state": None, "updatedAt": None}
            finally:
                conn.close()

    def write_user_store(self, user_key: str, state_obj: dict) -> tuple[int, str]:
        if user_key == "local":
            return self._write_local_json_store(state_obj)
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT version, updated_at, state_json FROM user_states WHERE user_key = ?", (user_key,)).fetchone()
                prev_ver = 0
                if row:
                    prev_ver = int(row["version"])
                    stamp = now.strftime("%Y%m%d-%H%M%S")
                    snap_name = f"snapshot-{stamp}-v{prev_ver}.json"
                    snap_payload = json.dumps({"version": prev_ver, "updatedAt": row["updated_at"], "state": json.loads(row["state_json"])}, indent=2)
                    conn.execute(
                        "INSERT INTO user_backups (user_key, name, size_bytes, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
                        (user_key, snap_name, len(snap_payload.encode("utf-8")), snap_payload, now_iso),
                    )
                    conn.execute(
                        "DELETE FROM user_backups WHERE user_key = ? AND id NOT IN (SELECT id FROM user_backups WHERE user_key = ? ORDER BY id DESC LIMIT ?)",
                        (user_key, user_key, MAX_BACKUPS),
                    )
                new_ver = prev_ver + 1
                conn.execute(
                    """
                    INSERT INTO user_states (user_key, version, updated_at, state_json)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(user_key) DO UPDATE SET
                        version = excluded.version,
                        updated_at = excluded.updated_at,
                        state_json = excluded.state_json
                    """,
                    (user_key, new_ver, now_iso, json.dumps(state_obj)),
                )
                conn.commit()
                return new_ver, now_iso
            finally:
                conn.close()

    def list_user_backups(self, user_key: str) -> list[dict]:
        if user_key == "local":
            with self._file_lock:
                items = []
                if self.backup_dir.exists():
                    for p in sorted(self.backup_dir.glob("snapshot-*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
                        items.append({"name": p.name, "sizeBytes": p.stat().st_size})
                return items
        with self._db_lock:
            conn = self._conn()
            try:
                rows = conn.execute("SELECT name, size_bytes FROM user_backups WHERE user_key = ? ORDER BY id DESC", (user_key,)).fetchall()
                return [{"name": r["name"], "sizeBytes": int(r["size_bytes"])} for r in rows]
            finally:
                conn.close()

    def read_user_backup_state(self, user_key: str, snap_name: str) -> dict | None:
        if user_key == "local":
            backup_root = self.backup_dir.resolve()
            target = (backup_root / snap_name).resolve()
            try:
                target.relative_to(backup_root)
            except ValueError:
                return None
            if not target.exists():
                return None
            return json.loads(target.read_text(encoding="utf-8")).get("state")
        with self._db_lock:
            conn = self._conn()
            try:
                row = conn.execute("SELECT payload_json FROM user_backups WHERE user_key = ? AND name = ? ORDER BY id DESC LIMIT 1", (user_key, snap_name)).fetchone()
                return json.loads(row["payload_json"]).get("state") if row else None
            finally:
                conn.close()


def create_storage_backend(base_dir: Path):
    """Select Upstash Redis KV REST -> PostgreSQL -> Local SQLite -> Vercel No-DB safe mode."""
    kv_url = (os.environ.get("KV_REST_API_URL") or os.environ.get("UPSTASH_REDIS_REST_URL") or "").strip()
    kv_token = (os.environ.get("KV_REST_API_TOKEN") or os.environ.get("UPSTASH_REDIS_REST_TOKEN") or "").strip()
    if kv_url and kv_token:
        return UpstashKvBackend(kv_url, kv_token)

    pg_dsn = (
        os.environ.get("POSTGRES_URL")
        or os.environ.get("POSTGRES_PRISMA_URL")
        or os.environ.get("DATABASE_URL")
        or ""
    ).strip()
    if pg_dsn:
        try:
            import pg8000  # type: ignore
            return PostgresBackend(pg_dsn, pg8000)
        except Exception:
            try:
                import psycopg2  # type: ignore
                return PostgresBackend(pg_dsn, psycopg2)
            except Exception:
                pass

    is_vercel = bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))
    data_dir_env = os.environ.get("DATA_DIR", "").strip()
    if is_vercel and not data_dir_env:
        return VercelNoDbBackend()

    return SqliteLocalBackend(Path(data_dir_env or str(base_dir)).resolve())
