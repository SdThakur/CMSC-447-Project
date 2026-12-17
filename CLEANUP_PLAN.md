# PunchList Pro — Cleanup Implementation Plan

Goal: keep only what the running app (Vite/React frontend + FastAPI backend on Vercel) needs, and remove dead code, dead files and unused dependencies, without changing behavior.

How it was checked:
- **Frontend:** an import-graph walk starting at `frontend/src/main.jsx`, including lazy `import()` calls. A file is "dead" if nothing reachable imports it.
- **Backend:** routers registered in `main.py`, module references across `app/`, `migrations/`, `tests/` and `api/`, and an AST scan for unreferenced definitions and unused imports.
- **Repo:** `git status --ignored`, so tracked files and local-only clutter are kept apart.

---

## Phase 0: Fix what the pending (uncommitted) changes broke. Do this first.

The working tree already holds a half-finished refactor. Three parts of it are broken:

| # | Problem | Action |
|---|---------|--------|
| 0.1 | **Root `requirements.txt` was overwritten** with a UTF-16 `pip freeze` of a whole machine: 337 packages, including `black`, `altair` and a `-e git+https…` line. Vercel installs from this file, so the next deploy would fail or bloat. | Restore it from `HEAD` (the 19 runtime packages). Keep it in sync with `backend/requirements.txt`. |
| 0.2 | `backend/app/repositories/` (6 files) and `backend/tests/test_oop_architecture.py` are **all 0 bytes**. Nothing imports them. | Delete them, plus their `__pycache__`. |
| 0.3 | `backend/migrations/sql/000_baseline_schema.sql` is **0 bytes**. The runner would record it as an applied migration that does nothing. | Delete it. The schema already lives in `database.py` (`_pg_schema_sql` / `_sqlite_schema_sql`). |
| 0.4 | `services/export.py` was split into `services/export/{base,builders,exporters}.py`. `builders.py` is the old file unchanged. `base.py` and `exporters.py` add `Exporter`/`ExportData`/`EXPORTERS` classes that **nothing calls**: `routers/reports.py` still uses the four `generate_*` functions. | **Decision needed.** (A, recommended) Collapse back to a single `services/export.py` and drop the unused classes. (B) Keep the package and actually route `reports.py` through `EXPORTERS`. |
| 0.5 | `database.py`, `reports.py`, `runner.py`, `cache.py`, `backend/README.md` show as modified, but the only real changes are line endings and a removed BOM. | Keep `cache.py` (BOM removal is good). Otherwise accept the changes as they are. No logic changed. |

Deletions already pending, verified safe to keep:
- `backend/app/services/kafka_client.py`, `message_queue.py`: not imported anywhere.
- `backend/create_sqlite_db.py`: standalone script, nothing references it.
- `schema.sql`, `backend/schema.sql`: duplicates of the DDL embedded in `database.py`, which nothing reads.

## Phase 1: Frontend dead code

### 1.1 Unreachable component and service files (not reachable from `main.jsx`)

| File(s) | Notes |
|---|---|
| `components/CircleStampModal.jsx` + `.css` | |
| `components/DashboardView.jsx` + `.css` | superseded by `Dashboard.jsx` |
| `components/DocumentsView.jsx` + `.css` | superseded by `DocumentsPage.jsx` |
| `components/FieldReportView.jsx` + `.css` | |
| `components/Navbar.jsx` + `.css` | superseded by `AppShell.jsx` |
| `components/NewProjectModal.jsx` | |
| `components/OngoingProjectsView.jsx` | |
| `components/PhotosView.jsx` + `.css` | superseded by `PhotosPage.jsx` |
| `components/PinDetailModal.jsx` | the only user of `canvas-confetti` |
| `components/ProjectTeamModal.jsx` | |
| `components/SettingsView.jsx` + `.css` | superseded by `SettingsPage.jsx` |
| `components/SheetBrowserModal.jsx` + `.css` | |
| `components/SheetCanvas.jsx` | |
| `components/SheetVersionModal.jsx` + `.css` | |
| `components/Sidebar.jsx` + `.css` | only `__tests__/Sidebar.test.jsx` uses it, so delete that test too |
| `components/TeamView.jsx` + `.css` | superseded by `TeamPage.jsx` |
| `components/Toolbar.jsx` + `.css` | |
| `hooks/useSheetNavigation.js` | the `hooks/` folder becomes empty, so remove it |
| `services/stampRenderer.js` | only `__tests__/stampRenderer.test.js` uses it, so delete that test too |

Keep `test/setup.js`. `vite.config.js` uses it as the Vitest setup file.

### 1.2 Unused API-client methods in `services/api.js`

No component, `App.jsx` or internal call uses these: `deleteMarkup`, `getCachedProjects`, `getContractorSubcontractors`, `getMarkups`, `getPinAuditLogs`, `getPins`, `getProject`, `getProjectAuditLogs`, `getSheet`, `getUsers`, `saveMarkup`, `updatePinCoords`, `updateProjectStatus`, `updateTeamMember`.
- Keep `updatePin` and `uploadRaw`: other methods in `api.js` call them.
- `deletePin` is used only by a test. Check that test's intent, then remove both or keep both.

### 1.3 Unused npm dependencies (`frontend/package.json`)
- `canvas-confetti`: used only by the dead `PinDetailModal.jsx`.
- `framer-motion`: never imported. Also remove its `vendor-framer` `manualChunks` branch in `vite.config.js`.
- Then regenerate `frontend/package-lock.json` with `npm install`.

### 1.4 Unused public assets
- `public/fonts/Geist-Variable.woff2`, `public/fonts/GeistMono-Variable.woff2`: nothing references them. The app loads Manrope and JetBrains Mono from Google Fonts.

## Phase 2: Backend dead code

### 2.1 Unused imports (remove)
- `app/auth.py`: `JWTError`, `Session`
- `app/routers/auth.py`: `Path`, `secrets`, `_get_supabase_client`
- `app/routers/pins.py`: `json`
- `app/routers/rbac.py`: `Optional`
- `app/routers/sheets.py`: `StreamingResponse`, `json`, `settings`
- `app/routers/tasks.py`: `CSV_COLUMN_SPEC`, `settings`
- `app/routers/team.py`: `EmailStr`, `Query`

### 2.2 Unreferenced definitions (remove)
- `app/database.py`: `Base` (declarative base, no ORM models exist), `get_db()` (raw-SQL helpers are used instead), `execute_write_many()`
- `app/permissions.py`: `has_capability()`, `ROLE_PERMISSIONS`. First confirm that no other `permissions.py` symbol reads them dynamically.
- Strip the BOM from `app/middleware/__init__.py` and `migrations/__init__.py`. It is harmless, but it breaks tooling.

### 2.3 Not removed (still used)
- All 14 routers are registered. `/api/sync/batch` is used by the offline queue in `api.js`.
- `seed.py`, `seed_admin.py`, `seed_demo.py`: operator scripts and startup seeding.
- `migrations/backfill_photo_thumbnails.py`: one-off operator script, documented in `Report.md`. Keep it.
- Backend endpoints whose frontend method is unused (Phase 1.2) stay. They are public API surface, and removing them is a product decision.

## Phase 3: Config and infra leftovers
- `docker-compose.yml`: remove the `zookeeper` and `kafka` services (the `kafka` profile) and the `KAFKA_*` env vars on the backend service. The Kafka client is gone. Keep Redis: `services/cache.py` and the rate limiter use it.
- `backend/requirements.txt`: remove the `# kafka-python` comment line. Make sure root and backend requirements list the same runtime packages.
- Update `README.md`, `backend/README.md` and `diagrams.md` wherever they mention Kafka, the message queue, `create_sqlite_db.py` or `schema.sql`.

## Phase 4: Local clutter (git-ignored, not in the repo; optional)
These live only on this machine and never ship, but they make the folder noisy:
`debug.log`, `punchlist.db` (stale SQLite file), `scratch/`, `screenshots/`, `data/`, `docs/`, `interview_prep/`, `backend/.pytest_cache/`, all `__pycache__/`, root copies of `*.pdf` / `*.html` deliverables (`Final_Presentation_Enhanced.pdf`, `PunchListPro_Testing_Report.pdf`, `SRS_PunchListPro_v3.0.pdf`, `user-interface-design-document.html`, `walkthrough_table.html`, and others), plus AI-tool folders `.agent/`, `.agents/`, `.gemini/`, `.impeccable/`, `skills-lock.json`.
**Default: leave these alone.** They may be course deliverables or personal notes. Delete only on explicit approval, and move to the Recycle Bin rather than hard-delete.

Tracked `documents/*.pdf|docx` and `assets/screenshots/` are course and README material. Keep them.

## Phase 5: Verification
1. `cd frontend && npm install && npm test && npm run build`: all tests pass, the build succeeds, the bundle is no larger.
2. `cd backend && venv\Scripts\python -m pytest -q`: all tests pass (baseline: 46 passed).
3. `python -c "import app.main"` from `backend/` and from `api/index.py`'s path setup, to confirm the Vercel entrypoint still imports.
4. Re-run the reachability and unused-import scans: no findings left.
5. Look over `git diff --stat` and commit in logical chunks (Phase 0 / frontend / backend / infra).

## Estimated impact
- About 35 frontend files removed (about 30 components, styles and hooks, plus 2 tests), 2 npm deps, 2 font files.
- About 10 empty or placeholder backend files removed, about 15 unused imports, 5 dead definitions.
- Kafka/Zookeeper removed from `docker-compose`.
- Root `requirements.txt` repaired, which blocks a broken deploy.
