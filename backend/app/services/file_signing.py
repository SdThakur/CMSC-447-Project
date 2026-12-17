"""
services/file_signing.py — Short-lived signed links for uploaded files.

Uploaded files (blueprints, photos, documents, avatars) are stored either in a
Supabase Storage bucket or on local disk. Neither location is served publicly:

* The Supabase bucket is private, so its `/storage/v1/object/public/...` URLs stop
  working once the bucket's "public" flag is turned off.
* The `/uploads` static mount has been removed.

Instead, API responses carry links of the form

    /api/files/raw?ref=<storage reference>&exp=<unix time>&sig=<hmac>

which `routers/files.py` verifies before redirecting to a 60-second Supabase signed
URL or streaming the local file. Links are minted only inside responses that already
passed an authorization check, so a link is a capability for that one file until
`exp`. The expiry is rounded up to a window boundary so the same file keeps the same
URL for a while, which lets the browser cache images.

The database keeps storing the original object URLs; `sign_urls_in_json` rewrites
them on the way out, so existing rows need no migration.
"""
import hashlib
import hmac
import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Optional

from ..config import settings

logger = logging.getLogger(__name__)

SIGNED_PATH = "/api/files/raw"
_SUPABASE_PUBLIC_MARKER = "/storage/v1/object/public/"


def _window() -> int:
    # Round expiry up to a boundary so URLs stay identical (and browser-cacheable)
    # for a while; a link is valid for between TTL and TTL + window seconds.
    return max(60, settings.FILE_URL_TTL_SECONDS // 4)


def _signature(ref: str, exp: int) -> str:
    msg = f"file:{ref}:{exp}".encode("utf-8")
    return hmac.new(settings.JWT_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()[:40]


def signed_link(ref: str, now: Optional[float] = None) -> str:
    now = time.time() if now is None else now
    window = _window()
    exp = int((now + settings.FILE_URL_TTL_SECONDS) // window + 1) * window
    query = urllib.parse.urlencode({"ref": ref, "exp": exp, "sig": _signature(ref, exp)})
    return f"{SIGNED_PATH}?{query}"


def verify_link(ref: str, exp: int, sig: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    if not ref or not sig or exp < now:
        return False
    return hmac.compare_digest(_signature(ref, int(exp)), sig)


# ---------------------------------------------------------------------------
# Storage references
# ---------------------------------------------------------------------------
# "sb:<bucket>/<path>"  object in the project's Supabase Storage
# "local:<path>"        file under the uploads directory (path relative to it)

def _supabase_base() -> str:
    return (settings.SUPABASE_URL or "").rstrip("/")


def ref_for_url(url: str) -> Optional[str]:
    """Map a stored file URL to a storage reference, or None if it is not ours to sign."""
    if not isinstance(url, str) or not url:
        return None
    clean = url.split("?", 1)[0].split("#", 1)[0]
    base = _supabase_base()
    if base and clean.startswith(base + _SUPABASE_PUBLIC_MARKER):
        tail = urllib.parse.unquote(clean[len(base + _SUPABASE_PUBLIC_MARKER):]).lstrip("/")
        if "/" in tail and ".." not in tail.split("/"):
            return f"sb:{tail}"
        return None
    if clean.startswith("/uploads/"):
        rel = urllib.parse.unquote(clean[len("/uploads/"):]).lstrip("/")
        if rel and ".." not in rel.replace("\\", "/").split("/"):
            return f"local:{rel}"
    return None


def sign_url(url: Optional[str]) -> Optional[str]:
    ref = ref_for_url(url) if url else None
    return signed_link(ref) if ref else url


def _url_pattern() -> re.Pattern:
    # Spaces are allowed: the lookarounds below only match an entire JSON string value.
    parts = [r"/uploads/[^\"\\?#]+"]
    base = _supabase_base()
    if base:
        parts.insert(0, re.escape(base + _SUPABASE_PUBLIC_MARKER) + r"[^\"\\?#]+")
    # Only match whole JSON string values (preceded and followed by a quote), so text
    # fields that merely mention a URL are left alone.
    return re.compile(r'(?<=")(?:' + "|".join(parts) + r')(?:\?[^"\\]*)?(?=")')


def sign_urls_in_json(body: bytes) -> bytes:
    """Rewrite every stored file URL in a JSON response body into a signed link."""
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        return body
    if "/uploads/" not in text and _SUPABASE_PUBLIC_MARKER not in text:
        return body
    pattern = _url_pattern()
    cache: dict[str, str] = {}

    def _replace(match: re.Match) -> str:
        original = match.group(0)
        if original not in cache:
            signed = sign_url(original)
            # The value sits inside a JSON string: "&" needs no escaping, quotes never appear.
            cache[original] = signed or original
        return cache[original]

    return pattern.sub(_replace, text).encode("utf-8")


def sign_urls_in_obj(value):
    """Same as sign_urls_in_json, for Python objects (Socket.IO payloads)."""
    try:
        raw = json.dumps(value, default=str).encode("utf-8")
    except (TypeError, ValueError):
        return value
    signed = sign_urls_in_json(raw)
    return value if signed is raw else json.loads(signed)


# ---------------------------------------------------------------------------
# Resolving a reference for download
# ---------------------------------------------------------------------------

def supabase_signed_download_url(bucket_and_path: str, expires_in: int = 60) -> Optional[str]:
    """Ask Supabase Storage for a short-lived download URL (works for private buckets)."""
    base = _supabase_base()
    key = settings.SUPABASE_SERVICE_ROLE_KEY
    if not base or not key:
        return None
    bucket, _, obj_path = bucket_and_path.partition("/")
    quoted = urllib.parse.quote(obj_path)
    req = urllib.request.Request(
        f"{base}/storage/v1/object/sign/{urllib.parse.quote(bucket)}/{quoted}",
        data=json.dumps({"expiresIn": int(expires_in)}).encode("utf-8"),
        headers={"Authorization": f"Bearer {key}", "apikey": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError) as exc:
        logger.warning("Supabase signed URL request failed for %s: %s", bucket_and_path, exc)
        return None
    signed = data.get("signedURL") or data.get("signedUrl")
    if not signed:
        return None
    if signed.startswith("http"):
        return signed
    # Supabase returns a path relative to /storage/v1
    return f"{base}/storage/v1{signed if signed.startswith('/') else '/' + signed}"


def local_path_for_ref(rel: str) -> Optional[Path]:
    """Resolve a `local:` reference inside the uploads directory, refusing anything outside it."""
    from .storage import get_writable_uploads_dir

    roots = {get_writable_uploads_dir().resolve()}
    repo_uploads = Path(__file__).resolve().parent.parent.parent / "uploads"
    if repo_uploads.is_dir():
        roots.add(repo_uploads.resolve())
    for root in roots:
        candidate = (root / rel).resolve()
        if candidate.is_relative_to(root) and candidate.is_file():
            return candidate
    return None


def server_download_url(url: Optional[str]) -> Optional[str]:
    """
    URL the server itself may fetch for a stored file, or None.

    Only objects in our own Supabase bucket are fetched (through a fresh signed URL).
    Arbitrary http(s) URLs are refused, so a client-supplied photo URL can't make the
    server request internal or third-party addresses (SSRF).
    """
    ref = ref_for_url(url) if url else None
    if ref and ref.startswith("sb:"):
        return supabase_signed_download_url(ref[3:], expires_in=60)
    return None
