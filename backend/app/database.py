"""
database.py — Dual PostgreSQL / SQLite database engine using SQLAlchemy Core (sync).

Strategy:
  - If DATABASE_URL is set → use PostgreSQL via psycopg2 (synchronous)
  - Otherwise → SQLite fallback via sqlite3

All queries use SQLAlchemy text() or raw SQL strings executed through the engine.
We use synchronous SQLAlchemy (not async) for simplicity and compatibility with
python-socketio's event handlers and FastAPI's synchronous route handlers.
"""
import os
import re
import uuid
from decimal import Decimal
from pathlib import Path
from datetime import datetime, date, timezone

from sqlalchemy import create_engine, text, event
from sqlalchemy.pool import NullPool

from .config import settings

# ---------------------------------------------------------------------------
# Engine creation
# ---------------------------------------------------------------------------

def _make_engine():
    url = settings.effective_database_url
    if settings.use_postgres:
        connect_args = {}
        if "supabase" in url or "pooler" in url or "sslmode=" in url:
            import ssl
            ssl_ctx = ssl.create_default_context()
            ssl_ctx.check_hostname = False
            ssl_ctx.verify_mode = ssl.CERT_NONE
            connect_args["ssl_context"] = ssl_ctx

        is_serverless = bool(os.getenv("VERCEL"))
        engine_kwargs = {
            "connect_args": connect_args,
            "echo": (os.getenv("DEBUG_SQL", "false").lower() == "true"),
        }
        if is_serverless:
            # Supabase Session Pooler caps total concurrent clients (15). NullPool closes
            # connections immediately after each request so frozen Vercel lambdas never hoard slots.
            engine_kwargs["poolclass"] = NullPool
        else:
            engine_kwargs.update({
                "pool_size": 10,
                "max_overflow": 20,
                "pool_timeout": 30,
                "pool_recycle": 1800,
                "pool_pre_ping": True,
            })
        engine = create_engine(url, **engine_kwargs)
    else:
        # SQLite – strip the async driver prefix if present
        sqlite_url = url.replace("sqlite+aiosqlite://", "sqlite://")
        engine = create_engine(
            sqlite_url,
            connect_args={"check_same_thread": False},
            echo=(os.getenv("DEBUG_SQL", "false").lower() == "true"),
        )
        # Enable WAL mode and foreign keys for SQLite
        @event.listens_for(engine, "connect")
        def set_sqlite_pragma(dbapi_conn, _):
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()
    return engine


engine = _make_engine()

# ---------------------------------------------------------------------------
# Schema initialisation
# ---------------------------------------------------------------------------

_SQLITE_TYPES = [
    ("timestamp with time zone", "TEXT"), ("double precision", "REAL"), ("character varying", "TEXT"),
    ("jsonb", "TEXT"), ("boolean", "INTEGER"), ("bigint", "INTEGER"), ("integer", "INTEGER"),
    ("date", "TEXT"), ("text", "TEXT"),
]
_PG_CAST = re.compile(r"::(?:double precision|character varying|text|jsonb|integer|date|boolean)")


def _sqlite_check(expr: str) -> str:
    """CHECK ((col = ANY (ARRAY['a'::text, 'b'::text]))) -> CHECK (col IN ('a', 'b'))."""
    if "= ANY (ARRAY[" in expr:
        column = re.search(r"\(+(\w+)\)?(?:::\w+)?\s*=\s*ANY", expr).group(1)
        values = re.findall(r"'([^']*)'", expr)
        return f"CHECK ({column} IN ({', '.join(repr(v) for v in values)}))"
    return _PG_CAST.sub("", expr)


def _sqlite_column(line: str) -> str:
    """One pg_dump column line, in SQLite types and defaults."""
    line = line.rstrip(",")
    for pg, lite in _SQLITE_TYPES:
        line = re.sub(rf"(^\s*\w+ ){pg}\b", rf"\g<1>{lite}", line, count=1)
    line = line.replace("DEFAULT now()", "DEFAULT CURRENT_TIMESTAMP")
    line = re.sub(r"DEFAULT true\b", "DEFAULT 1", line)
    line = re.sub(r"DEFAULT false\b", "DEFAULT 0", line)
    return _PG_CAST.sub("", line)


def _sqlite_schema_sql() -> str:
    """The SQLite schema (tests, local fallback), built from 000_baseline_schema.sql.

    Postgres and SQLite read the same definition, so tests can't drift from production:
    same tables, columns, keys, delete rules and checks, in SQLite types.
    """
    from .migrate import BASELINE_VERSION, _statements, migration_files

    baseline = next(f for f in migration_files() if f["version"] == BASELINE_VERSION)
    tables: dict[str, list[str]] = {}
    indexes: list[str] = []
    for stmt in _statements(baseline["sql"]):
        head = stmt.split("\n", 1)[0]
        if head.startswith("CREATE TABLE "):
            name = head.split()[2]
            lines = [l.strip() for l in stmt.split("\n")[1:-1]]
            cols = []
            for line in lines:
                if line.startswith("CONSTRAINT "):
                    cname, expr = re.match(r"CONSTRAINT (\w+) (CHECK .*?),?$", line).groups()
                    cols.append(f"CONSTRAINT {cname} {_sqlite_check(expr)}")
                else:
                    cols.append(_sqlite_column(line))
            tables[name] = cols
        elif head.startswith("ALTER TABLE ONLY "):
            name = head.split()[3]
            constraint = re.search(r"ADD CONSTRAINT \w+ (.*)$", stmt, re.S).group(1).strip()
            tables[name].append(" ".join(constraint.split()))
        elif head.startswith(("CREATE INDEX ", "CREATE UNIQUE INDEX ")):
            indexes.append(stmt.replace(" USING btree", "").replace("INDEX ", "INDEX IF NOT EXISTS ", 1))
        # ENABLE ROW LEVEL SECURITY and the like have no SQLite meaning.
    creates = [f"CREATE TABLE IF NOT EXISTS {name} (\n    " + ",\n    ".join(cols) + "\n)"
               for name, cols in tables.items()]
    return ";\n".join(creates + indexes) + ";\n"


_db_initialized = False


def init_db():
    """Postgres: set up an empty database from the migrations, or warn about pending ones.
    SQLite (tests, local fallback): create the tables if they don't exist."""
    global engine, _db_initialized
    if _db_initialized:
        return
    try:
        with engine.connect() as conn:
            if settings.use_postgres:
                # Migration files own the Postgres schema (app/migrate.py). Only an empty
                # database is set up here; an existing one is changed by the runner.
                from .migrate import apply_migrations, pending_migrations

                has_users = conn.execute(text(
                    "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users' LIMIT 1"
                )).scalar()
                if not has_users:
                    apply_migrations(engine)
                else:
                    pending = pending_migrations(engine)
                    if pending:
                        print(f"⚠️  Database is behind the code: migrations {', '.join(pending)} are not applied. "
                              "Run: cd backend && python -m migrations.runner")
            else:
                has_users = conn.execute(text(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users' LIMIT 1"
                )).scalar()
                if not has_users:
                    for stmt in _sqlite_schema_sql().split(";"):
                        s = stmt.strip()
                        if s:
                            conn.execute(text(s))
                    conn.commit()
                else:
                    for col_name, col_sql in [
                        ("presence", "TEXT DEFAULT 'active'"),
                        ("presence_text", "TEXT"),
                        ("status", "TEXT DEFAULT 'active'"),
                        ("trade", "TEXT"),
                        ("invited_by", "TEXT"),
                        ("invitation_token", "TEXT"),
                        ("invitation_expires_at", "TEXT"),
                        ("must_reset_password", "INTEGER DEFAULT 0"),
                        ("approved_by", "TEXT"),
                        ("approved_at", "TEXT"),
                        ("rejected_by", "TEXT"),
                        ("rejected_at", "TEXT"),
                        ("rejection_reason", "TEXT"),
                    ]:
                        try:
                            conn.execute(text(f"ALTER TABLE users ADD COLUMN {col_name} {col_sql}"))
                        except Exception:
                            pass
                    try:
                        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)"))
                        conn.execute(text("CREATE INDEX IF NOT EXISTS idx_users_invitation_token ON users(invitation_token)"))
                    except Exception:
                        pass
                    # Ensure pin_photos.thumbnail_url exists on legacy SQLite databases
                    try:
                        photo_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(pin_photos)")).fetchall()}
                        if "thumbnail_url" not in photo_cols:
                            conn.execute(text("ALTER TABLE pin_photos ADD COLUMN thumbnail_url TEXT"))
                    except Exception:
                        pass
                    for idx_sql in [
                        "CREATE INDEX IF NOT EXISTS idx_project_members_user_id ON project_members(user_id)",
                        "CREATE INDEX IF NOT EXISTS idx_audit_logs_pin_id ON audit_logs(pin_id)",
                        "CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC)",
                        "CREATE INDEX IF NOT EXISTS idx_pins_status ON pins(status)",
                        "CREATE INDEX IF NOT EXISTS idx_pins_assigned_user ON pins(assigned_to_user_id)",
                        "CREATE INDEX IF NOT EXISTS idx_comments_author_id ON comments(author_id)",
                        "CREATE INDEX IF NOT EXISTS idx_pin_photos_pin_created ON pin_photos(pin_id, created_at DESC)",
                        "CREATE INDEX IF NOT EXISTS idx_pin_photos_created_at ON pin_photos(created_at DESC)",
                    ]:
                        try:
                            conn.execute(text(idx_sql))
                        except Exception:
                            pass
                    conn.execute(text("""
                        CREATE TABLE IF NOT EXISTS role_permissions (
                            role TEXT PRIMARY KEY,
                            permissions_json TEXT NOT NULL,
                            updated_by TEXT,
                            updated_at TEXT DEFAULT (datetime('now'))
                        )
                    """))
                    conn.commit()
    except Exception as e:
        if settings.use_postgres and os.getenv("VERCEL"):
            # Never swap in an empty SQLite file on the deployed site: every real
            # account would look like a wrong password. Fail so the logs show why.
            print(f"❌ PostgreSQL connection failed on Vercel: {e}")
            raise
        if settings.use_postgres:
            print(f"⚠️  PostgreSQL connection failed ({e}). Falling back to local SQLite engine...")
            settings.DATABASE_URL = ""
            db_path = Path(settings.SQLITE_PATH)
            db_path.parent.mkdir(parents=True, exist_ok=True)
            sqlite_url = f"sqlite:///{db_path.resolve()}"
            engine = create_engine(sqlite_url, connect_args={"check_same_thread": False})
            with engine.connect() as conn:
                for stmt in _sqlite_schema_sql().split(";"):
                    s = stmt.strip()
                    if s:
                        conn.execute(text(s))
                conn.commit()
        else:
            raise
    _db_initialized = True


# ---------------------------------------------------------------------------
# Helper: run a raw SQL query and return rows as list[dict]
# ---------------------------------------------------------------------------

def _clean_db_value(v):
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    return v


def _row_to_dict(row) -> dict:
    """Convert a SQLAlchemy Row to a plain dict with JSON-serializable types."""
    if hasattr(row, "_mapping"):
        d = dict(row._mapping)
    else:
        d = dict(row)
    return {k: _clean_db_value(v) for k, v in d.items()}


def _run_with_pool_retry(fn):
    """Retry once briefly if Supabase session pooler momentarily hits max clients."""
    import time

    for attempt in range(2):
        try:
            return fn()
        except Exception as exc:
            msg = str(exc)
            is_pool_limit = "EMAXCONNSESSION" in msg or "max clients reached" in msg
            if is_pool_limit and attempt == 0:
                time.sleep(0.15)
                continue
            raise


def execute_query(sql: str, params: dict | None = None) -> list[dict]:
    """Execute a SELECT and return rows as list[dict]."""
    def _op():
        with engine.connect() as conn:
            result = conn.execute(text(sql), params or {})
            return [_row_to_dict(r) for r in result]
    return _run_with_pool_retry(_op)


def execute_one(sql: str, params: dict | None = None) -> dict | None:
    """Execute a SELECT and return first row as dict or None."""
    rows = execute_query(sql, params)
    return rows[0] if rows else None


def execute_write(sql: str, params: dict | None = None) -> int:
    """Execute an INSERT/UPDATE/DELETE; return rowcount."""
    def _op():
        with engine.connect() as conn:
            result = conn.execute(text(sql), params or {})
            conn.commit()
            return result.rowcount
    return _run_with_pool_retry(_op)


def insert_numbered_pin(sql: str, params: dict, project_id: str, attempts: int = 5) -> int:
    """Run a pin INSERT whose :num is the project's next item number; return the number used.

    Two saves at the same moment can pick the same number. The unique index on
    (project_id, item_number) refuses the second one, which retries with the next number.
    """
    from sqlalchemy.exc import DBAPIError  # pg8000 reports this as ProgrammingError, SQLite as IntegrityError

    for attempt in range(attempts):
        row = execute_one("SELECT MAX(item_number) AS mx FROM pins WHERE project_id=:pid", {"pid": project_id})
        params["num"] = int((row or {}).get("mx") or 100) + 1
        try:
            execute_write(sql, params)
            return params["num"]
        except DBAPIError as exc:
            message = str(exc)
            is_number_clash = "uq_pins_project_item" in message or "pins.item_number" in message
            if not is_number_clash or attempt == attempts - 1:
                raise
    raise RuntimeError("unreachable")


# ---------------------------------------------------------------------------
# Audit log helper
# ---------------------------------------------------------------------------

def audit_action(action) -> str:
    """The stored spelling of an audit action: "Punch Assigned" -> "PUNCH_ASSIGNED"."""
    words = "".join(ch if ch.isalnum() else " " for ch in str(action or "")).split()
    return "_".join(words).upper() or "ACTION_RECORDED"


def write_audit_log(row: dict) -> None:
    """Insert one audit_logs row (keys: every column but old_value may be None).

    audit_logs.project_id is linked to projects. An entry that names a project which
    no longer exists is still kept, without the link: history outlives what it describes.
    """
    from sqlalchemy.exc import DBAPIError  # pg8000 reports this as ProgrammingError, SQLite as IntegrityError

    row = {**row, "action": audit_action(row.get("action"))}
    sql = """INSERT INTO audit_logs (id, project_id, pin_id, user_id, user_name, user_role, user_company,
               action, old_value, new_value, details, created_at)
               VALUES (:id,:project_id,:pin_id,:user_id,:user_name,:user_role,:user_company,
               :action,:old_value,:new_value,:details,:created_at)"""
    try:
        execute_write(sql, row)
    except DBAPIError as exc:
        message = str(exc)
        is_missing_project = "fk_audit_logs_project_id" in message or "FOREIGN KEY constraint failed" in message
        if not row.get("project_id") or not is_missing_project:
            raise
        execute_write(sql, {**row, "project_id": None})


def add_audit_log(
    action: str,
    *,
    project_id: str | None = None,
    pin_id: str | None = None,
    user_id: str = "system",
    user_name: str = "System",
    user_role: str = "admin",
    user_company: str | None = None,
    old_value: str | None = None,
    new_value: str | None = None,
    details: str | None = None,
):
    write_audit_log(dict(
        id=f"audit-{uuid.uuid4().hex[:12]}", project_id=project_id, pin_id=pin_id, user_id=user_id,
        user_name=user_name, user_role=user_role, user_company=user_company, action=action,
        old_value=str(old_value) if old_value is not None else None,
        new_value=str(new_value) if new_value is not None else None,
        details=details, created_at=datetime.now(timezone.utc).isoformat(),
    ))


def get_audit_logs(project_id: str | None = None, pin_id: str | None = None) -> list[dict]:
    if project_id and pin_id:
        sql = "SELECT * FROM audit_logs WHERE project_id=:project_id AND pin_id=:pin_id ORDER BY created_at DESC"
        return execute_query(sql, {"project_id": project_id, "pin_id": pin_id})
    if project_id:
        return execute_query(
            "SELECT * FROM audit_logs WHERE project_id=:project_id ORDER BY created_at DESC",
            {"project_id": project_id},
        )
    if pin_id:
        return execute_query(
            "SELECT * FROM audit_logs WHERE pin_id=:pin_id ORDER BY created_at DESC",
            {"pin_id": pin_id},
        )
    return execute_query("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200")

