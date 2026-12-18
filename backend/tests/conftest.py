import os

# Set testing environment variables before importing app modules
os.environ["TESTING"] = "1"
os.environ["DATABASE_URL"] = ""
os.environ["SQLITE_PATH"] = "./data/test_punchlist.db"
# Start from an empty file each run, so the schema always matches the current baseline.
for _suffix in ("", "-wal", "-shm"):
    try:
        os.remove(os.environ["SQLITE_PATH"] + _suffix)
    except FileNotFoundError:
        pass

os.environ["SUPABASE_URL"] = ""
os.environ["SUPABASE_SERVICE_ROLE_KEY"] = ""

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.auth import create_token
from app.database import execute_one, execute_write, init_db
from app.seed import seed_baseline_workspace

# Tokens only authenticate users that exist in the database, so every identity the
# tests sign tokens for is created here.
TEST_USERS = [
    ("00000000-0000-0000-0000-000000009901", "CI Test Admin", "testadmin@ci.test", "admin",
     "CI Test Admin", "00000000-0000-0000-0000-000000000010"),
    ("00000000-0000-0000-0000-000000009902", "CI Test Sub", "testsub@ci.test", "sub_contractor",
     "CI Test Mechanical", "00000000-0000-0000-0000-000000000020"),
    ("00000000-0000-0000-0000-000000009903", "CI Test GC", "testgc@ci.test", "general_contractor",
     "CI Test GC", "00000000-0000-0000-0000-000000000010"),
]


def _ensure_test_users():
    for uid, name, email, role, company, company_id in TEST_USERS:
        if not execute_one("SELECT id FROM companies WHERE id=:id", {"id": company_id}):
            company_id = None  # keep the foreign key valid on a fresh test database
        existing = execute_one(
            "SELECT id FROM users WHERE id=:id OR LOWER(email)=LOWER(:email)", {"id": uid, "email": email}
        )
        if existing:
            execute_write(
                "UPDATE users SET role=:role, company_id=:cid, status='active', must_reset_password=0 WHERE id=:id",
                {"id": existing["id"], "role": role, "cid": company_id},
            )
        else:
            execute_write(
                """INSERT INTO users (id, name, email, role, company, company_id, status, must_reset_password)
                   VALUES (:id, :name, :email, :role, :company, :cid, 'active', 0)""",
                {"id": uid, "name": name, "email": email, "role": role, "company": company, "cid": company_id},
            )


@pytest.fixture(scope="session", autouse=True)
def setup_test_db():
    """Ensure database schema is initialized and baseline workspace seeded before tests."""
    init_db()
    seed_baseline_workspace()
    _ensure_test_users()

@pytest.fixture(scope="session")
def client():
    """TestClient instance for making API requests."""
    with TestClient(app) as test_client:
        yield test_client

# NOTE: IDs 00000000-0000-0000-0000-000000000001 and ...000002 are
#       reserved by seed_temp_admin() for the demo admin accounts.
#       Use IDs in the 000099xx range to avoid collisions.

@pytest.fixture
def admin_user():
    return {
        "id": "00000000-0000-0000-0000-000000009901",
        "email": "testadmin@ci.test",
        "role": "admin",
        "company": "CI Test Admin",
        "company_id": "00000000-0000-0000-0000-000000000010",
    }

@pytest.fixture
def admin_token(admin_user):
    return create_token(admin_user)

@pytest.fixture
def admin_headers(admin_token):
    return {"Authorization": f"Bearer {admin_token}"}

@pytest.fixture
def sub_user():
    return {
        "id": "00000000-0000-0000-0000-000000009902",
        "email": "testsub@ci.test",
        "role": "sub_contractor",
        "company": "CI Test Mechanical",
        "company_id": "00000000-0000-0000-0000-000000000020",
    }

@pytest.fixture
def sub_token(sub_user):
    return create_token(sub_user)

@pytest.fixture
def sub_headers(sub_token):
    return {"Authorization": f"Bearer {sub_token}"}


@pytest.fixture(autouse=True)
def _fresh_rate_limits():
    """Each test starts with empty rate-limit counters."""
    from app.middleware.rate_limiter import reset_rate_limits
    reset_rate_limits()
    yield
