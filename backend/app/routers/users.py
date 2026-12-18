"""routers/users.py — GET /api/users, GET /api/users/{user_id}, DELETE /api/users/{user_id}"""
from fastapi import APIRouter, Depends, HTTPException
from ..auth import get_current_user, sanitize_avatar_url, invalidate_team_and_lookup_caches
from .team import can_see_contact_details
from ..database import execute_query, execute_one, execute_write, add_audit_log

router = APIRouter(prefix="/api/users", tags=["users"])

USER_LIST_COLUMNS = """
    id, name, email, role, company, company_id, phone, avatar_url,
    status, trade, presence, presence_text, created_at, updated_at
"""


def _serialize_public_user(u: dict, viewer: dict) -> dict:
    row = dict(u)
    row.pop("password_hash", None)
    row["avatar_url"] = sanitize_avatar_url(row.get("id"), row.get("avatar_url"))
    if not can_see_contact_details(viewer) and str(row.get("id")) != str(viewer.get("id")):
        row.pop("email", None)
        row.pop("phone", None)
    return row


@router.get("")
def list_users(current_user: dict = Depends(get_current_user)):
    users = execute_query(f"SELECT {USER_LIST_COLUMNS} FROM users ORDER BY name ASC")
    return [_serialize_public_user(u, current_user) for u in users]


@router.get("/{user_id}")
def get_user(user_id: str, current_user: dict = Depends(get_current_user)):
    user = execute_one(f"SELECT {USER_LIST_COLUMNS} FROM users WHERE id=:id", {"id": user_id})
    if not user:
        raise HTTPException(404, "User not found")
    return _serialize_public_user(user, current_user)


@router.delete("/{user_id}")
def delete_user(user_id: str, current_user: dict = Depends(get_current_user)):
    if current_user.get("role") != "admin":
        raise HTTPException(403, "Only administrators can delete users.")

    target = execute_one("SELECT id, name, email FROM users WHERE id=:id", {"id": user_id})
    if not target:
        raise HTTPException(404, "User not found")

    execute_write("DELETE FROM users WHERE id=:id", {"id": user_id})
    invalidate_team_and_lookup_caches()

    add_audit_log(
        action="USER_DELETED",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role", "admin"),
        old_value=target.get("name"),
        details=f"User {target.get('name')} ({target.get('email')}) deleted by admin",
    )

    return {"message": f"User {target.get('name')} deleted successfully.", "id": user_id}
