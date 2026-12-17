"""
services/storage.py — Provider-agnostic object storage (Supabase Storage, S3/R2, Local disk).

Controlled by environment variables:
  STORAGE_PROVIDER=supabase|s3|local   (auto-detected if omitted)
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
  S3_ENDPOINT_URL, S3_REGION, S3_BUCKET_NAME, S3_ACCESS_KEY, S3_SECRET_KEY,
  S3_PUBLIC_BASE_URL, S3_FORCE_PATH_STYLE
"""
import hashlib
import hmac
import json
import logging
import os
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import HTTPException

from ..config import settings as cfg

logger = logging.getLogger(__name__)


def _cfg_value(attr: str, default: str = "") -> str:
    val = getattr(cfg, attr, None)
    if val is not None and str(val).strip() != "":
        return str(val).strip()
    env_val = os.getenv(attr, "")
    if env_val.strip() != "":
        return env_val.strip()
    return default


def resolve_storage_provider() -> str:
    """Resolve active object storage provider from config/env (`supabase`, `s3`, or `local`)."""
    explicit = _cfg_value("STORAGE_PROVIDER").lower()
    if explicit in ("supabase", "s3", "local"):
        return explicit

    if _cfg_value("S3_BUCKET_NAME") and _cfg_value("S3_ACCESS_KEY") and _cfg_value("S3_SECRET_KEY"):
        return "s3"
    if _cfg_value("SUPABASE_URL") and _cfg_value("SUPABASE_SERVICE_ROLE_KEY"):
        return "supabase"
    return "local"


def get_writable_uploads_dir(subdir: str = "") -> Path:
    """Return a writable uploads directory (avoiding read-only /var/task on Vercel)."""
    candidates: list[Path] = []
    if not os.getenv("VERCEL"):
        candidates.append(Path(__file__).parent.parent.parent / "uploads")
    candidates.append(Path(tempfile.gettempdir()) / "uploads")

    for base in candidates:
        target = base / subdir if subdir else base
        try:
            target.mkdir(parents=True, exist_ok=True)
            if os.access(target, os.W_OK):
                return target
        except Exception:
            continue

    fallback = Path("/tmp/uploads") / subdir if subdir else Path("/tmp/uploads")
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def persist_local_upload(
    content: bytes,
    filename: str,
    public_url: Optional[str] = None,
    subdir: str = "",
) -> Optional[str]:
    """Write uploaded bytes to writable local/tmp storage when needed. Return path string or None."""
    try:
        dest = get_writable_uploads_dir(subdir) / filename
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content)
        return str(dest)
    except OSError as exc:
        if public_url:
            logger.warning("Local upload cache skipped for %s (%s); remote URL preserved.", filename, exc)
            return None
        raise HTTPException(500, f"Failed to persist uploaded file locally: {exc}")


# ---------------------------------------------------------------------------
# Zero-dependency AWS Signature V4 S3/R2 REST adapter
# ---------------------------------------------------------------------------

def _sigv4_sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sigv4_signing_key(secret_key: str, date_stamp: str, region: str, service: str = "s3") -> bytes:
    k_date = _sigv4_sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sigv4_sign(k_date, region)
    k_service = _sigv4_sign(k_region, service)
    return _sigv4_sign(k_service, "aws4_request")


def build_s3_signed_headers(
    method: str,
    url: str,
    *,
    region: str,
    access_key: str,
    secret_key: str,
    payload: bytes = b"",
    content_type: Optional[str] = None,
    cache_control: Optional[str] = None,
    amz_dt: Optional[datetime] = None,
) -> dict[str, str]:
    """Generate AWS Signature Version 4 headers for S3/R2/MinIO REST calls."""
    now = amz_dt or datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")

    parsed = urllib.parse.urlsplit(url)
    host = parsed.netloc
    canonical_uri = urllib.parse.quote(parsed.path or "/", safe="/-_.~")
    canonical_querystring = parsed.query
    payload_hash = hashlib.sha256(payload).hexdigest()

    headers_to_sign: dict[str, str] = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if cache_control:
        headers_to_sign["cache-control"] = cache_control
    if content_type:
        headers_to_sign["content-type"] = content_type

    sorted_keys = sorted(headers_to_sign.keys())
    canonical_headers = "".join(f"{k}:{headers_to_sign[k]}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)

    canonical_request = "\n".join([
        method.upper(),
        canonical_uri,
        canonical_querystring,
        canonical_headers,
        signed_headers,
        payload_hash,
    ])
    credential_scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        credential_scope,
        hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
    ])
    signing_key = _sigv4_signing_key(secret_key, date_stamp, region, "s3")
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    out_headers = {
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
        "Authorization": (
            f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        ),
    }
    if content_type:
        out_headers["Content-Type"] = content_type
    if cache_control:
        out_headers["Cache-Control"] = cache_control
    return out_headers


def _s3_settings() -> dict:
    region = _cfg_value("S3_REGION", "auto") or "auto"
    bucket_name = _cfg_value("S3_BUCKET_NAME")
    access_key = _cfg_value("S3_ACCESS_KEY")
    secret_key = _cfg_value("S3_SECRET_KEY")
    endpoint = _cfg_value("S3_ENDPOINT_URL")
    if not endpoint:
        aws_region = "us-east-1" if region == "auto" else region
        endpoint = f"https://s3.{aws_region}.amazonaws.com"
    endpoint = endpoint.rstrip("/")
    public_base = _cfg_value("S3_PUBLIC_BASE_URL").rstrip("/")

    raw_path_style = getattr(cfg, "S3_FORCE_PATH_STYLE", None)
    if raw_path_style is None:
        raw_path_style = os.getenv("S3_FORCE_PATH_STYLE", "true").lower() == "true"

    return {
        "endpoint": endpoint,
        "region": region,
        "bucket_name": bucket_name,
        "access_key": access_key,
        "secret_key": secret_key,
        "public_base": public_base,
        "force_path_style": bool(raw_path_style),
    }


def _s3_object_url(s3: dict, object_key: str) -> str:
    clean_key = object_key.lstrip("/")
    if s3["force_path_style"]:
        return f"{s3['endpoint']}/{s3['bucket_name']}/{clean_key}"
    parsed = urllib.parse.urlsplit(s3["endpoint"])
    return f"{parsed.scheme}://{s3['bucket_name']}.{parsed.netloc}/{clean_key}"


def _upload_to_s3(
    content: bytes,
    filename: str,
    content_type: str,
    *,
    bucket: str,
    label: str,
    cache_control: str = "public, max-age=31536000, immutable",
) -> Optional[str]:
    s3 = _s3_settings()
    is_vercel = bool(os.getenv("VERCEL"))
    if not s3["bucket_name"] or not s3["access_key"] or not s3["secret_key"]:
        logger.warning("S3 Storage skipped: missing S3_BUCKET_NAME, S3_ACCESS_KEY, or S3_SECRET_KEY")
        if is_vercel:
            raise HTTPException(
                500,
                f"{label.capitalize()} S3 storage is not configured (missing S3_BUCKET_NAME/S3_ACCESS_KEY/S3_SECRET_KEY).",
            )
        return None

    object_key = f"{bucket.strip('/')}/{filename.lstrip('/')}" if bucket else filename.lstrip("/")
    put_url = _s3_object_url(s3, object_key)
    ct = content_type or "application/octet-stream"
    headers = build_s3_signed_headers(
        "PUT",
        put_url,
        region=s3["region"],
        access_key=s3["access_key"],
        secret_key=s3["secret_key"],
        payload=content,
        content_type=ct,
        cache_control=cache_control,
    )
    req = urllib.request.Request(put_url, data=content, headers=headers, method="PUT")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            if resp.status not in (200, 201, 204):
                raise RuntimeError(f"Unexpected S3 HTTP status {resp.status}")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        err_detail = f"HTTP {exc.code}: {body}"
        logger.error("S3 upload failed for %s: %s", object_key, err_detail)
        if is_vercel:
            raise HTTPException(502, f"Failed to persist {label} to S3 storage ({err_detail}).")
        return None
    except Exception as exc:
        logger.error("S3 upload error for %s: %s", object_key, exc)
        if is_vercel:
            raise HTTPException(502, f"Failed to persist {label} to S3 storage ({exc}).")
        return None

    if s3["public_base"]:
        return f"{s3['public_base']}/{object_key}"
    return put_url


def _extract_s3_key(public_url: str, s3: dict, default_bucket: str) -> Optional[str]:
    clean = public_url.split("?", 1)[0]
    if s3["public_base"] and clean.startswith(s3["public_base"] + "/"):
        return clean[len(s3["public_base"]) + 1 :].lstrip("/")

    path_prefix = f"{s3['endpoint']}/{s3['bucket_name']}/"
    if clean.startswith(path_prefix):
        return clean[len(path_prefix) :].lstrip("/")

    parsed = urllib.parse.urlsplit(clean)
    ep_parsed = urllib.parse.urlsplit(s3["endpoint"])
    if s3["bucket_name"] and parsed.netloc == f"{s3['bucket_name']}.{ep_parsed.netloc}":
        return parsed.path.lstrip("/")

    # Fallback when URL shares endpoint host or bucket subpath
    marker = f"/{s3['bucket_name']}/"
    if s3["bucket_name"] and marker in parsed.path:
        return parsed.path.split(marker, 1)[1].lstrip("/")
    if default_bucket and f"/{default_bucket}/" in parsed.path:
        return f"{default_bucket}/{parsed.path.split(f'/{default_bucket}/', 1)[1].lstrip('/')}"
    return None


def _delete_from_s3(public_url: str, default_bucket: str) -> None:
    s3 = _s3_settings()
    if not s3["bucket_name"] or not s3["access_key"] or not s3["secret_key"]:
        return
    object_key = _extract_s3_key(public_url, s3, default_bucket)
    if not object_key:
        return
    del_url = _s3_object_url(s3, object_key)
    headers = build_s3_signed_headers(
        "DELETE",
        del_url,
        region=s3["region"],
        access_key=s3["access_key"],
        secret_key=s3["secret_key"],
        payload=b"",
    )
    req = urllib.request.Request(del_url, headers=headers, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=10):
            pass
    except Exception as exc:
        logger.warning("Failed to delete S3 object %s: %s", object_key, exc)


# ---------------------------------------------------------------------------
# Supabase Storage REST adapter
# ---------------------------------------------------------------------------

def _upload_to_supabase(
    content: bytes,
    filename: str,
    content_type: str,
    *,
    bucket: str,
    label: str,
    cache_control: str = "public, max-age=31536000, immutable",
) -> Optional[str]:
    base_url = _cfg_value("SUPABASE_URL").rstrip("/")
    service_key = _cfg_value("SUPABASE_SERVICE_ROLE_KEY")
    is_vercel = bool(os.getenv("VERCEL"))
    if not base_url or not service_key:
        logger.warning("Supabase Storage skipped: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing")
        if is_vercel:
            raise HTTPException(
                500,
                f"{label.capitalize()} storage is not configured (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY).",
            )
        return None

    clean_name = filename.lstrip("/")
    obj_url = f"{base_url}/storage/v1/object/{bucket}/{clean_name}"
    headers = {
        "Authorization": f"Bearer {service_key}",
        "apikey": service_key,
        "Content-Type": content_type or "application/octet-stream",
        "Cache-Control": cache_control or "public, max-age=31536000, immutable",
        "x-upsert": "true",
    }

    def _put() -> bool:
        req = urllib.request.Request(obj_url, data=content, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status in (200, 201)

    err_detail = "unexpected storage response"
    try:
        if _put():
            return f"{base_url}/storage/v1/object/public/{bucket}/{clean_name}"
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:300]
        err_detail = f"HTTP {exc.code}: {body}"
        logger.error("Supabase Storage upload failed for %s: %s", clean_name, err_detail)
        if exc.code in (400, 404):
            try:
                bucket_req = urllib.request.Request(
                    f"{base_url}/storage/v1/bucket",
                    data=json.dumps({"id": bucket, "name": bucket, "public": False}).encode("utf-8"),
                    headers={
                        "Authorization": f"Bearer {service_key}",
                        "apikey": service_key,
                        "Content-Type": "application/json",
                    },
                    method="POST",
                )
                urllib.request.urlopen(bucket_req, timeout=10).read()
                if _put():
                    return f"{base_url}/storage/v1/object/public/{bucket}/{clean_name}"
            except urllib.error.HTTPError as retry_exc:
                retry_body = retry_exc.read().decode("utf-8", errors="replace")[:300]
                err_detail = f"HTTP {retry_exc.code}: {retry_body}"
                logger.error("Supabase Storage bucket create/retry failed for %s: %s", clean_name, err_detail)
            except Exception as retry_exc:
                err_detail = str(retry_exc)
                logger.error("Supabase Storage bucket create/retry failed for %s: %s", clean_name, err_detail)
    except Exception as exc:
        err_detail = str(exc)
        logger.error("Supabase Storage upload error for %s: %s", clean_name, err_detail)

    if is_vercel:
        raise HTTPException(502, f"Failed to persist {label} to Supabase Storage ({err_detail}).")
    return None


def _delete_from_supabase(public_url: str, default_bucket: str) -> None:
    base_url = _cfg_value("SUPABASE_URL").rstrip("/")
    service_key = _cfg_value("SUPABASE_SERVICE_ROLE_KEY")
    if not base_url or not service_key:
        return

    marker = "/storage/v1/object/public/"
    if marker not in public_url:
        return
    tail = public_url.split(marker, 1)[1].split("?", 1)[0].lstrip("/")
    if "/" not in tail:
        return
    bucket, obj_path = tail.split("/", 1)
    bucket = bucket or default_bucket
    del_url = f"{base_url}/storage/v1/object/{bucket}/{obj_path}"
    req = urllib.request.Request(
        del_url,
        headers={"Authorization": f"Bearer {service_key}", "apikey": service_key},
        method="DELETE",
    )
    try:
        with urllib.request.urlopen(req, timeout=10):
            pass
    except Exception as exc:
        logger.warning("Failed to delete remote Supabase object %s: %s", obj_path, exc)


# ---------------------------------------------------------------------------
# Unified public API + backward-compatible aliases
# ---------------------------------------------------------------------------

def upload_file_to_storage(
    content: bytes,
    filename: str,
    content_type: str,
    bucket: str = "blueprints",
    label: str = "file",
    cache_control: str = "public, max-age=31536000, immutable",
) -> Optional[str]:
    """Upload bytes to the configured storage provider (`supabase` | `s3` | `local`)."""
    provider = resolve_storage_provider()
    if provider == "s3":
        return _upload_to_s3(
            content, filename, content_type, bucket=bucket, label=label, cache_control=cache_control
        )
    if provider == "supabase":
        return _upload_to_supabase(
            content, filename, content_type, bucket=bucket, label=label, cache_control=cache_control
        )
    return None


def delete_file_from_storage(public_url: Optional[str], default_bucket: str = "documents") -> None:
    """Best-effort delete of a stored object across local disk, Supabase Storage, or S3/R2."""
    if not public_url or not isinstance(public_url, str):
        return

    if public_url.startswith("/uploads/"):
        rel = public_url[len("/uploads/"):].lstrip("/")
        try:
            target = get_writable_uploads_dir() / rel
            if target.is_file():
                target.unlink(missing_ok=True)
        except Exception as exc:
            logger.warning("Failed to delete local upload %s: %s", rel, exc)
        return

    if not public_url.startswith(("http://", "https://")):
        return

    if "/storage/v1/object/public/" in public_url:
        _delete_from_supabase(public_url, default_bucket)
        return

    provider = resolve_storage_provider()
    if provider == "s3" or _cfg_value("S3_BUCKET_NAME"):
        _delete_from_s3(public_url, default_bucket)


def upload_to_supabase_storage(
    content: bytes,
    filename: str,
    content_type: str,
    bucket: str = "blueprints",
    label: str = "file",
    cache_control: str = "public, max-age=31536000, immutable",
) -> Optional[str]:
    """Backwards-compatible entry point delegating to the configured STORAGE_PROVIDER."""
    return upload_file_to_storage(
        content, filename, content_type, bucket=bucket, label=label, cache_control=cache_control
    )


def delete_from_supabase_storage(public_url: Optional[str], default_bucket: str = "documents") -> None:
    """Backwards-compatible entry point delegating to provider-agnostic deletion."""
    delete_file_from_storage(public_url, default_bucket=default_bucket)
