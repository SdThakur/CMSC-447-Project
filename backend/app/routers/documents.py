"""
routers/documents.py — Construction Document Management & Database/Cloud Storage
  GET    /api/documents            (List project-scoped documents from DB)
  POST   /api/documents/upload     (Upload file to Supabase Storage / local uploads, record in DB)
  DELETE /api/documents/:id        (Delete document from DB, disk, and remote storage)
  GET    /api/documents/:id/file   (Authenticated stream/download of document file)
"""
import io
import logging
import re
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from fastapi.responses import FileResponse, StreamingResponse

from ..auth import get_current_user
from ..database import execute_query, execute_one, execute_write, add_audit_log
from ..permissions import can_user_access_project, has_permission
from ..services.storage import (
    delete_from_supabase_storage,
    get_writable_uploads_dir,
    persist_local_upload,
    upload_to_supabase_storage,
)
from ..services.file_signing import server_download_url
from ..sio import sio

logger = logging.getLogger(__name__)

router = APIRouter(tags=["documents"])

MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
DISALLOWED_EXTENSIONS = {
    ".html", ".htm", ".svg", ".js", ".mjs", ".xhtml",
    ".exe", ".bat", ".cmd", ".ps1", ".sh", ".vbs", ".msi",
}

UPLOADS_DIR = get_writable_uploads_dir()


def _format_file_size(size_bytes: int) -> str:
    if not size_bytes:
        return "0 B"
    size_val = float(size_bytes)
    for unit in ["B", "KB", "MB", "GB"]:
        if size_val < 1024:
            return f"{size_val:.1f} {unit}" if unit != "B" else f"{int(size_val)} B"
        size_val /= 1024
    return f"{size_val:.1f} TB"


def _decorate_doc(doc: dict) -> dict:
    item = dict(doc)
    item["sizeFormatted"] = _format_file_size(item.get("file_size_bytes") or 0)
    item["storage_url"] = item.get("file_url") or ""
    item["url"] = f"/api/documents/{item['id']}/file"
    return item


def _require_doc_access(user: dict, doc: dict) -> None:
    pid = doc.get("project_id")
    if pid:
        if not can_user_access_project(user, str(pid)):
            raise HTTPException(403, "Access forbidden for this document.")
    elif user.get("role") not in ("admin", "owner") or user.get("is_demo"):
        raise HTTPException(403, "Access forbidden for this document.")


@router.get("/api/documents")
def list_documents(
    project_id: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    """Fetch construction documents scoped strictly to the authorized project."""
    conditions = []
    params = {}

    if project_id:
        if not can_user_access_project(current_user, project_id):
            raise HTTPException(403, "Access forbidden for this project.")
        conditions.append("CAST(project_id AS TEXT)=:pid")
        params["pid"] = str(project_id)
    if category and category.lower() != "all":
        conditions.append("LOWER(category) = LOWER(:cat)")
        params["cat"] = category

    where_clause = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    sql = f"SELECT * FROM documents {where_clause} ORDER BY created_at DESC"
    docs = execute_query(sql, params)

    if not project_id:
        role = current_user.get("role")
        docs = [
            d for d in docs
            if (d.get("project_id") and can_user_access_project(current_user, str(d["project_id"])))
            or (not d.get("project_id") and role in ("admin", "owner") and not current_user.get("is_demo"))
        ]

    return [_decorate_doc(d) for d in docs]


@router.post("/api/documents/upload", status_code=201)
async def upload_document(
    file: UploadFile = File(...),
    name: Optional[str] = Form(None),
    category: str = Form("General"),
    project_id: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user),
):
    """Persist a document to Supabase Storage (or local uploads in dev) and record project metadata in DB."""
    if not has_permission(current_user, "document.manage"):
        raise HTTPException(403, "Forbidden: Your role cannot upload project documents.")

    pid = str(project_id or "").strip()
    if not pid:
        raise HTTPException(400, "project_id is required to upload a project document.")
    if not can_user_access_project(current_user, pid):
        raise HTTPException(403, "Access forbidden for this project.")

    if not file or not file.filename:
        raise HTTPException(400, "No file provided for upload.")

    ext = Path(file.filename).suffix.lower()
    if ext in DISALLOWED_EXTENSIONS:
        raise HTTPException(415, f"File type '{ext}' is not allowed for security reasons.")

    content = await file.read()
    file_size = len(content)
    if file_size == 0:
        raise HTTPException(400, "Uploaded file is empty.")
    if file_size > MAX_DOCUMENT_BYTES:
        raise HTTPException(413, "Document exceeds the 25 MB maximum upload size.")

    safe_name = (name or "").strip() or Path(file.filename).stem
    filename = f"doc-{int(datetime.now().timestamp()*1000)}-{uuid.uuid4().hex[:6]}{ext}"

    # Persist remotely in Supabase Storage first when configured (required in serverless)
    public_url = upload_to_supabase_storage(
        content,
        filename,
        file.content_type or "application/octet-stream",
        bucket="documents",
        label="document",
    )

    local_path = persist_local_upload(content, filename, public_url=public_url)
    stored_path = local_path or str(UPLOADS_DIR / filename)

    doc_id = f"doc-{uuid.uuid4().hex[:8]}"
    stored_url = public_url or f"/uploads/{filename}"
    now = datetime.now(timezone.utc).isoformat()
    uploader_name = current_user.get("name") or "User"
    uploader_id = current_user.get("id")

    sql = """
        INSERT INTO documents (
            id, project_id, name, file_name, file_path, file_url,
            file_size_bytes, file_type, category, uploaded_by, uploaded_by_id, created_at
        ) VALUES (
            :id, :pid, :name, :fname, :fpath, :furl,
            :size, :ftype, :cat, :up_by, :up_id, :now
        )
    """
    execute_write(sql, {
        "id": doc_id,
        "pid": pid,
        "name": safe_name,
        "fname": filename,
        "fpath": stored_path,
        "furl": stored_url,
        "size": file_size,
        "ftype": file.content_type or ext.replace(".", "").upper() or "FILE",
        "cat": category,
        "up_by": uploader_name,
        "up_id": uploader_id,
        "now": now,
    })

    add_audit_log(
        action="DOCUMENT_UPLOADED",
        project_id=pid,
        user_id=uploader_id,
        user_name=uploader_name,
        user_role=current_user.get("role", "admin"),
        user_company=current_user.get("company"),
        new_value=safe_name,
        details=f"Document \"{safe_name}\" ({category}) uploaded to project",
    )

    created_raw = execute_one("SELECT * FROM documents WHERE id=:id", {"id": doc_id})
    created_doc = _decorate_doc(created_raw) if created_raw else None

    if created_doc:
        await sio.emit("document:created", created_doc, room=f"project:{pid}")

    return created_doc


@router.delete("/api/documents/{doc_id}")
async def delete_document(
    doc_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Delete a document record from DB, local uploads, and Supabase Storage."""
    if not has_permission(current_user, "document.manage"):
        raise HTTPException(403, "Forbidden: Your role cannot delete project documents.")

    doc = execute_one("SELECT * FROM documents WHERE id=:id", {"id": doc_id})
    if not doc:
        raise HTTPException(404, "Document not found")

    if doc.get("project_id"):
        if not can_user_access_project(current_user, str(doc["project_id"])):
            raise HTTPException(403, "Access forbidden for this project document.")
    elif current_user.get("role") != "admin":
        raise HTTPException(403, "Only Administrators can delete unattached legacy documents.")

    fp = doc.get("file_path")
    if fp and Path(fp).exists():
        try:
            Path(fp).unlink(missing_ok=True)
        except Exception:
            pass

    delete_from_supabase_storage(doc.get("file_url"), default_bucket="documents")
    execute_write("DELETE FROM documents WHERE id=:id", {"id": doc_id})

    pid = doc.get("project_id")
    add_audit_log(
        action="DOCUMENT_DELETED",
        project_id=pid,
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        user_company=current_user.get("company"),
        old_value=doc.get("name"),
        details=f"Document \"{doc.get('name')}\" was deleted",
    )

    if pid:
        await sio.emit("document:deleted", {"id": doc_id, "project_id": pid}, room=f"project:{pid}")
    else:
        await sio.emit("document:deleted", {"id": doc_id})
    return {"message": "Document deleted successfully", "id": doc_id}


@router.get("/api/documents/{doc_id}/file")
def download_document(
    doc_id: str,
    download: int = Query(0),
    current_user: dict = Depends(get_current_user),
):
    """Authenticated stream/download for a project document (local disk or remote Supabase Storage)."""
    doc = execute_one("SELECT * FROM documents WHERE id=:id", {"id": doc_id})
    if not doc:
        raise HTTPException(404, "Document not found")

    _require_doc_access(current_user, doc)

    safe_fname = re.sub(r'["\r\n]', "", str(doc.get("file_name") or doc.get("name") or "document"))
    disposition = "attachment" if download else "inline"
    raw_ftype = str(doc.get("file_type") or "")
    media_type = raw_ftype if "/" in raw_ftype else "application/octet-stream"

    fp = doc.get("file_path")
    if fp and Path(fp).is_file():
        return FileResponse(
            fp,
            filename=safe_fname,
            media_type=media_type,
            content_disposition_type=disposition,
        )

    remote_url = doc.get("file_url")
    fetch_url = server_download_url(remote_url) if isinstance(remote_url, str) else None
    if fetch_url:
        try:
            with urllib.request.urlopen(fetch_url, timeout=20) as resp:
                data = resp.read()
                resp_ct = resp.headers.get("Content-Type") or media_type
            return StreamingResponse(
                io.BytesIO(data),
                media_type=resp_ct,
                headers={"Content-Disposition": f'{disposition}; filename="{safe_fname}"'},
            )
        except Exception:
            logger.exception("Document %s download from storage failed", doc_id)
            raise HTTPException(502, "Unable to retrieve document file from storage.")

    raise HTTPException(404, "Document file not found on server")
