"""
migrations/runner.py — apply pending SQL migrations to the database in DATABASE_URL.

Run:  cd backend && python -m migrations.runner

Postgres only. See app/migrate.py for how files are applied and recorded.
"""
import sys

sys.path.insert(0, ".")

from app.config import settings  # noqa: E402
from app.database import engine  # noqa: E402
from app.migrate import apply_migrations, migration_files  # noqa: E402

if not settings.use_postgres:
    sys.exit("DATABASE_URL is not set: migrations are for Postgres. SQLite builds its schema on startup.")

print(f"\nFound {len(migration_files())} migration file(s).")
try:
    applied = apply_migrations(engine)
except Exception:
    sys.exit(1)
print(f"\nDone. {len(applied)} migration(s) applied.")
