"""routers/files.py — Serve uploaded files through short-lived signed links (see services/file_signing.py)."""
import mimetypes

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, RedirectResponse

from ..services.file_signing import local_path_for_ref, supabase_signed_download_url, verify_link

router = APIRouter(tags=["files"])

# Signed links are per-user capabilities: keep them out of shared caches.
_PRIVATE_CACHE = {"Cache-Control": "private, max-age=600", "Referrer-Policy": "no-referrer"}

# The browser may reuse a cached redirect for up to 600s, so the Supabase link it
# points at must stay valid for longer than that.
_REDIRECT_MAX_AGE = 600
_SUPABASE_LINK_TTL = _REDIRECT_MAX_AGE + 300
_REDIRECT_CACHE = {"Cache-Control": f"private, max-age={_REDIRECT_MAX_AGE}", "Referrer-Policy": "no-referrer"}


@router.get("/api/files/raw")
def serve_signed_file(
    ref: str = Query(..., max_length=1024),
    exp: int = Query(...),
    sig: str = Query(..., max_length=128),
):
    if not verify_link(ref, exp, sig):
        raise HTTPException(403, "This file link has expired or is invalid. Reload the page to get a new one.")

    kind, _, value = ref.partition(":")
    if kind == "sb" and value:
        target = supabase_signed_download_url(value, expires_in=_SUPABASE_LINK_TTL)
        if not target:
            raise HTTPException(404, "File not found in storage")
        return RedirectResponse(target, status_code=302, headers=_REDIRECT_CACHE)

    if kind == "local" and value:
        path = local_path_for_ref(value)
        if not path:
            raise HTTPException(404, "File not found")
        media_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        return FileResponse(str(path), media_type=media_type, headers=_PRIVATE_CACHE)

    raise HTTPException(400, "Unsupported file reference")
