"""The rules phases S3-S6 of DATABASE_PLAN.md put in the database, checked end to end.

The test database is built from migrations/sql/000_baseline_schema.sql, the same file
that defines production's schema, so these hold for both.
"""
import re
import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy.exc import IntegrityError

from app.database import add_audit_log, execute_one, execute_write, insert_numbered_pin
from app.migrate import BASELINE_VERSION, migration_files

NOW = datetime.now(timezone.utc).isoformat()


@pytest.fixture
def project():
    """A project with one sheet, one person and one company, removed afterwards."""
    ids = {k: f"{k}-{uuid.uuid4().hex[:8]}" for k in ("proj", "sheet", "user", "company")}
    execute_write("INSERT INTO companies (id, name, type) VALUES (:id, 'Links Co', 'subcontractor')", {"id": ids["company"]})
    execute_write(
        "INSERT INTO users (id, name, email, role, company_id, status) VALUES (:id, 'Pat Links', :email, 'sub_contractor', :cid, 'active')",
        {"id": ids["user"], "email": f"{ids['user']}@links.test", "cid": ids["company"]},
    )
    execute_write("INSERT INTO projects (id, name, status) VALUES (:id, 'Links', 'active')", {"id": ids["proj"]})
    execute_write(
        "INSERT INTO sheets (id, project_id, sheet_number, name) VALUES (:id, :pid, 'L-1', 'Level 1')",
        {"id": ids["sheet"], "pid": ids["proj"]},
    )
    yield ids
    execute_write("DELETE FROM pins WHERE project_id=:id", {"id": ids["proj"]})
    execute_write("DELETE FROM sheets WHERE project_id=:id", {"id": ids["proj"]})
    execute_write("DELETE FROM projects WHERE id=:id", {"id": ids["proj"]})
    execute_write("DELETE FROM users WHERE id=:id", {"id": ids["user"]})
    execute_write("DELETE FROM companies WHERE id=:id", {"id": ids["company"]})


def _pin(project, **extra):
    pin_id = f"pin-{uuid.uuid4().hex[:8]}"
    cols = {"id": pin_id, "project_id": project["proj"], "sheet_id": project["sheet"], "title": "Link test",
            "status": "open", "priority": "medium", "created_at": NOW, "updated_at": NOW, **extra}
    names = ",".join(cols)
    insert_numbered_pin(
        f"INSERT INTO pins (item_number,{names}) VALUES (:num,{','.join(':' + c for c in cols)})", cols, project["proj"],
    )
    return pin_id


def test_deleting_a_pin_removes_its_photos_and_comments(project):
    pin_id = _pin(project)
    execute_write("INSERT INTO pin_photos (id, pin_id, url) VALUES (:id, :pid, 'https://cdn.test/a.webp')",
                  {"id": f"pht-{pin_id}", "pid": pin_id})
    execute_write("INSERT INTO comments (id, pin_id, body) VALUES (:id, :pid, 'note')", {"id": f"cmt-{pin_id}", "pid": pin_id})
    execute_write("DELETE FROM pins WHERE id=:id", {"id": pin_id})
    assert execute_one("SELECT id FROM pin_photos WHERE pin_id=:id", {"id": pin_id}) is None
    assert execute_one("SELECT id FROM comments WHERE pin_id=:id", {"id": pin_id}) is None


def test_deleting_a_person_or_company_keeps_their_work(project):
    pin_id = _pin(project, assigned_to_user_id=project["user"], assigned_to_name="Pat Links",
                  assigned_subcontractor_id=project["company"], assigned_subcontractor_name="Links Co")
    execute_write("DELETE FROM users WHERE id=:id", {"id": project["user"]})
    execute_write("DELETE FROM companies WHERE id=:id", {"id": project["company"]})
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    assert pin["assigned_to_user_id"] is None and pin["assigned_subcontractor_id"] is None
    assert (pin["assigned_to_name"], pin["assigned_subcontractor_name"]) == ("Pat Links", "Links Co")


def test_a_sheet_or_project_with_pins_cant_be_deleted(project):
    _pin(project)
    with pytest.raises(IntegrityError):
        execute_write("DELETE FROM sheets WHERE id=:id", {"id": project["sheet"]})
    with pytest.raises(IntegrityError):
        execute_write("DELETE FROM projects WHERE id=:id", {"id": project["proj"]})


def test_links_to_nothing_are_refused(project):
    with pytest.raises(IntegrityError):
        _pin(project, assigned_to_user_id="no-such-user")
    with pytest.raises(IntegrityError):
        _pin(project, sheet_id="no-such-sheet")


def test_item_numbers_are_unique_per_project_and_a_clash_retries(project, monkeypatch):
    first = _pin(project)
    number = execute_one("SELECT item_number FROM pins WHERE id=:id", {"id": first})["item_number"]
    with pytest.raises(IntegrityError):
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title) VALUES ('pin-dupe', :pid, :sid, :num, 'Dupe')",
            {"pid": project["proj"], "sid": project["sheet"], "num": number},
        )

    # Simulate another save taking the next number between our read and our insert.
    import app.database as db
    real_execute_one = db.execute_one
    calls = {"n": 0}

    def stale_max(sql, params=None):
        if "MAX(item_number)" in sql and calls["n"] == 0:
            calls["n"] += 1
            return {"mx": number - 1}  # stale: says `number` is free
        return real_execute_one(sql, params)

    monkeypatch.setattr(db, "execute_one", stale_max)
    second = _pin(project)
    assert real_execute_one("SELECT item_number FROM pins WHERE id=:id", {"id": second})["item_number"] == number + 1


def test_values_outside_the_allowed_set_are_refused(project):
    for extra in ({"status": "Open"}, {"priority": "P-2"}, {"x_pct": 140.0}):
        with pytest.raises(IntegrityError):
            _pin(project, **extra)


def test_an_audit_entry_for_a_missing_project_is_kept_without_the_link():
    log_project = f"proj-gone-{uuid.uuid4().hex[:6]}"
    add_audit_log("Punch Assigned", project_id=log_project, details=f"kept {log_project}")
    row = execute_one("SELECT project_id, action FROM audit_logs WHERE details=:d", {"d": f"kept {log_project}"})
    assert row == {"project_id": None, "action": "PUNCH_ASSIGNED"}


def test_the_baseline_covers_every_migration():
    """Regenerate 000_baseline_schema.sql after adding a migration (DATABASE_PLAN.md, S6)."""
    files = migration_files()
    baseline = next(f for f in files if f["version"] == BASELINE_VERSION)
    through = re.search(r"^-- baseline-through:\s*(\d+)", baseline["sql"], re.MULTILINE).group(1)
    assert through == files[-1]["version"]
