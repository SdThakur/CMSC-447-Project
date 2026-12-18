"""
permissions.py — Role-based access control engine and dynamic permission matrix.

Supports:
  - 6 canonical construction field roles
  - 14 granular capabilities across 4 functional domains
  - Database-backed RBAC overrides (`role_permissions` table) merged cleanly
    over canonical defaults, with in-memory cache keyed by active DB URL
  - Project membership scoping (`can_user_access_project`)
  - Pin scoping (`can_user_access_pin`)
  - Dynamic workflow transition checks (`validate_status_transition`)
"""
import json
from datetime import datetime, timezone
from typing import Optional

from .config import settings
from .database import engine, execute_one, execute_query, execute_write
from sqlalchemy import text


CANONICAL_ROLE_ORDER = (
    "admin",
    "general_contractor",
    "architect",
    "field_inspector",
    "sub_contractor",
    "owner",
)

ROLE_LABELS = {
    "admin": "Facility Administrator",
    "general_contractor": "General Contractor",
    "architect": "Architect / Engineer",
    "field_inspector": "Field Inspector",
    "sub_contractor": "Trade Subcontractor",
    "owner": "Owner Representative",
}

CAPABILITY_GROUPS = [
    {
        "id": "blueprints",
        "title": "Blueprints & Field Capture",
        "capabilities": [
            {
                "key": "viewBlueprints",
                "label": "View Blueprints",
                "description": "Open floor plans, inspect drawing layers, and read punch details.",
            },
            {
                "key": "dropPins",
                "label": "Drop Pins",
                "description": "Place spatial punch markers and log new field deficiencies.",
            },
            {
                "key": "manageMarkups",
                "label": "Draw Markups",
                "description": "Add or remove redline clouds, callouts, and measurements on sheets.",
            },
            {
                "key": "uploadPhotos",
                "label": "Upload Photos",
                "description": "Attach inspection issues and proof-of-completion site photos.",
            },
        ],
    },
    {
        "id": "lifecycle",
        "title": "Punch Lifecycle & Collaboration",
        "capabilities": [
            {
                "key": "updateWorkStatus",
                "label": "Update Work Status",
                "description": "Advance assigned punch items from Open to In Progress and Review.",
            },
            {
                "key": "assignPunches",
                "label": "Assign Subs & Leads",
                "description": "Delegate punch items to subcontractors, trade leads, and due dates.",
            },
            {
                "key": "approvePunches",
                "label": "Approve Signoffs",
                "description": "Review contractor submissions and promote or reject remediation.",
            },
            {
                "key": "closeAndDeletePins",
                "label": "Close & Delete Pins",
                "description": "Perform final punch closeout and permanently delete punch records.",
            },
            {
                "key": "postComments",
                "label": "Post Comments",
                "description": "Write threaded field notes, questions, and directives on items.",
            },
        ],
    },
    {
        "id": "documents",
        "title": "Documents & Reporting",
        "capabilities": [
            {
                "key": "editDocs",
                "label": "Upload Docs",
                "description": "Upload and remove project RFIs, submittals, specs, and closeout files.",
            },
            {
                "key": "manageBlueprints",
                "label": "Upload Drawing Sets",
                "description": "Ingest multi-page PDF/image blueprints and publish sheet revisions.",
            },
            {
                "key": "exportReports",
                "label": "Export PDF & CSV",
                "description": "Download annotated blueprint PDFs, Excel workbooks, and CSV logs.",
            },
        ],
    },
    {
        "id": "admin",
        "title": "Team & System Admin",
        "capabilities": [
            {
                "key": "manageTeam",
                "label": "Invite & Manage Team",
                "description": "Invite members, manage subcontractors, and edit project roster scope.",
            },
            {
                "key": "adminSettings",
                "label": "Admin Settings",
                "description": "Approve accounts, clear audit logs, create projects, and edit RBAC.",
                "lockedRoles": ["admin"],
            },
        ],
    },
]

CAPABILITY_KEYS = tuple(
    cap["key"]
    for group in CAPABILITY_GROUPS
    for cap in group["capabilities"]
)

# Canonical default matrix (single source of truth matching frontend rbac.js)
DEFAULT_CAPABILITY_MATRIX = [
    {
        "role": "admin",
        "label": "Facility Administrator",
        "viewBlueprints": True,
        "dropPins": True,
        "manageMarkups": True,
        "uploadPhotos": True,
        "updateWorkStatus": True,
        "assignPunches": True,
        "approvePunches": True,
        "closeAndDeletePins": True,
        "postComments": True,
        "editDocs": True,
        "manageBlueprints": True,
        "exportReports": True,
        "manageTeam": True,
        "adminSettings": True,
    },
    {
        "role": "general_contractor",
        "label": "General Contractor",
        "viewBlueprints": True,
        "dropPins": True,
        "manageMarkups": True,
        "uploadPhotos": True,
        "updateWorkStatus": True,
        "assignPunches": True,
        "approvePunches": True,
        "closeAndDeletePins": False,
        "postComments": True,
        "editDocs": True,
        "manageBlueprints": True,
        "exportReports": True,
        "manageTeam": True,
        "adminSettings": False,
    },
    {
        "role": "architect",
        "label": "Architect / Engineer",
        "viewBlueprints": True,
        "dropPins": True,
        "manageMarkups": True,
        "uploadPhotos": True,
        "updateWorkStatus": True,
        "assignPunches": False,
        "approvePunches": False,
        "closeAndDeletePins": False,
        "postComments": True,
        "editDocs": True,
        "manageBlueprints": False,
        "exportReports": True,
        "manageTeam": False,
        "adminSettings": False,
    },
    {
        "role": "field_inspector",
        "label": "Field Inspector",
        "viewBlueprints": True,
        "dropPins": True,
        "manageMarkups": True,
        "uploadPhotos": True,
        "updateWorkStatus": True,
        "assignPunches": False,
        "approvePunches": False,
        "closeAndDeletePins": False,
        "postComments": True,
        "editDocs": False,
        "manageBlueprints": False,
        "exportReports": False,
        "manageTeam": False,
        "adminSettings": False,
    },
    {
        "role": "sub_contractor",
        "label": "Trade Subcontractor",
        "viewBlueprints": True,
        "dropPins": False,
        "manageMarkups": False,
        "uploadPhotos": True,
        "updateWorkStatus": True,
        "assignPunches": False,
        "approvePunches": False,
        "closeAndDeletePins": False,
        "postComments": True,
        "editDocs": False,
        "manageBlueprints": False,
        "exportReports": False,
        "manageTeam": False,
        "adminSettings": False,
    },
    {
        "role": "owner",
        "label": "Owner Representative",
        "viewBlueprints": True,
        "dropPins": False,
        "manageMarkups": False,
        "uploadPhotos": False,
        "updateWorkStatus": False,
        "assignPunches": False,
        "approvePunches": False,
        "closeAndDeletePins": False,
        "postComments": True,
        "editDocs": False,
        "manageBlueprints": False,
        "exportReports": True,
        "manageTeam": False,
        "adminSettings": False,
    },
]

_DEFAULT_BY_ROLE = {row["role"]: row for row in DEFAULT_CAPABILITY_MATRIX}


def _capabilities_to_backend_perms(role: str, row: dict) -> set[str]:
    """Translate a UI capability boolean row into fine-grained backend permission strings."""
    perms: set[str] = set()
    if row.get("viewBlueprints"):
        perms.update({"project.view", "sheet.view", "pin.view"})
    if row.get("dropPins"):
        perms.add("pin.create")
    if row.get("manageMarkups"):
        perms.add("markup.manage")
    if row.get("uploadPhotos"):
        perms.add("photo.create")
    if row.get("updateWorkStatus"):
        if role == "sub_contractor":
            perms.update({"pin.update.assigned", "task.update.assigned"})
        else:
            perms.add("pin.update")
    if row.get("assignPunches"):
        perms.add("pin.assign")
    if row.get("approvePunches"):
        perms.add("pin.review.contractor")
    if row.get("closeAndDeletePins"):
        perms.update({"pin.close", "pin.delete"})
    if row.get("postComments"):
        perms.add("comment.create")
    if row.get("editDocs"):
        perms.add("document.manage")
    if row.get("manageBlueprints"):
        perms.add("sheet.manage")
    if row.get("exportReports"):
        perms.add("report.export")
    if row.get("manageTeam"):
        perms.update({"team.manage", "company.manage", "project.update", "task.manage"})
    if row.get("adminSettings"):
        perms.update({"system.admin", "project.create"})
    return perms



# Cache keyed by active DB connection string so temp test DBs never share stale overrides
_RBAC_CACHE: dict[str, list[dict]] = {}


def invalidate_rbac_cache() -> None:
    _RBAC_CACHE.clear()


def _normalize_row(role: str, raw: Optional[dict] = None) -> dict:
    base = dict(_DEFAULT_BY_ROLE[role])
    if isinstance(raw, dict):
        for key in CAPABILITY_KEYS:
            if key in raw:
                base[key] = bool(raw[key])
    # Safety lock: Facility Admin always retains system administration & blueprint read access
    if role == "admin":
        base["adminSettings"] = True
        base["viewBlueprints"] = True
    return base


def _ensure_role_permissions_table() -> None:
    """Create `role_permissions` table if a script/test invokes DB writes before full startup."""
    ddl = (
        """CREATE TABLE IF NOT EXISTS role_permissions (
            role TEXT PRIMARY KEY,
            permissions_json TEXT NOT NULL,
            updated_by TEXT,
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )"""
        if settings.use_postgres else
        """CREATE TABLE IF NOT EXISTS role_permissions (
            role TEXT PRIMARY KEY,
            permissions_json TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        )"""
    )
    with engine.connect() as conn:
        conn.execute(text(ddl))
        conn.commit()


def get_effective_role_permissions() -> list[dict]:
    """Return the 6-role × 14-capability matrix merged with persisted DB overrides."""
    cache_key = settings.effective_database_url
    cached = _RBAC_CACHE.get(cache_key)
    if cached is not None:
        return [dict(r) for r in cached]

    overrides: dict[str, dict] = {}
    try:
        rows = execute_query("SELECT role, permissions_json FROM role_permissions")
        for r in rows:
            role_key = str(r.get("role") or "").strip().lower()
            if role_key not in _DEFAULT_BY_ROLE:
                continue
            raw_json = r.get("permissions_json")
            parsed = json.loads(raw_json) if isinstance(raw_json, str) else raw_json
            if isinstance(parsed, dict):
                overrides[role_key] = parsed
    except Exception:
        # Table may not exist yet in unit-only test environments — fall back cleanly to defaults
        return [dict(r) for r in DEFAULT_CAPABILITY_MATRIX]

    merged = [_normalize_row(role, overrides.get(role)) for role in CANONICAL_ROLE_ORDER]
    _RBAC_CACHE[cache_key] = merged
    return [dict(r) for r in merged]


def save_role_permissions_matrix(matrix_rows: list[dict], updated_by: str = "admin") -> list[dict]:
    """Persist sanitized 6-role RBAC overrides to DB and refresh cache."""
    _ensure_role_permissions_table()
    incoming = {
        str(r.get("role") or "").strip().lower(): r
        for r in (matrix_rows or [])
        if isinstance(r, dict)
    }
    now = datetime.now(timezone.utc).isoformat()
    normalized = [_normalize_row(role, incoming.get(role)) for role in CANONICAL_ROLE_ORDER]

    upsert_sql = (
        """INSERT INTO role_permissions (role, permissions_json, updated_by, updated_at)
           VALUES (:role, :pjson, :uby, :now)
           ON CONFLICT (role) DO UPDATE SET
             permissions_json = EXCLUDED.permissions_json,
             updated_by = EXCLUDED.updated_by,
             updated_at = EXCLUDED.updated_at"""
        if settings.use_postgres else
        """INSERT INTO role_permissions (role, permissions_json, updated_by, updated_at)
           VALUES (:role, :pjson, :uby, :now)
           ON CONFLICT(role) DO UPDATE SET
             permissions_json = excluded.permissions_json,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at"""
    )

    for row in normalized:
        caps_only = {k: bool(row[k]) for k in CAPABILITY_KEYS}
        execute_write(
            upsert_sql,
            {
                "role": row["role"],
                "pjson": json.dumps(caps_only),
                "uby": updated_by,
                "now": now,
            },
        )

    _RBAC_CACHE[settings.effective_database_url] = normalized
    return [dict(r) for r in normalized]


def reset_role_permissions_matrix() -> list[dict]:
    """Clear persisted overrides and restore canonical default permissions."""
    try:
        _ensure_role_permissions_table()
        execute_write("DELETE FROM role_permissions")
    except Exception:
        pass
    invalidate_rbac_cache()
    return [dict(r) for r in DEFAULT_CAPABILITY_MATRIX]


def get_effective_backend_permissions(role: Optional[str]) -> set[str]:
    """Return the effective backend permission set for a user role."""
    role_key = str(role or "").strip().lower()
    if not role_key or role_key not in _DEFAULT_BY_ROLE:
        return set()
    matrix = get_effective_role_permissions()
    row = next((r for r in matrix if r["role"] == role_key), _DEFAULT_BY_ROLE[role_key])
    return _capabilities_to_backend_perms(role_key, row)


def has_permission(user: Optional[dict], permission: str) -> bool:
    """Return whether a user's effective role matrix grants the requested backend capability."""
    role_key = str((user or {}).get("role") or "").strip().lower()
    return permission in get_effective_backend_permissions(role_key)


# ---------------------------------------------------------------------------
# Project access
# ---------------------------------------------------------------------------

def can_user_access_project(user: dict, project_id: str) -> bool:
    if not user:
        return False
    if user.get("is_demo"):
        return bool(settings.DEMO_PROJECT_ID) and str(project_id) == settings.DEMO_PROJECT_ID
    # Facility Administrator: System-wide unrestricted
    # Owner / Client Rep: Executive visibility across all projects
    if user.get("role") in ("admin", "owner"):
        return True

    project = execute_one("SELECT * FROM projects WHERE id=:id", {"id": project_id})
    if not project:
        return False

    if user.get("role") == "general_contractor":
        if project.get("gc_user_id") == user.get("id"):
            return True
        if project.get("contractor_company_id") and project.get("contractor_company_id") == user.get("company_id"):
            return True
        member = execute_one(
            "SELECT id FROM project_members WHERE project_id=:pid AND user_id=:uid",
            {"pid": project_id, "uid": user.get("id")},
        )
        return member is not None

    if user.get("role") == "sub_contractor":
        assigned = execute_one(
            """SELECT id FROM pins WHERE project_id=:pid AND (
               assigned_subcontractor_id=:cid OR
               assigned_to_user_id=:uid OR
               LOWER(assigned_to_company)=LOWER(:company)
            ) LIMIT 1""",
            {
                "pid": project_id,
                "cid": user.get("company_id", ""),
                "uid": user.get("id", ""),
                "company": user.get("company", ""),
            },
        )
        if assigned:
            return True
        member = execute_one(
            "SELECT id FROM project_members WHERE project_id=:pid AND user_id=:uid",
            {"pid": project_id, "uid": user.get("id")},
        )
        return member is not None

    if has_permission(user, "project.view"):
        member = execute_one(
            "SELECT id FROM project_members WHERE project_id=:pid AND user_id=:uid",
            {"pid": project_id, "uid": user.get("id")},
        )
        return member is not None

    return False


# ---------------------------------------------------------------------------
# Pin access
# ---------------------------------------------------------------------------

def can_user_access_pin(user: dict, pin: dict) -> bool:
    if not user or not pin:
        return False
    if user.get("role") == "admin":
        return True

    if user.get("role") == "general_contractor":
        if (pin.get("assigned_contractor_id") and
                pin.get("assigned_contractor_id") == user.get("company_id")):
            return True
        project = execute_one("SELECT * FROM projects WHERE id=:id", {"id": pin.get("project_id")})
        if project and (
            project.get("gc_user_id") == user.get("id") or
            project.get("contractor_company_id") == user.get("company_id")
        ):
            return True
        return False

    if user.get("role") == "sub_contractor":
        if (pin.get("assigned_subcontractor_id") and
                pin.get("assigned_subcontractor_id") == user.get("company_id")):
            return True
        if (pin.get("assigned_to_user_id") and
                pin.get("assigned_to_user_id") == user.get("id")):
            return True
        if (pin.get("assigned_to_company") and user.get("company") and
                pin.get("assigned_to_company", "").lower() == user.get("company", "").lower()):
            return True
        return False

    if has_permission(user, "pin.view"):
        return can_user_access_project(user, pin.get("project_id"))

    return False


# ---------------------------------------------------------------------------
# Status transition validation (v1 pins API)
# ---------------------------------------------------------------------------

def validate_status_transition(user: dict, pin: dict, target_status: str) -> dict:
    """
    Validate status transition using effective RBAC permissions + scope checks.
    Returns {"valid": bool, "message": str | None}.
    """
    if not user or not pin:
        return {"valid": False, "message": "Invalid user or pin"}

    role = str(user.get("role") or "").strip().lower()
    if role not in _DEFAULT_BY_ROLE:
        return {"valid": False, "message": "Unauthorized role"}

    # Stored values are canonical ("in_progress"); rows saved before that may say "In Progress".
    current = str(pin.get("status") or "open").strip().lower().replace(" ", "_")
    nxt = str(target_status or "").strip().lower().replace(" ", "_")

    is_current_open = current in ("open", "assigned")
    is_current_in_progress = current == "in_progress"
    is_next_in_progress = nxt == "in_progress"
    is_current_contractor_review = current in ("submitted_for_contractor_review", "in_review")
    is_next_contractor_review = nxt in ("submitted_for_contractor_review", "in_review")
    is_next_admin_review = nxt == "submitted_for_admin_review"
    is_next_closed = nxt == "closed"

    can_update = has_permission(user, "pin.update") or has_permission(user, "pin.update.assigned")
    can_approve_gc = has_permission(user, "pin.review.contractor")
    can_close = has_permission(user, "pin.close")

    if not can_update and not can_approve_gc and not can_close:
        if role == "owner":
            return {"valid": False, "message": "Owner Representatives have read-only status access."}
        return {"valid": False, "message": "Your role does not have permission to update punch item status."}

    if not can_user_access_pin(user, pin):
        if role == "sub_contractor":
            return {"valid": False, "message": "Subcontractor cannot update pins not assigned to their company"}
        if role == "general_contractor":
            return {"valid": False, "message": "Contractor cannot update pins outside their company scope"}
        return {"valid": False, "message": "User cannot update pins outside their project."}

    if is_next_closed or current == "closed":
        if not can_close:
            return {"valid": False, "message": "Only roles with Close & Delete Pins authority can close or reopen a punch item."}
        return {"valid": True}

    if is_next_admin_review or (is_current_contractor_review and is_next_in_progress):
        if not can_approve_gc and not can_close:
            return {
                "valid": False,
                "message": "Requires Approve Signoffs authority to promote to Admin Review or reject work.",
            }
        return {"valid": True}

    if role == "admin":
        return {"valid": True}

    if role == "general_contractor":
        if can_update or can_approve_gc:
            return {"valid": True}
        return {"valid": False, "message": "General Contractor status updates are currently disabled."}

    if role == "sub_contractor":
        if is_current_open and is_next_in_progress and can_update:
            return {"valid": True}
        if is_current_in_progress and is_next_contractor_review and can_update:
            return {"valid": True}
        if is_current_in_progress and is_next_in_progress and can_update:
            return {"valid": True}
        return {
            "valid": False,
            "message": (
                f"Subcontractor can only transition from Open to 'In Progress' or submit "
                f"to 'Contractor Review'. Invalid: {current} → {nxt}"
            ),
        }

    # Field Inspector / Architect / Owner (when granted updateWorkStatus)
    if (is_current_open and is_next_in_progress) or (is_current_in_progress and is_next_contractor_review) or (is_current_in_progress and is_next_in_progress):
        if can_update:
            return {"valid": True}

    return {
        "valid": False,
        "message": f"Invalid status transition ({current} → {nxt}) for role '{role}'.",
    }
