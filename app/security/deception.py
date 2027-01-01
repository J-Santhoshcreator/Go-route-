"""Cyber-deception and active-defense layer (honeypot traps, scanner detection, adaptive cooldown).

Inspired by open-source web deception and honeypot defense patterns:
- Canary decoy routes waste automated scanner reconnaissance without touching real handlers.
- Exploit signature and scanner User-Agent checks block probing early with zero-leak responses.
- Bounded per-IP strike tracking enforces cooldown locks after repeated malicious probes.
"""

from collections import deque
import re
import time

DECOY_TRAP_PATHS = frozenset({
    "/wp-login.php",
    "/wp-admin",
    "/wp-admin/",
    "/xmlrpc.php",
    "/phpmyadmin",
    "/phpmyadmin/",
    "/pma",
    "/adminer",
    "/adminer.php",
    "/actuator/env",
    "/actuator/heapdump",
    "/server-status",
    "/cgi-bin/",
    "/.aws/credentials",
    "/.ssh/id_rsa",
    "/api/v1/debug/vars",
    "/api/internal/export-db",
    "/api/graphql",
    "/backup.sql",
    "/dump.sql",
    "/db_backup.zip",
    "/config.php",
})

SCANNER_UA_RE = re.compile(
    r"\b(sqlmap|nikto|gobuster|dirbuster|wfuzz|ffuf|nuclei|masscan|zgrab|nmap|hydra|acunetix|nessus)\b",
    re.IGNORECASE,
)

EXPLOIT_PROBE_RE = re.compile(
    r"(\.\.[/\\]|%2e%2e|%00|\x00|union(?:\s|%20|\+)+select|<script|javascript:|\$\{jndi:|/etc/passwd|xp_cmdshell|cmd\.exe|powershell(?:\s|%20)+-)",
    re.IGNORECASE,
)

STRIKE_WINDOW_SECONDS = 15 * 60
COOLDOWN_STRIKE_THRESHOLD = 6
MAX_TRACKED_IPS = 2000
MAX_EVENT_LOG = 250

_ip_strikes: dict[str, list[float | int]] = {}
_deception_events: deque[dict] = deque(maxlen=MAX_EVENT_LOG)


def reset_deception_state() -> None:
    """Clear in-memory strike counters and decoy telemetry (intended for isolated unit tests)."""
    _ip_strikes.clear()
    _deception_events.clear()


def get_deception_events() -> list[dict]:
    """Return a shallow copy of recent sanitized deception events."""
    return list(_deception_events)


def _prune_strikes(now: float) -> None:
    if len(_ip_strikes) <= MAX_TRACKED_IPS:
        return
    expired = [ip for ip, rec in _ip_strikes.items() if now - rec[1] > STRIKE_WINDOW_SECONDS]
    for ip in expired:
        _ip_strikes.pop(ip, None)
    while len(_ip_strikes) > MAX_TRACKED_IPS:
        oldest_ip = next(iter(_ip_strikes))
        _ip_strikes.pop(oldest_ip, None)


def _record_strike(ip_key: str, category: str, target_path: str) -> int:
    now = time.monotonic()
    _prune_strikes(now)
    rec = _ip_strikes.get(ip_key)
    if rec and (now - rec[1]) <= STRIKE_WINDOW_SECONDS:
        count = int(rec[0]) + 1
    else:
        count = 1
    _ip_strikes[ip_key] = [count, now]

    safe_path = re.sub(r"[\r\n\t]+", " ", str(target_path or "/"))[:140]
    _deception_events.append(
        {
            "category": category,
            "path": safe_path,
            "ip": str(ip_key)[:64],
            "strikes": count,
            "timestamp": time.time(),
        }
    )
    return count


def _get_active_strikes(ip_key: str) -> int:
    rec = _ip_strikes.get(ip_key)
    if not rec:
        return 0
    if (time.monotonic() - rec[1]) > STRIKE_WINDOW_SECONDS:
        _ip_strikes.pop(ip_key, None)
        return 0
    return int(rec[0])


def evaluate_request_deception(path: str, raw_url: str, user_agent: str, ip_key: str):
    """Evaluate a request against cyber-deception traps and exploit signatures.

    Returns ``None`` for clean requests, or a tuple
    ``(status_code, content_type, body, category, strikes)`` when trapped/blocked.
    """
    normalized = str(path or "/").strip().lower()
    ua = str(user_agent or "")
    target = str(raw_url or path or "/")

    if _get_active_strikes(ip_key) >= COOLDOWN_STRIKE_THRESHOLD and (
        normalized in DECOY_TRAP_PATHS
        or normalized.startswith("/api/")
        or normalized.startswith("/admin")
        or "/.env" in normalized
        or "/.git" in normalized
    ):
        strikes = _record_strike(ip_key, "cooldown_lock", normalized)
        return (
            429,
            "application/json",
            {"error": "Rate cooldown active.", "status": "locked", "node": "edge-decoy-01"},
            "cooldown_lock",
            strikes,
        )

    if EXPLOIT_PROBE_RE.search(target):
        strikes = _record_strike(ip_key, "exploit_probe", normalized)
        return (
            403,
            "application/json",
            {"error": "Request blocked by security policy.", "node": "edge-decoy-01"},
            "exploit_probe",
            strikes,
        )

    if SCANNER_UA_RE.search(ua):
        strikes = _record_strike(ip_key, "scanner_ua", normalized)
        return (
            403,
            "application/json",
            {"error": "Automated scanner signature blocked.", "node": "edge-decoy-01"},
            "scanner_ua",
            strikes,
        )

    if normalized in DECOY_TRAP_PATHS or any(normalized.startswith(p) for p in ("/wp-admin/", "/cgi-bin/")):
        strikes = _record_strike(ip_key, "honeypot_trap", normalized)
        if normalized.endswith((".php", ".html")) or "wp-admin" in normalized or "phpmyadmin" in normalized:
            html_decoy = (
                "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                "<meta name='robots' content='noindex,nofollow'><title>Maintenance Console</title></head>"
                "<body><h1>Service Locked</h1><p>Authorized gateway session token required.</p></body></html>"
            )
            return (401, "text/html", html_decoy, "honeypot_trap", strikes)
        return (
            401,
            "application/json",
            {"error": "Unauthorized node token.", "node": "edge-decoy-01", "status": "locked"},
            "honeypot_trap",
            strikes,
        )

    return None


def register_deception_middleware(app) -> None:
    """Attach cyber-deception pre-request evaluation and security headers to Flask."""
    from flask import Response, jsonify, make_response, request

    @app.before_request
    def _deception_before_request():
        ip_key = (request.remote_addr or "unknown").strip()
        verdict = evaluate_request_deception(
            path=request.path,
            raw_url=request.full_path if request.query_string else request.path,
            user_agent=request.headers.get("User-Agent", ""),
            ip_key=ip_key,
        )
        if verdict is None:
            return None

        status_code, content_type, body, _category, _strikes = verdict
        if content_type == "application/json":
            resp = make_response(jsonify(body), status_code)
        else:
            resp = Response(body, status=status_code, mimetype="text/html")
        resp.headers["X-Robots-Tag"] = "noindex, nofollow"
        resp.headers["Cache-Control"] = "no-store"
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp

    @app.after_request
    def _deception_after_request(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()")
        return response
