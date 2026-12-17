"""
routers/rbac.py — Dynamic Role-Based Access Control (RBAC) Matrix endpoints:
  GET  /api/rbac/permissions       (Authenticated read of effective matrix + metadata)
  PUT  /api/rbac/permissions       (Admin-only update persisted to DB & broadcast live)
  POST /api/rbac/permissions/reset (Admin-only restore of canonical defaults)
"""
import json
from typing import Any, List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import get_current_user
from ..database import add_audit_log
from ..permissions import (
    CAPABILITY_GROUPS,
    DEFAULT_CAPABILITY_MATRIX,
    ROLE_LABELS,
    get_effective_role_permissions,
    has_permission,
    reset_role_permissions_matrix,
    save_role_permissions_matrix,
)
from ..sio import sio

router = APIRouter(tags=["rbac"])


class RbacMatrixPayload(BaseModel):
    permissions: List[dict[str, Any]]


@router.get("/api/rbac/permissions")
def get_rbac_permissions(current_user: dict = Depends(get_current_user)):
    """Return the active 6-role × 14-capability permission matrix and metadata."""
    return {
        "permissions": get_effective_role_permissions(),
        "defaults": DEFAULT_CAPABILITY_MATRIX,
        "groups": CAPABILITY_GROUPS,
        "roleLabels": ROLE_LABELS,
    }


@router.put("/api/rbac/permissions")
async def update_rbac_permissions(
    payload: RbacMatrixPayload,
    current_user: dict = Depends(get_current_user),
):
    """Persist updated RBAC matrix rows to DB (Facility Administrator only)."""
    if not has_permission(current_user, "system.admin") and current_user.get("role") != "admin":
        raise HTTPException(403, "Forbidden: Only Facility Administrators can modify Role Permissions.")

    if not payload.permissions:
        raise HTTPException(400, "permissions list cannot be empty.")

    updated = save_role_permissions_matrix(
        payload.permissions,
        updated_by=current_user.get("email") or current_user.get("name") or "admin",
    )

    add_audit_log(
        action="RBAC_UPDATED",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        user_company=current_user.get("company"),
        new_value=json.dumps({r["role"]: r for r in updated})[:200],
        details="Updated Role-Based Access Control permissions matrix.",
    )

    await sio.emit("rbac:updated", {"permissions": updated})
    return {
        "permissions": updated,
        "groups": CAPABILITY_GROUPS,
        "roleLabels": ROLE_LABELS,
    }


@router.post("/api/rbac/permissions/reset")
async def reset_rbac_permissions(current_user: dict = Depends(get_current_user)):
    """Restore canonical default RBAC matrix (Facility Administrator only)."""
    if not has_permission(current_user, "system.admin") and current_user.get("role") != "admin":
        raise HTTPException(403, "Forbidden: Only Facility Administrators can reset Role Permissions.")

    reset_rows = reset_role_permissions_matrix()

    add_audit_log(
        action="RBAC_RESET",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        user_company=current_user.get("company"),
        details="Restored Role Permissions matrix to canonical defaults.",
    )

    await sio.emit("rbac:updated", {"permissions": reset_rows})
    return {
        "permissions": reset_rows,
        "groups": CAPABILITY_GROUPS,
        "roleLabels": ROLE_LABELS,
    }
