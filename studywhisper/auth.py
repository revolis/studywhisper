"""Personal PIN + HMAC-signed session cookie & secret Apple Shortcut token authentication."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import os
import secrets
import time
from typing import Optional
from urllib.parse import quote, urlparse

from fastapi import Request, Response

from .config import load_credentials, save_credentials

SESSION_COOKIE_NAME = "sw_session"
SESSION_MAX_AGE_SEC = 31536000  # 365 days


def get_configured_pin() -> str:
    """Return configured personal PIN from STUDYWHISPER_PIN env var (empty => auth disabled)."""
    return (os.getenv("STUDYWHISPER_PIN") or "").strip()


def is_auth_enabled() -> bool:
    """Auth is enabled ONLY when STUDYWHISPER_PIN is non-empty."""
    return bool(get_configured_pin())


def get_or_create_shortcut_token() -> str:
    """Return STUDYWHISPER_SHORTCUT_TOKEN env var, or persisted 32-char random token in data/config.json."""
    env_tok = (os.getenv("STUDYWHISPER_SHORTCUT_TOKEN") or "").strip()
    if env_tok:
        return env_tok
    creds = load_credentials()
    if creds.shortcut_token:
        return creds.shortcut_token
    generated = secrets.token_urlsafe(24)  # 32 URL-safe chars
    save_credentials({"shortcut_token": generated})
    return generated


def get_or_create_cookie_secret() -> str:
    """Return STUDYWHISPER_COOKIE_SECRET env var, or persisted random HMAC secret in data/config.json."""
    env_sec = (os.getenv("STUDYWHISPER_COOKIE_SECRET") or "").strip()
    if env_sec:
        return env_sec
    creds = load_credentials()
    if creds.cookie_secret:
        return creds.cookie_secret
    generated = secrets.token_urlsafe(32)
    save_credentials({"cookie_secret": generated})
    return generated


def _sign_expiry(exp: int, secret: str) -> str:
    msg = f"sw_session:{exp}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def create_session_token(max_age_sec: int = SESSION_MAX_AGE_SEC) -> str:
    """Create an HMAC-SHA256 signed session cookie value (`exp.sig`)."""
    exp = int(time.time()) + max_age_sec
    sig = _sign_expiry(exp, get_or_create_cookie_secret())
    return f"{exp}.{sig}"


def verify_session_token(token: Optional[str]) -> bool:
    """Verify an HMAC-SHA256 signed `exp.sig` session cookie value."""
    if not token or "." not in token:
        return False
    parts = token.strip().split(".", 1)
    if len(parts) != 2:
        return False
    exp_str, sig = parts
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if exp <= int(time.time()):
        return False
    expected = _sign_expiry(exp, get_or_create_cookie_secret())
    return hmac.compare_digest(sig, expected)


def verify_pin(pin: str) -> bool:
    """Constant-time verification of the personal PIN."""
    configured = get_configured_pin()
    if not configured:
        return True
    return hmac.compare_digest((pin or "").strip(), configured)


def verify_shortcut_token(candidate: Optional[str]) -> bool:
    """Constant-time verification of the Apple Shortcuts secret token."""
    if not candidate:
        return False
    expected = get_or_create_shortcut_token()
    if not expected:
        return False
    return hmac.compare_digest(candidate.strip(), expected)


def is_https_request(request: Request) -> bool:
    """Detect HTTPS directly or behind Caddy / Cloudflare proxy headers."""
    if request.url.scheme == "https":
        return True
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    return proto == "https"


def set_session_cookie(response: Response, request: Request) -> None:
    """Attach a 365-day signed HttpOnly session cookie to `response`."""
    token = create_session_token(SESSION_MAX_AGE_SEC)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_MAX_AGE_SEC,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
    )


def clear_session_cookie(response: Response, request: Optional[Request] = None) -> None:
    """Remove the session cookie cleanly with matching security attributes."""
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=is_https_request(request) if request is not None else False,
    )


def is_request_authenticated(request: Request) -> bool:
    """Check whether the incoming request passes auth (or auth is disabled)."""
    if not is_auth_enabled():
        return True
    cookie_val = request.cookies.get(SESSION_COOKIE_NAME)
    if verify_session_token(cookie_val):
        return True
    header_tok = request.headers.get("x-studywhisper-token")
    if verify_shortcut_token(header_tok):
        return True
    query_tok = request.query_params.get("token")
    if verify_shortcut_token(query_tok):
        return True
    return False


def is_public_path(path: str) -> bool:
    """Return True for PWA shell, hashed assets, icons, health, and auth endpoints that bypass PIN middleware."""
    if path in ("/", "/sw.js", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png", "/api/health"):
        return True
    if (
        path.startswith("/static/")
        or path.startswith("/assets/")
        or path.startswith("/icons/")
        or path.startswith("/api/auth/")
    ):
        return True
    return False


def is_non_local_public_url(url: str) -> bool:
    """Return True when `url` points to a non-local public domain or public IP address."""
    raw = (url or "").strip()
    if not raw:
        return False
    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host in ("localhost", "0.0.0.0") or host.endswith(".local"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved)
    except ValueError:
        # Hostname / domain (non-local)
        return True


def is_public_unprotected(public_base_url: str) -> bool:
    """Return True when a public non-local URL is configured without STUDYWHISPER_PIN protection."""
    return is_non_local_public_url(public_base_url) and not is_auth_enabled()


def append_shortcut_token(url: str, token: str) -> str:
    """Append `?token=<token>` or `&token=<token>` to a URL when token is non-empty."""
    tok = (token or "").strip()
    if not tok:
        return url
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}token={quote(tok)}"


def get_client_ip(request: Request) -> str:
    """Extract client IP safely (immune to spoofable leftmost X-Forwarded-For headers).

    Priority: CF-Connecting-IP -> X-Real-IP -> rightmost hop of X-Forwarded-For -> request.client.host.
    """
    cf_ip = (request.headers.get("cf-connecting-ip") or "").strip()
    if cf_ip:
        return cf_ip
    real_ip = (request.headers.get("x-real-ip") or "").strip()
    if real_ip:
        return real_ip
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    if xff:
        hops = [h.strip() for h in xff.split(",") if h.strip()]
        if hops:
            return hops[-1]
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


class LoginRateLimiter:
    """Per-IP + global sliding-window PIN brute-force limiter (10/IP/60s, 30/global/5m -> 429)."""

    def __init__(
        self,
        max_attempts: int = 10,
        window_sec: float = 60.0,
        global_max_attempts: int = 30,
        global_window_sec: float = 300.0,
    ) -> None:
        self.max_attempts = max_attempts
        self.window_sec = window_sec
        self.global_max_attempts = global_max_attempts
        self.global_window_sec = global_window_sec
        self._failures: dict[str, list[float]] = {}
        self._global_failures: list[float] = []

    def _prune(self, ip: str, now: float) -> list[float]:
        cutoff = now - self.window_sec
        arr = [ts for ts in self._failures.get(ip, []) if ts > cutoff]
        if arr:
            self._failures[ip] = arr
        else:
            self._failures.pop(ip, None)
        return arr

    def _prune_global(self, now: float) -> list[float]:
        cutoff = now - self.global_window_sec
        self._global_failures = [ts for ts in self._global_failures if ts > cutoff]
        return self._global_failures

    def is_rate_limited(self, ip: str) -> bool:
        now = time.monotonic()
        if len(self._prune_global(now)) >= self.global_max_attempts:
            return True
        return len(self._prune(ip, now)) >= self.max_attempts

    def record_failure(self, ip: str) -> None:
        now = time.monotonic()
        arr = self._prune(ip, now)
        arr.append(now)
        self._failures[ip] = arr
        g_arr = self._prune_global(now)
        g_arr.append(now)

    def record_success(self, ip: str) -> None:
        self._failures.pop(ip, None)

    def reset(self) -> None:
        self._failures.clear()
        self._global_failures.clear()


login_rate_limiter = LoginRateLimiter(
    max_attempts=10,
    window_sec=60.0,
    global_max_attempts=30,
    global_window_sec=300.0,
)
