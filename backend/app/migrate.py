"""migrate.py — the one way the Postgres schema changes.

Every file in backend/migrations/sql runs once, in order, in its own transaction,
and is recorded in schema_migrations with a checksum. A failing file is rolled back
whole and stops the run.

An empty database (CI, a new local setup) gets 000_baseline_schema.sql, the whole
current schema, and every migration up to its "baseline-through" version is recorded
as applied. A database that already has tables never runs the baseline.

    cd backend && python -m migrations.runner      # apply what's pending
"""
import hashlib
import re
from pathlib import Path

from sqlalchemy import text

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations" / "sql"
BASELINE_VERSION = "000"

_TRACKING_TABLE = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version     TEXT PRIMARY KEY,
    filename    TEXT NOT NULL,
    checksum    TEXT NOT NULL,
    applied_at  TIMESTAMPTZ DEFAULT NOW()
)
"""


def migration_files() -> list[dict]:
    """The migration files in order: version, filename, sql, checksum. Empty if the folder is missing."""
    files = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")) if MIGRATIONS_DIR.is_dir() else []:
        sql = path.read_text(encoding="utf-8-sig")  # some files start with a byte-order mark
        files.append({
            "version": path.name.split("_")[0],
            "filename": path.name,
            "sql": sql,
            "checksum": hashlib.md5(sql.encode()).hexdigest(),
        })
    return files


def _statements(sql: str) -> list[str]:
    """Statements of a file, without comment lines. Files must not put ';' inside a statement."""
    body = "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--"))
    return [s.strip() for s in body.split(";") if s.strip()]


def _baseline_through(sql: str) -> str:
    match = re.search(r"^-- baseline-through:\s*(\d+)", sql, re.MULTILINE)
    if not match:
        raise RuntimeError("000_baseline_schema.sql has no '-- baseline-through: NNN' line")
    return match.group(1)


def _record(conn, migration: dict) -> None:
    conn.execute(
        text("INSERT INTO schema_migrations (version, filename, checksum) VALUES (:v, :f, :c) "
             "ON CONFLICT (version) DO NOTHING"),
        {"v": migration["version"], "f": migration["filename"], "c": migration["checksum"]},
    )


def _applied_versions(conn) -> set[str]:
    return {row[0] for row in conn.execute(text("SELECT version FROM schema_migrations"))}


def pending_migrations(engine) -> list[str]:
    """Versions not yet applied. One query: cheap enough for every cold start."""
    files = migration_files()
    if not files:
        return []
    with engine.connect() as conn:
        try:
            applied = _applied_versions(conn)
        except Exception:
            return [f["version"] for f in files]
    return [f["version"] for f in files if f["version"] not in applied]


def apply_migrations(engine, log=print) -> list[str]:
    """Apply every pending migration; return the filenames applied."""
    files = migration_files()
    with engine.begin() as conn:
        conn.execute(text(_TRACKING_TABLE))
        applied = _applied_versions(conn)
        has_tables = conn.execute(text(
            "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'"
        )).scalar()

    done = []
    baseline = next((f for f in files if f["version"] == BASELINE_VERSION), None)
    if baseline and not has_tables and BASELINE_VERSION not in applied:
        through = _baseline_through(baseline["sql"])
        with engine.begin() as conn:
            for stmt in _statements(baseline["sql"]):
                conn.execute(text(stmt))
            for migration in files:
                if migration["version"] <= through:
                    _record(conn, migration)
                    applied.add(migration["version"])
        log(f"  [OK]   {baseline['filename']} (new database: recorded 000-{through} as applied)")
        done.append(baseline["filename"])

    for migration in files:
        if migration["version"] in applied:
            continue
        if migration["version"] == BASELINE_VERSION:
            continue  # only ever runs on an empty database, above
        try:
            with engine.begin() as conn:
                for stmt in _statements(migration["sql"]):
                    conn.execute(text(stmt))
                _record(conn, migration)
        except Exception as exc:
            log(f"  [FAIL] {migration['filename']}: {exc}")
            raise
        log(f"  [OK]   {migration['filename']}")
        done.append(migration["filename"])
    return done
