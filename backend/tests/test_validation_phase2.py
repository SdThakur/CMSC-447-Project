"""Phase 2: pin request bodies are validated (B1, B2, B3)."""
import pytest

from tests.test_security_phase1 import _new_project_with_sheet


def _pin(client, headers, **extra):
    pid, sid = _new_project_with_sheet()
    body = {"project_id": pid, "sheet_id": sid, "title": "Validation check", **extra}
    return client.post("/api/pins", json=body, headers=headers)


def test_unknown_status_is_rejected(client, admin_headers):
    pin_id = _pin(client, admin_headers).json()["id"]
    res = client.patch(f"/api/pins/{pin_id}/status", json={"status": "banana"}, headers=admin_headers)
    assert res.status_code == 422
    assert client.get(f"/api/pins/{pin_id}", headers=admin_headers).json()["status"] != "banana"


@pytest.mark.parametrize("body", [{}, {"status": ""}, {"status": 7}])
def test_missing_or_blank_status_is_422_not_500(client, admin_headers, body):
    pin_id = _pin(client, admin_headers).json()["id"]
    assert client.patch(f"/api/pins/{pin_id}/status", json=body, headers=admin_headers).status_code == 422


@pytest.mark.parametrize("status", ["Resolved", "in_progress", "In Progress", "open"])
def test_known_status_spellings_are_accepted(client, admin_headers, status):
    pin_id = _pin(client, admin_headers).json()["id"]
    res = client.patch(f"/api/pins/{pin_id}/status", json={"status": status}, headers=admin_headers)
    assert res.status_code == 200
    # Any known spelling is accepted; the stored value is the canonical one.
    assert res.json()["status"] == status.strip().lower().replace(" ", "_")


def test_unknown_priority_is_rejected_on_update_and_create(client, admin_headers):
    pin_id = _pin(client, admin_headers).json()["id"]
    assert client.put(f"/api/pins/{pin_id}", json={"priority": "zzz"}, headers=admin_headers).status_code == 422
    assert client.put(f"/api/pins/{pin_id}", json={"priority": "High"}, headers=admin_headers).status_code == 200
    assert _pin(client, admin_headers, priority="zzz").status_code == 422


@pytest.mark.parametrize("extra", [
    {"x_pct": 140},
    {"y_pct": "middle"},
    {"title": "   "},
    {"title": "x" * 301},
    {"stamp_scale": "big"},
    {"status": "banana"},
])
def test_create_rejects_bad_fields(client, admin_headers, extra):
    assert _pin(client, admin_headers, **extra).status_code == 422


def test_create_still_accepts_what_the_web_app_sends(client, admin_headers):
    res = _pin(client, admin_headers, status="Open", priority="High",
               discipline="electrical systems", x_pct=25.5, y_pct=75, description="")
    assert res.status_code == 201
    assert res.json()["priority"] == "high"
    assert res.json()["status"] == "open"


def test_offline_sync_keeps_percent_coordinates(client, admin_headers):
    pid, sid = _new_project_with_sheet()
    mutation = {"entity": "pin", "type": "create",
                "data": {"id": "offline-pin-pct", "project_id": pid, "sheet_id": sid,
                         "title": "Offline pin", "x_pct": 42.5, "y_pct": 63}}
    res = client.post("/api/sync/batch", json={"mutations": [mutation]}, headers=admin_headers)
    assert res.json()["syncedCount"] == 1
    pin = client.get("/api/pins/offline-pin-pct", headers=admin_headers).json()
    assert (pin["x_pct"], pin["y_pct"]) == (42.5, 63)
