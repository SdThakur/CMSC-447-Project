"""validation.py — field checks for pin request bodies.

The app stores pin values in more than one spelling ("Open" from the web app,
"open" or "in_progress" from older clients and the offline sync), so these
checks compare a normalized form and keep the value the client sent. Anything
outside the known vocabulary is rejected with 422 instead of being saved.
"""
from fastapi import HTTPException

# Normalized forms: lower case, underscores read as spaces.
PIN_STATUSES = frozenset({
    "open", "assigned", "in progress", "in review", "resolved", "closed", "rejected",
    "submitted for contractor review", "submitted for admin review",
})
PIN_PRIORITIES = frozenset({"low", "medium", "high", "critical"})

MAX_TITLE = 300
MAX_TEXT = 5000
MAX_SHORT = 200


def normalize_word(value) -> str:
    return " ".join(str(value).strip().lower().replace("_", " ").split())


def _fail(field: str, message: str):
    raise HTTPException(422, f"{field}: {message}")


def _check_choice(body: dict, field: str, allowed: frozenset, label: str):
    if field not in body or body[field] is None:
        return
    value = body[field]
    if not isinstance(value, str) or normalize_word(value) not in allowed:
        options = ", ".join(sorted(allowed))
        _fail(field, f"must be a {label} ({options})")
    body[field] = value.strip()


def _check_text(body: dict, field: str, max_len: int, required: bool = False):
    if field not in body or body[field] is None:
        if required:
            _fail(field, "is required")
        return
    value = body[field]
    if not isinstance(value, str):
        _fail(field, "must be text")
    if required and not value.strip():
        _fail(field, "is required")
    if len(value) > max_len:
        _fail(field, f"must be at most {max_len} characters")


def _check_percent(body: dict, field: str):
    """Pin positions are percentages of the sheet: 0 to 100."""
    if field not in body or body[field] is None:
        return
    value = body[field]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        _fail(field, "must be a number between 0 and 100")
    if not 0.0 <= float(value) <= 100.0:
        _fail(field, "must be between 0 and 100")


def _check_positive_number(body: dict, field: str, maximum: float):
    if field not in body or body[field] in (None, ""):
        return
    try:
        value = float(body[field])
    except (TypeError, ValueError):
        _fail(field, "must be a number")
    if not 0 < value <= maximum:
        _fail(field, f"must be greater than 0 and at most {maximum:g}")


def validate_pin_status(value) -> str:
    """Return the trimmed status, or raise 422 when it is missing or unknown."""
    if not isinstance(value, str) or not value.strip():
        _fail("status", "is required")
    body = {"status": value}
    _check_choice(body, "status", PIN_STATUSES, "known status")
    return body["status"]


def validate_pin_body(body: dict, *, creating: bool) -> dict:
    """Check the fields of a pin create or update body in place and return it."""
    _check_text(body, "title", MAX_TITLE, required=creating)
    if "title" in body and isinstance(body["title"], str):
        body["title"] = body["title"].strip()
        if not body["title"]:
            _fail("title", "is required")
    _check_text(body, "description", MAX_TEXT)
    _check_text(body, "root_cause", MAX_TEXT)
    _check_text(body, "discipline", MAX_SHORT)
    _check_text(body, "room_location", MAX_SHORT)
    _check_text(body, "grid_location", MAX_SHORT)
    _check_choice(body, "status", PIN_STATUSES, "known status")
    _check_choice(body, "priority", PIN_PRIORITIES, "known priority")
    _check_percent(body, "x_pct")
    _check_percent(body, "y_pct")
    _check_positive_number(body, "stamp_scale", 10)
    return body
