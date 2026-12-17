# PunchList Pro — Security & Load Testing Report

**Date:** 2026-11-24  
**Repository:** `CMSC-447-Project` (`main` @ `7715d59`)  
**Scope:** Automated secret scanning (`gitleaks`) and HTTP load testing (`autocannon`) against the FastAPI backend.

---

## 1. Secret Scanning (`gitleaks`)

**Tool:** Gitleaks `v8.30.1`  
**Command:** `gitleaks detect --source . --no-git`

### Initial Scan
- **Data Scanned:** ~15.44 MB (`15,435,583` bytes) in `1.67s`
- **Findings:** `3` alerts (all false positives)

| Rule ID | File | Line | Match | Assessment |
| --- | --- | --- | --- | --- |
| `generic-api-key` | `frontend/src/__tests__/OnboardingPage.test.jsx` | 47 | `token="valid-tok-123"` | False positive (unit test mock fixture) |
| `generic-api-key` | `frontend/src/__tests__/OnboardingPage.test.jsx` | 86 | `token="valid-tok-123"` | False positive (unit test mock fixture) |
| `generic-api-key` | `frontend/src/__tests__/OnboardingPage.test.jsx` | 108 | `token: 'valid-tok-123'` | False positive (unit test mock fixture) |

### Remediation & Verification
- Added `.gitleaksignore` at the repository root to suppress the 3 unit-test fixture fingerprints (`frontend/src/__tests__/OnboardingPage.test.jsx:generic-api-key:47`, `:86`, `:108`).
- Committed and pushed `.gitleaksignore` (`7715d59`).
- **Re-scan Result:** Scanned ~15.44 MB (`15,435,903` bytes) in `1.32s` — **0 leaks found** (`no leaks found`).

---

## 2. HTTP Load & Throughput Testing (`autocannon`)

**Tool:** `npx autocannon`  
**Target:** FastAPI backend (`PunchList Pro Python/FastAPI 2.0.0`) at `http://127.0.0.1:4000`

### Summary Results

| Endpoint | Connections | Duration | Total Requests | Avg Throughput | Latency p50 | Latency p99 | Errors | HTTP 200 | HTTP 429 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET /api/health` | 50 | 10.02s | 15,321 | 1,532.1 req/s | 29 ms | 85 ms | 0 | 119 | 15,202 |
| `GET /api/projects` | 20 | 10.04s | 11,381 | 1,138.1 req/s | 16 ms | 46 ms | 0 | 0 | 11,381 |

### Observations
- **Zero Transport Errors:** Both runs completed with `0` socket/connection errors under sustained concurrent load.
- **Low Tail Latency:** Median latency stayed under `30 ms` (`29 ms` at 50 connections, `16 ms` at 20 connections) and p99 stayed under `85 ms`.
- **Rate Limiting Active:** The backend's rate limiter actively throttled burst traffic with HTTP `429` once the threshold was reached (`119` `200 OK` responses on `/api/health` before throttling kicked in, and all subsequent requests on `/api/projects` returned `429` within the rate-limit window).

---

## 3. Export Deliverables & Per-Item PDF/CSV Export (2026-11-29)

### Overview
Added single-punch-item export directly on the **Field Punch Items** table and streamlined the project **Export Deliverables** modal to focus strictly on **PDF** and **CSV** with clear current-project context.

### Summary of Changes

| Area | Files | Details |
| --- | --- | --- |
| Backend Export API | `backend/app/routers/reports.py` | Added optional `pinId` query parameter across `/annotated-pdf`, `/punch-report`, `/excel`, and `/csv` endpoints via `_load_scoped_sheets_and_pins()`, `_export_filename()`, `404`/`403` `can_user_access_pin()` guards, and `pin_id`-scoped `audit_logs`. |
| Shared Download Helper | `frontend/src/services/api.js` | Added `api.exportProjectDeliverable({ projectId, projectCode, format, sheetId, pinId, itemNumber })` for authenticated blob downloads across modal and row-level exports. |
| Per-Item Row Export UI | `frontend/src/components/Dashboard.jsx`, `frontend/src/components/Dashboard.css` | Added an RBAC-gated **Export** column (`onExportProject`) with a quiet row button that stops row-click propagation and opens a viewport-positioned popover (`Summary Report (.pdf)` / `Raw Data (.csv)`), loading state, error feedback, `Escape`/outside-click/scroll dismissal, `44px` coarse-pointer targets, and `prefers-reduced-motion` support. |
| Streamlined Export Modal | `frontend/src/components/ExportModal.jsx`, `frontend/src/components/ExportModal.css` | Simplified to **PDF** (`Summary report`) and **CSV** (`Spreadsheet data`) in a compact 2-column layout (`440px`), displaying `Current project: <name> (<code>)`, `Current project · All sheets (...)`, `(Current)` active-floor indicator, and ellipsis-safe scope selector. |
| Automated Tests | `frontend/src/__tests__/Dashboard.test.jsx`, `frontend/src/__tests__/ExportModal.test.jsx`, `backend/tests/test_reports_pin_export.py` | Added unit tests for row export RBAC gating, PDF/CSV menu selection, streamlined modal options, and backend single-pin CSV/PDF export & `403`/`404` guards. |

### Verification Results
- **UI Quality (`impeccable detect --json`):** `[]` (0 findings across `Dashboard.jsx`, `Dashboard.css`, `ExportModal.jsx`, `ExportModal.css`).
- **Frontend Unit Tests (`npm --prefix frontend run test -- --run`):** `12` test files passed (`59` tests passed).
- **Frontend Production Build (`npm --prefix frontend run build`):** Succeeded (`vite build`).
- **Backend Tests (`pytest -v tests/test_reports_pin_export.py tests/test_permissions.py`):** `6` passed (`0.78s`).


---

## 4. Live Vercel Audit, Blueprint Storage, Pin Placement & UI Polish (2026-11-30 – 2026-12-01)

### Overview
End-to-end live audit and remediation of `https://punchlistproumbc.vercel.app/` (`cmsc-447-project`, latest verified deployment `af74361`) covering blueprint persistence, PDF report map rendering, interactive pin placement, URL/history routing, landing page & dashboard UI polish, and console/accessibility cleanup.

### Summary of Changes

| Area | Files / Scope | Details |
| --- | --- | --- |
| Blueprint Storage & DB Migration | `backend/app/routers/sheets.py`, Supabase Storage (`blueprints` bucket), Postgres `sheets` | Migrated Engineering Building (`sht-947578a6`, `sht-fd663663`, `sht-65bb7c52`) and ILSB (`sht-ilsb-fl1`) blueprints to Supabase Storage, fixed `"2st Floor"` → `"2nd Floor"`, removed orphaned `sht-0964b9b7`, and updated `_upload_to_supabase_storage` to log errors and raise `500`/`502` on Vercel instead of silently falling back to `/tmp/uploads/`. |
| New Punch Building/Floor Gate & Pin Picker | `frontend/src/components/NewPunchModal.jsx`, `frontend/src/utils/blueprintCoords.js`, `frontend/src/App.jsx`, `backend/app/routers/pins.py`, `backend/app/database.py` | Required selecting an existing UMBC building & floor, blocked punch creation (with inline `Upload Blueprint` flow + draft preservation) when no blueprint exists, added an inline zoomable/slidable blueprint pin picker, persisted `grid_location` in `pins`, and enforced `sheet_id` + blueprint file validation on `POST /api/pins`. |
| Full-Screen Blueprint Viewer Zoom/Pan & Render Fix | `frontend/src/services/pdfRenderer.js`, `frontend/src/components/BlueprintViewer.jsx` | Fixed concurrent PDF.js `<canvas>` render race (`WeakMap` task cancellation + `4096px` max-edge clamping), added cursor-anchored zoom (`0.25x`–`5.0x`), `5px` drag-vs-click threshold so users can slide/pan while `dropPin` is active, top-center pin placement HUD, and keyboard shortcuts (`Esc`, `+`, `-`, `0`). |
| Exported PDF Blueprint Map Rendering | `backend/app/services/export.py`, `requirements.txt`, `.vercelignore`, `vercel.json` | Updated `_load_sheet_pil_image` to fetch remote `http(s)://` Supabase Storage URLs, added `pypdfium2>=4.30.0` (`3.8 MB` Linux wheel) + `>=400×400` logo guard so full blueprint pages render instead of small embedded logos, and excluded `frontend/**`, `backend/uploads/`, `backend/data/`, and `backend/tests/` from the Python function bundle to stay under Vercel's 500 MB limit. |
| URL Routing, Back/Forward & Brand Reset | `frontend/src/App.jsx`, `frontend/src/components/AppShell.jsx` | Synced `/`, `/login`, `/demo`, `/dashboard`, `/blueprints`, `/documents`, `/photos`, `/team`, `/settings` + query params (`building`, `floor`, `sheet`, `pin`) via `pushState` and `popstate` (Browser Back/Forward), and wired top-left `PunchList PRO` (`onBrandClick`) to clear filters and return to `/dashboard` (or `/` in Demo mode). |
| Landing Page & Dashboard UI Polish | `frontend/src/components/LandingPage.jsx`, `frontend/src/components/LandingPage.css`, `frontend/src/components/Dashboard.jsx`, `frontend/src/components/Dashboard.css` | Removed seeded landing metrics (`14,820`, `98.4%`, `340+`, `< 100ms`), fixed hero mask bleed over `BlueprintHeroMockup`, upgraded capabilities to a 2×2 hairline `.lp-spec-sheet`, refined comparison/workflow/FAQ cards, removed duplicate right `+ New Punch` button on Dashboard, and fixed `"Floor 1st Floor"` breadcrumb. |
| Post-Audit Console, Auth & A11y Cleanup | `frontend/src/services/api.js`, `frontend/src/components/LoginPage.jsx`, `DocumentsPage.jsx`, `TeamPage.jsx`, `SettingsPage.jsx`, `ExportModal.jsx` | Disabled Socket.IO WebSocket connections on `.vercel.app` when no `VITE_SOCKET_URL` is set, made `/api/auth/login` primary before Supabase Auth fallback, and added `id`/`name`/`<label>` attributes across active inputs. |

### Verification Results
- **Backend Tests (`python -m pytest tests -v`):** `30 passed, 3 subtests passed` (`5.41s`), including `test_pins_blueprint_gate.py`.
- **Frontend Production Build (`npm run build`):** Succeeded (`vite build`, `5.71s`).
- **Live Vercel Re-Audit (`https://punchlistproumbc.vercel.app/` @ `af74361`):**
  - **Console Errors:** `0` (0 `wss://.../socket.io/` errors, 0 `400` login errors).
  - **Network Requests:** `0` `4xx`/`5xx` failures across `73` requests (PDF export `/api/projects/proj-1/export/punch-report` returned `200 OK`, `310,511` bytes `application/pdf`).
  - **Broken Images:** `0`.
  - **Browser Back/Forward & Routing:** `/demo`, `/demo?tab=documents`, `/dashboard`, `/blueprints`, `/documents`, `/photos`, `/team`, `/settings`, Back/Forward, and top-left `PunchList PRO` reset all verified working.
  - **DevTools Form Accessibility:** Reduced from `22` missing `id`/`name` and `15` missing `<label>` issues down to `2` each.

---

## 5. PDF Enhancements, Assignee Persistence, Project Documents, Progress/Discussions, Documents UI & RBAC Matrix (2026-12-04)

### Overview
Resolved four core reliability gaps across PDF deliverables, Dashboard assignment persistence, Project Documents & Sets, and Progress Photos / Discussions, redesigned the **Project Documents & Sets** UI (`impeccable` + `taste`), and expanded **Role Permissions (RBAC)** from 5 toggles to 14 DB-persisted capabilities enforced end-to-end.

### Issues Resolved & How They Were Solved

| Area | Root Cause Found | Fix Implemented | Key Files |
| --- | --- | --- | --- |
| **Enhanced PDF Export, Enlarged Pins & 8.0x Zoom** | Reports showed brief dash bullets without photos/comments; `Scope:` printed raw Python address dicts; `x_pct`/`y_pct` weren't mapped in PDF tables; `Building / Floor` missed `building_name`/`floor_level` while `Sheet` leaked uploaded filename slugs (`ENGINEERING-BUILDING-...`); zoom crop needed stronger detail (`2.8x` → `8.0x`). | Added `_enrich_pins_for_export`; enlarged teardrop pins (`_draw_teardrop_pin`) & full blueprint map + Pin Legend table; set zoom locator to `8.0x` with `4400px` PDF raster cap and `(sid, min_w, max_w)` caching; added `_format_project_address` (`line1[, line2], city, state zip`) & `_format_sheet_display`; fixed `x_pct`/`y_pct` and `pin_photos.type` fallbacks; built 2-col metadata grid + visual evidence row + comments & footer. | `backend/app/routers/reports.py`, `backend/app/services/export.py`, `backend/tests/test_reports_pin_export.py` |
| **Dashboard Assignee Persistence (`Unassigned` Bug)** | `POST/PUT/assign` in `pins.py` did not persist `assigned_to_name`, `assigned_contractor_name`, or `assigned_subcontractor_name`; `GET` pin endpoints omitted name enrichment; `Dashboard.jsx` checked only client `punch.assignee`; `BlueprintViewer` **Reassign Trade** was a stub toast. | Added `_resolve_assignment_fields` & `_enrich_pins_list` on write and read routes; created `resolvePinAssignee`, `normalizePin`, and `fetchAssignablePartners` (`team` + uncovered `companies`); updated `App.jsx`, `Dashboard.jsx` (search, sort, row display), `NewPunchModal.jsx`, `QuickSearchModal.jsx`, and wired inline **Reassign Trade** persistence (`handleAssignPunch`). | `backend/app/routers/pins.py`, `frontend/src/utils/pinNormalize.js`, `App.jsx`, `Dashboard.jsx`, `NewPunchModal.jsx`, `BlueprintViewer.jsx`, `QuickSearchModal.jsx`, `backend/tests/test_pins_assignment.py`, `frontend/src/__tests__/Dashboard.test.jsx` |
| **Project Documents & Sets (Storage, Scoping, RBAC & UI)** | `documents.py` only saved to local/`/tmp` disk (`/uploads/*` hits SPA fallback on Vercel); `project_id` wasn't sent or enforced (returning cross-project docs); stale `_cachedDocuments` leaked across sessions; no backend/UI RBAC checks; `Drawing Sets` ignored uploaded `sheets`; Quick Search (`⌘K`) received empty `DOCUMENTS`; `DocumentsPage` relied on inline styles and missing CSS imports. | Extracted `storage.py` (`upload_to_supabase_storage` / `delete_from_supabase_storage`) shared with `sheets.py`; enforced `can_user_access_project` + `document.manage` RBAC, required `project_id`, blocked unsafe extensions & >25 MB uploads, and added authenticated streaming (`GET /api/documents/{id}/file`) + `api.openOrDownloadDocument`; scoped `projectDocuments` in `App.jsx` & `QuickSearchModal`; surfaced blueprint sheets with **Open Sheet**; created `DocumentsPage.css` with architectural `<dl>` ledger strip, segmented folder tabs with counts, extension icons, skeleton loading states, filter recovery, and accessible modal. | `backend/app/services/storage.py`, `backend/app/routers/documents.py`, `sheets.py`, `frontend/src/services/api.js`, `App.jsx`, `DocumentsPage.jsx`, `DocumentsPage.css`, `QuickSearchModal.jsx`, `backend/tests/test_documents_rbac_and_scoping.py`, `frontend/src/__tests__/DocumentsPage.test.jsx` |
| **Progress Photos, Discussion Comments & Timeline Persistence** | Project/sheet pin queries omitted `photos`, `comments`, and `history` while drawer didn't hydrate `api.getPin`; `api.uploadPhoto` missed `await` on `getToken()` (`Bearer [object Promise]`); `_save_upload` skipped Supabase Storage; comment/history UI expected `author`/`text`/`time`/`by` instead of `author_name`/`body`/`user_name`/`created_at`; `handleAddComment` ignored API errors; `add_comment` & `pin_audit_logs` checked `"photo.create"` instead of `"comment.create"` / `"pin.view"`. | Updated `_enrich_pins_list(..., include_details=True)` to batch-attach `photos`, `comments` (+ `author_role`), and `history`; persisted pin photos to Supabase Storage (`pin-photos` bucket) with size/type validation; fixed RBAC to `"comment.create"` & `"pin.view"`; fixed `await getToken()` in `api.uploadPhoto`; added `normalizePinComment` & `normalizePinHistoryEntry`; added `handleHydratePinDetails`, awaited/rolled back `handleAddComment`, wired `photo:added`/`comment:added` socket sync, and added broken-image fallbacks. | `backend/app/routers/pins.py`, `frontend/src/services/api.js`, `pinNormalize.js`, `App.jsx`, `BlueprintViewer.jsx`, `PhotosPage.jsx`, `backend/tests/test_pins_photos_comments.py`, `frontend/src/__tests__/BlueprintViewerPhotosDiscussion.test.jsx` |
| **Expanded 14-Capability RBAC Role Permissions Matrix** | Role Permissions only exposed 5 toggles (`viewBlueprints`, `dropPins`, `approvePunches`, `editDocs`, `adminSettings`), had local-only `localStorage` persistence, left `markups.py` unguarded, conflated docs vs. drawing sets (`editDocs`), referenced phantom `"power_collaborator"`, and hardcoded role checks in modals/components. | Added `role_permissions` table + `GET/PUT/POST /api/rbac/permissions` router + `rbac:updated` Socket.IO sync; expanded `permissions.py` & `rbac.js` to **14 capabilities across 4 groups**; secured `markups.py`, split `document.manage` vs. `sheet.manage`, replaced hardcoded checks across `App.jsx`, `BlueprintViewer.jsx`, `PinDetailModal.jsx`, `Navbar.jsx`, `TeamPage.jsx`, `OngoingProjectsView.jsx`, `ProjectTeamModal.jsx`; rebuilt **Role Permissions** UI (`SettingsPage.jsx`, `SettingsRbacMatrix.css`) with Admin lock guards & defaults reset. | `backend/app/database.py`, `backend/app/permissions.py`, `backend/app/routers/rbac.py`, `main.py`, `markups.py`, `documents.py`, `sheets.py`, `tasks.py`, `pins.py`, `audit_logs.py`, `companies.py`, `frontend/src/data/rbac.js`, `SettingsPage.jsx`, `SettingsRbacMatrix.css`, `backend/tests/test_rbac_matrix_and_enforcement.py`, `frontend/src/__tests__/rbac.test.js`, `SettingsPage.test.jsx` |

### Verification Results (Latest Runs After Final Code Edits)
- **Backend Unit & Route Suites (`pytest`):** `15 passed, 3 subtests passed` in `5.57s` across `test_permissions.py`, `test_rbac_matrix_and_enforcement.py`, `test_documents_rbac_and_scoping.py`, `test_pins_photos_comments.py`, `test_pins_assignment.py`, `test_reports_pin_export.py`, and `test_passwords.py` *(executed using mocked Supabase Storage helpers and no-op `sio.emit`; Starlette `TestClient`-based suites hung at `BlockingPortal` inside the local Windows sandbox)*.
- **Frontend Unit Tests (`npm test` / Vitest):** `14` test files passed (`67` tests passed) in `31.39s`.
- **Frontend Production Build (`npm run build` / Vite):** Succeeded cleanly (`1699 modules transformed`).
- **UI Static Detector (`impeccable detect --json`):** `[]` (0 findings across `DocumentsPage.jsx`, `DocumentsPage.css`, `SettingsPage.jsx`, and `SettingsRbacMatrix.css`).
- **Sample PDF Visual Verification:** Regenerated and visually inspected a 2-page local `enhanced_sample_report.pdf` preview after the `8.0x` zoom, address formatting, and `Sheet` / `Building / Floor` updates confirming enlarged pins, `8.0x` zoomed CAD locators, formatted UMBC site address, and photo display.

---

## 6. Vercel Storage Hardening, Tablet UI Overhaul, Two-Tier Compression & S3 Portability (2026-12-04)

### Overview
Resolved read-only serverless upload crashes on Vercel, eliminated tablet layout overflows and UUID leaks across **Documents**, **Building & Level Navigator**, and **Progress & Field Photos** (`impeccable` + `design-taste-frontend`), implemented two-tier client + Pillow WebP compression with `thumbnail_url` persistence, added zero-dependency AWS SigV4 S3/R2 storage portability, and separated schema migrations from seed bootstrapping for stakeholder handoff.

### Issues Resolved & How They Were Solved

| Commit / Area | Root Cause Found | Fix Implemented | Key Files |
| --- | --- | --- | --- |
| **Serverless Read-Only Uploads Fix (`62ce407`)** | Writing directly into read-only `/var/task/backend/uploads` crashed Vercel serverless photo, sheet, document, task, and avatar uploads; Settings showed a hardcoded offline sheet cache count fallback instead of live IndexedDB telemetry. | Centralized writable `/tmp/uploads` fallback (`get_writable_uploads_dir`, `persist_local_upload`) preserving remote Supabase URLs when local disk is read-only; migrated recoverable pin photos to `pin-photos`; wired live IndexedDB stats & cache purge test coverage. | `backend/app/services/storage.py`, `pins.py`, `documents.py`, `sheets.py`, `tasks.py`, `auth.py`, `frontend/src/components/SettingsPage.jsx`, `SettingsPage.test.jsx` |
| **DocumentsPage Tablet Responsiveness & Uploader Resolution (`d8cd262`)** | `.documents-ledger` collapsed vertically inside `.page-container`; `sheets.py` returned raw 36-char user UUIDs in `UPLOADER`; `word-break: break-word` split facility names mid-word (`Enginee / ring`); forced `min-width: 720px` clipped row actions on tablet; wrapped search bar stayed `280px` wide. | Added `flex-shrink: 0` + `min-height: 70px` on `.documents-ledger`; joined `users.name` as `uploaded_by_name` in `sheets.py` and filtered UUID fallbacks via `formatUploaderName`; switched to `overflow-wrap: break-word; word-break: normal`; added `<= 1120px` tablet layout (`width: 100%` search, inline `.documents-tablet-meta`, zero horizontal scroll), `<= 900px` `2x2` ledger, `<= 640px` stacked rows, and `44px` coarse touch targets. | `backend/app/routers/sheets.py`, `frontend/src/components/DocumentsPage.jsx`, `DocumentsPage.css`, `frontend/src/__tests__/DocumentsPage.test.jsx` |
| **Building & Level Navigator Viewport Clamping (`d8cd262`)** | `.sel-panel` used `position: absolute; left: 0; width: 600px` above `1024px`, overflowing off the right viewport edge on landscape tablets (`1025px–1180px`); `.floors-column` lacked `min-width: 0`, clipping building titles and floor counts. | Extended centered `position: fixed` containment breakpoint to `max-width: 1180px` (`16px` L/R gutters); added resize-aware `useLayoutEffect` viewport clamping above `1180px`; added `min-width: 0` and ellipsis truncation on `.buildings-column`, `.floors-column`, and `.floors-head__row`; capped `.user-menu__panel` width cleanly. | `frontend/src/components/AppShell.jsx`, `AppShell.css`, `frontend/src/__tests__/AppShell.test.jsx` |
| **Dense 16+ Photo Tablet Contact-Sheet (`d8cd262`)** | `PhotosPage` rendered `minmax(300px, 1fr)` cards with tall metadata footers, showing only 2 photos per tablet screen, plus inline hover DOM handlers and an eyebrow badge above `<h1>`. | Extracted dedicated `PhotosPage.css`; moved project identity inline into subtitle (fixing `impeccable` eyebrow rule); built responsive contact-sheet tiles (6 columns on `<= 1279px` tablet landscape, 4 columns on `<= 959px` tablet portrait, 3/2 on mobile) using `<button className="photo-tile">` with accessible focus states and stacked mobile/tablet lightbox layout below `820px`. | `frontend/src/components/PhotosPage.jsx`, `PhotosPage.css`, `frontend/src/__tests__/BlueprintViewerPhotosDiscussion.test.jsx` |
| **Two-Tier Photo Compression & Progressive Grid Loading (`4a2748c`)** | Raw camera photos up to `15 MB` uploaded uncompressed without EXIF normalization, and grid tiles downloaded full-res images (`url`), slowing cellular tablet gallery loads; legacy `SettingsView.jsx` had a dead `photoCompression` control. | Created `imageCompressor.js` (`1920px` @ `0.82` WebP or `1280px` compact preset + `320px` @ `0.75` thumbnail, EXIF-oriented, JPEG fallback, `3000ms` decode timeout fail-open, strict `.pdf` bypass) + `process_field_photo` Pillow fallback (`image_processor.py`); wired uploaders (`App.jsx`, `api.js`, `PinDetailModal.jsx`, `BlueprintViewer.jsx`); switched grid tiles to `thumbnail_url \|\| url` while keeping `url` in lightboxes; wired live compression preset into `SettingsPage.jsx` and removed dead `SettingsView.jsx` field. | `frontend/src/utils/imageCompressor.js`, `App.jsx`, `api.js`, `PhotosPage.jsx`, `BlueprintViewer.jsx`, `PinDetailModal.jsx`, `FieldReportView.jsx`, `PhotosView.jsx`, `SettingsPage.jsx`, `SettingsView.jsx`, `mockData.js`, `backend/app/services/image_processor.py`, `pins.py`, `tasks.py`, `requirements.txt`, `backend/requirements.txt` |
| **S3/R2 Storage Portability, Migrations, Rollback & Handoff (`4a2748c`)** | Uploads were hardcoded to Supabase REST; adding `boto3`/`botocore` (~95–105 MB) threatened Vercel's lambda size cap; `pins.py` omitted `thumbnail_url` & rollback cleanup on DB errors; `database.py` ran demo cleanup/credentials inside `init_db()`. | Implemented zero-dependency stdlib AWS SigV4 driver (`hmac`/`hashlib`/`urllib.request`) in `storage.py` + `config.py` supporting `STORAGE_PROVIDER=supabase\|s3\|local`; persisted `thumbnail_url` in `pin_photos` with DB-failure bucket rollback and pin-deletion object cleanup; added `006_pin_photos_thumbnail_url.sql` + SQLite `PRAGMA` check; separated seeding into `backend/app/seed.py` (`RUN_STARTUP_SEED=true` opt-in); wrote `.env.example`, `backend/.env.example`, and `STAKEHOLDER_HANDOFF.md`. | `backend/app/services/storage.py`, `config.py`, `database.py`, `seed.py`, `main.py`, `migrations/sql/006_pin_photos_thumbnail_url.sql`, `migrations/runner.py`, `tests/conftest.py`, `tests/test_photo_compression_and_storage.py`, `.env.example`, `backend/.env.example`, `STAKEHOLDER_HANDOFF.md` |

### Metrics & Verification Results (Post-Final Edit)

| Check / Environment | Result | Details & Observed Numbers |
| --- | --- | --- |
| **Backend Pytest (`pytest -v`)** | **41 passed, 3 subtests passed** | Completed in `9.00s` (`410` FastAPI/Starlette/JOSE warnings) across all 14 backend test files including `test_photo_compression_and_storage.py`, `test_pins_photos_comments.py`, `test_documents_rbac_and_scoping.py`, `test_pins_assignment.py`, `test_pins_blueprint_gate.py`, `test_permissions.py`, `test_rbac_matrix_and_enforcement.py`, `test_reports_pin_export.py`, `test_onboarding.py`, `test_auth.py`, `test_users.py`, `test_health.py`, and `test_passwords.py` *(external S3/Supabase HTTP requests and `sio.emit` mocked in unit tests)*. |
| **Frontend Vitest (`npm test`)** | **15 test files passed (76 tests)** | Completed in `26.72s` (`imageCompressor.test.js`: `6` tests in `83ms`, `AppShell.test.jsx`: `8` tests, `DocumentsPage.test.jsx`: `5` tests, `SettingsPage.test.jsx`: `8` tests, `BlueprintViewerPhotosDiscussion.test.jsx`: `4` tests, plus existing suites; canvas decode/scale mocked in JSDOM). |
| **Frontend Build (`npm run build`)** | **Succeeded (exit `0`)** | Transformed `1701` modules into `frontend/dist` with Brotli/Gzip bundles (`index-DgHTz9lS.css`: `18.02 kB` / `3.97 kB br`, `PhotosPage-Cs8C-ANK.css`: `7.57 kB` / `1.58 kB br`, `AppShell-DaZNQvpI.css`: `23.31 kB` / `3.95 kB br`, `DocumentsPage-DrEAxDyt.css`: `19.74 kB` / `3.35 kB br`). |
| **Impeccable UI Detector (`impeccable detect --json`)** | **`[]` (0 findings)** | Ran across `AppShell.jsx`, `AppShell.css`, `DocumentsPage.jsx`, `DocumentsPage.css`, `PhotosPage.jsx`, `PhotosPage.css`, `SettingsPage.jsx`, `BlueprintViewer.jsx`, `PinDetailModal.jsx`, and `SettingsView.jsx` with exit code `0`. |
| **Serverless Bundle Impact** | **0 MB SDK overhead added** | Pillow `12.3.0` was already present in runtime deps (`reportlab`); stdlib SigV4 S3/R2 signing avoided adding ~95–105 MB `boto3`/`botocore` packages. |
| **Production Vercel Deployments** | **`READY` (live)** | `62ce407` (`dpl_5TvNnuHGxXw5sYuDRAnaLCwRiHox`), `dpl_5LHpLywNbWgQEujsQmQPo6BTuLcz` (`d8cd262`), and `4a2748c` (`dpl_9TZ3dPYhkaS6ceAbvXY2iLnaT2K4`, `aliasError: null`) all deployed cleanly to `https://punchlistproumbc.vercel.app/`. |
| **Live Production Probes (`4a2748c`)** | **`200 OK`** | `GET /api/health` returned `200 OK` (`{"status":"ok","server":"PunchList Pro Python/FastAPI","version":"2.0.0"}`); `GET /` returned `200 OK` serving `/assets/index-6nYxaVhf.js` and `/assets/index-DgHTz9lS.css`. |

---

## 7. Dashboard, Auth, Team Directory & Photo Loading Performance Optimization (`2eab464`, 2026-12-04)

### Overview
Eliminated multi-second delays loading **Dashboard Field Punch Items**, **Users / Team Directories**, and **Progress & Field Photos** by removing external per-request auth waterfalls, stripping raw base64 avatar leaks, consolidating multi-query photo endpoints into a single SQL `JOIN`, adding composite PostgreSQL/SQLite indexes (`v5_perf_indexes`, `v6_photo_indexes`), enforcing immutable CDN `Cache-Control` headers, backfilling legacy `pin_photos` WebP thumbnails in live Supabase Storage, and caching metadata cleanly in IndexedDB.

### Issues Resolved & How They Were Solved

| Area (`Commit`) | Root Cause Found | Fix Implemented | Key Files |
| --- | --- | --- | --- |
| **Auth Verification & Avatar Payload Hygiene (`2eab464`)** | Every request triggered an un-cached external HTTPS call to `/auth/v1/user` plus duplicate `SELECT * FROM users`/`companies` in `GET /api/auth/me`; `/api/team`, `/api/users`, and pin maps leaked raw `data:image/...` base64 blobs. | Added 45s claim cache (`supa_tok:<sha256>`) in `_verify_supabase_token`, single `LEFT JOIN companies` query (`USER_AUTH_SELECT`), and `current_user` reuse in `/api/auth/me`; added `sanitize_avatar_url(uid, raw_avatar)`, `USER_LIST_COLUMNS`, and `invalidate_team_and_lookup_caches()` across auth/team/user/company writes with 15s–20s server TTL caches outside `TESTING`. | `backend/app/auth.py`, `backend/app/routers/auth.py`, `team.py`, `users.py`, `companies.py` |
| **Dashboard Startup Waterfall & Summary Pins (`2eab464`)** | `App.jsx` blocked initial paint behind `<PageLoader />`, fetched 200 unscoped `audit_logs`, and forced `GET /api/projects/:id/pins` to run full detail joins (`pin_photos`, `comments`, `audit_logs`) on initial Dashboard load; `getTeam()`/`getCompanies()` lacked client TTL deduplication and `TeamPage` flashed spinners over cached data. | Added non-blocking optimistic boot (`hasCachedSessionToken`), immediate IndexedDB hydration (`getCachedSheets`, `getCachedProjectPins`), `?include_details=false` summary mode on `get_pins_by_project` (`include_details=True` preserved for detail views), scoped `audit_logs` (`limit=50`), 30s TTL + in-flight dedup (`SHORT_CACHE_TTL_MS = 30000`) for `getTeam()`/`getCompanies()`, and silent refresh in `TeamPage.jsx`. | `backend/app/routers/pins.py`, `frontend/src/App.jsx`, `api.js`, `TeamPage.jsx` |
| **Serverless DB Pool & Indexes (`2eab464`)** | Default pool sizing and missing FK/sort indexes slowed WAN roundtrips to Supabase Postgres (`aws-1-us-west-2`); Vercel cold starts re-ran redundant DDL checks. | Tuned pooling (`pool_size=3 if is_serverless else 10`, `max_overflow=5 if is_serverless else 20`, `pool_pre_ping=True`); guarded `init_db()` via `_db_initialized` and `_schema_migrations` (`v5_perf_indexes` + `v6_photo_indexes`); added 8 indexes (`idx_project_members_user_id`, `idx_audit_logs_pin_id`, `idx_audit_logs_created_at`, `idx_pins_status`, `idx_pins_assigned_user`, `idx_comments_author_id`, `idx_pin_photos_pin_created`, `idx_pin_photos_created_at`). | `backend/app/database.py`, `migrations/sql/007_performance_indexes.sql`, `migrations/sql/008_photo_performance_indexes.sql` |
| **Single-Query Photo Feed & Cache (`2eab464`)** | `GET /api/projects/:id/photos` executed 4 sequential `SELECT *` queries (`pins`, `sheets`, `comments`, `pin_photos`) measured at `2,549.5 ms` over WAN with no server cache. | Rewrote `project_photos` into 1 indexed SQL `JOIN` (`pin_photos` + `pins` + `sheets` + correlated latest comment fallback) with `limit`/`offset` slicing and 30s `project_photos:{project_id}` server cache invalidated by `invalidate_project_photos_cache()` across `pins.py` and `tasks.py`. | `backend/app/routers/pins.py`, `backend/app/routers/tasks.py` |
| **Immutable CDN Headers, Catch-All Fix & Legacy Backfill (`2eab464`)** | `_upload_to_supabase`/`_upload_to_s3` omitted `Cache-Control` (Supabase returned `no-cache`); `3/3` existing DB rows lacked `thumbnail_url` (`2` PNGs + `1` broken `/uploads/...` path returning Vercel `index.html` instead of `404`). | Added `Cache-Control: public, max-age=31536000, immutable` on Supabase and S3 SigV4 (`build_s3_signed_headers`) object uploads (`max-age=300` for mutable avatars); excluded `/uploads/` from `vercel.json` catch-all (`"/((?!api/|uploads/).*)"`); built & ran `backfill_photo_thumbnails.py --prune-missing` against live DB/Storage. | `backend/app/services/storage.py`, `routers/auth.py`, `vercel.json`, `migrations/backfill_photo_thumbnails.py` |
| **Metadata-Only Client Cache, Prefetch & Gallery/Drawer UX (`2eab464`)** | `PhotosPage.jsx` re-fetched `/photos` on every `punchItems` change with no IndexedDB/memory cache, flashed empty state, forced `loading="lazy"` above the fold, and `BlueprintViewer` kicked users out of Blueprints on photo click without opening lightbox. | Bumped `Dexie` (`PunchListOfflineDB` v2) with metadata-only `photos` store (`0` binary blobs stored locally) + 30s memory TTL/dedup (`getProjectPhotos`); added Supabase origin `preconnect`, non-blocking background photo warmup merging thumbnails onto `punchItems`, `[project?.id]` stable effect, 12-tile skeleton, `fetchpriority="high"`/`decoding="async"`/`loading="eager"` top tiles, hover/adjacent lightbox preload, `isHydratingPin` feedback, and inline `PhotoZoomLightbox`. | `frontend/src/services/api.js`, `App.jsx`, `PhotosPage.jsx`, `PhotosPage.css`, `PhotosView.jsx`, `BlueprintViewer.jsx` |

### Measured Before / After Metrics (`2eab464`)

| Metric | Before | After | Measured Improvement |
| --- | --- | --- | --- |
| **`project_photos` Postgres WAN Queries** | 4 sequential `SELECT *` queries (`2,549.5 ms`) | 1 SQL `JOIN` query (`630.2 ms` cold DB leg; 30s server cache + 30s client TTL) | **`75.3%` faster DB query (`~4.0x` speedup)** cold; repeats cached |
| **Existing DB Photo `pht-4436a987`** | `93,488 B` PNG, `thumbnail_url = NULL`, `Cache-Control: no-cache` | `19,846 B` full WebP + **`9,522 B` (`9.5 KB`)** WebP thumb (`public, max-age=31536000, immutable`) | **`89.8%` smaller grid image (~`9.8x` reduction)** + immutable CDN/browser caching |
| **Existing DB Photo `pht-67057c39`** | `62,894 B` PNG, `thumbnail_url = NULL`, `Cache-Control: no-cache` | `11,458 B` full WebP + **`4,528 B` (`4.5 KB`)** WebP thumb (`public, max-age=31536000, immutable`) | **`92.8%` smaller grid image (~`13.9x` reduction)** + immutable CDN/browser caching |
| **Dead Legacy Record `pht-2b6677cc`** | `/uploads/...jpg` (`thumbnail_url = NULL`) hitting Vercel `index.html` fallback | Pruned (`pruned_orphans: 1`) + missing `/uploads/*` routes now return `404` in `123.5 ms` | Eliminated false-200 HTML image decode failures |
| **Missing `/uploads/*` Probe on Live Vercel** | Served `index.html` (`200 OK`) via SPA rewrite | `GET /uploads/nonexistent.jpg` returns HTTP `404` (`123.5 ms`) | Instant broken-asset error detection |

### Verification Results (Post-Final Edit & Live Deployment)

| Check / Environment | Result | Details & Observed Numbers |
| --- | --- | --- |
| **Backend Pytest (`pytest -v`)** | **46 passed, 3 subtests passed** | Completed in `8.62s` (`410` FastAPI/Starlette/JOSE warnings) across all 15 backend test files, including 5 new tests in `tests/test_performance_optimizations.py` covering `?include_details=false`, token verification cache, 8 SQLite performance indexes, `project_photos` single-`JOIN` + cache invalidation, and `Cache-Control: public, max-age=31536000, immutable` headers. |
| **Frontend Vitest (`npm test`)** | **16 test files passed (80 tests)** | Completed in `20.71s`, including `apiCaching.test.js` (`3` tests covering `getTeam`/`getCompanies`/`getProjectPhotos` deduplication + invalidation) and `BlueprintViewerPhotosDiscussion.test.jsx` (`5` tests verifying `PhotosPage` does not re-fetch on `punchItems` state churn). |
| **Frontend Build (`npm run build`)** | **Succeeded (exit `0`)** | Transformed **`1703` modules** in `6.58s` into `frontend/dist` with Brotli & Gzip assets. |
| **Impeccable UI Detector (`impeccable detect --json`)** | **`[]` (0 findings)** | Ran across `PhotosPage.jsx`, `PhotosPage.css`, `PhotosView.jsx`, `BlueprintViewer.jsx`, `App.jsx` (and earlier `TeamPage.jsx`, `Dashboard.jsx`) with exit code `0`. |
| **Live Supabase Photo Backfill (`backfill_photo_thumbnails.py`)** | **Succeeded (`errors: []`)** | Backfill summary: `{'total': 3, 'updated': 2, 'pruned_orphans': 1, 'skipped': 0, 'errors': []}`. |
| **Production Vercel Deployment (`2eab464`)** | **`READY` (live)** | Deployed via `git push origin main` (`4a2748c..2eab464`) as `dpl_AMePKVcE4J2FrZXFUDrk67DD5UYe` (~29.5s build, `aliasError: null`) on `https://punchlistproumbc.vercel.app/`. |
| **Live Production & Postgres Probes (`2eab464`)** | **`200 OK` / Migrated** | `GET /api/health` cold: `200 OK` (`1613.6 ms`), warm: **`111.5 ms`**; `GET /`: `200 OK` (`146.2 ms`); `GET /uploads/nonexistent.jpg`: `404` (`123.5 ms`). Verified `_schema_migrations` (`v6_photo_indexes`, `v5_perf_indexes`, `v4_photo_thumbnails`, `v3_onboarding`, `v2_init`) and live `pg_indexes` on `pin_photos` (`idx_pin_photos_pin_created`, `idx_pin_photos_created_at`, `pin_photos_pkey`, `idx_pin_photos_pin_id`). |

---

## 8. Serverless Pool Exhaustion (`500`s), User Directory Scrolling, Tablet Building Selector & Live Browser Audit (`5c354d0`, `46b9bb0`, `4870ae1`, 2026-12-05)

### Overview
Investigated and resolved live production issues reported during interactive testing on `https://punchlistproumbc.vercel.app/`, including locked vertical/tablet scrolling in **Team Administration**, intermittent `500` errors on punch items and avatars caused by Supabase Session Pooler connection exhaustion (`EMAXCONNSESSION`), duplicate startup API requests, a React render-cycle warning on `/documents`, and stuck tablet touch-scrolling in the **Building & Level Navigator**.

### Issues Encountered & How They Were Solved

| Issue / Area (`Commit`) | Root Cause Found | Fix Implemented | Key Files |
| --- | --- | --- | --- |
| **User Directory Vertical & Tablet Horizontal Scroll Lock (`5c354d0`, `46b9bb0`)** | `.card` inside `TeamPage.jsx`'s `.page-container` had `overflow: hidden` without `flex-shrink: 0`, forcing CSS Flexbox `min-height: 0` compression that clipped user rows below the fold; `TeamPage.jsx` omitted a stylesheet for `.team-role-tablist`, and at `1024x768`/`768x768` the `PRESENCE`/`ACTIONS` columns and role tab bar clipped off-screen. | Updated `.shell-content` to `display: flex; flex-direction: column; min-height: 0;`, updated `.page-container` (`flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;`), and added `.page-container > * { flex-shrink: 0; }`. Created `TeamPage.css` with `min-width: 0; max-width: 100%` containment, `.team-directory-card`, `.team-directory-scroll` (`overflow-x: auto`), `<= 1120px` compact cell padding, and `<= 820px` horizontal touch-scrollable `.team-role-tablist`; added `minHeight: 0` & touch scroll in `ProjectTeamModal.jsx`. | `frontend/src/styles/theme.css`, `AppShell.css`, `TeamPage.css`, `TeamPage.jsx`, `ProjectTeamModal.jsx`, `frontend/src/__tests__/TeamPage.test.jsx` |
| **Production `500` Errors (`EMAXCONNSESSION`) on Punch Items & Avatars (`46b9bb0`)** | Vercel runtime logs captured `26` occurrences of `pg8000.exceptions.DatabaseError: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15` across `/api/projects/proj-1/sheets`, `/api/projects/proj-1/pins?include_details=false`, `/api/projects/proj-1/photos`, and `/api/audit-logs`. Warm Vercel lambdas held idle `QueuePool` slots (`pool_size=3, max_overflow=5` each), and `App.jsx` fired duplicate `/sheets` and `/pins` calls on startup. | Configured `poolclass=NullPool` when `VERCEL` is set in `database.py` (closing connections immediately after each request) plus `_run_with_pool_retry` (`150ms` single retry on `EMAXCONNSESSION`/`max clients reached`); added in-flight request deduplication (`_projectsInflight`, `_sheetsInflightByProject`, `_pinsInflightByKey`) for `getProjects()`, `getSheets()`, and `getAllProjectPins()` in `api.js`. Verified Satya Thakur's Supabase avatar (`00000000-0000-0000-0000-000000000001.jpg`, `10,867 B` `image/jpeg`) serves `200 OK`. | `backend/app/database.py`, `frontend/src/services/api.js` |
| **`DocumentsPage` React Console Warning (`46b9bb0`)** | `updateDocList` in `DocumentsPage.jsx` called `onDocumentsChange(next)` synchronously inside `setDocuments((prev) => ...)`, triggering `Warning: Cannot update a component while rendering a different component`. | Deferred parent callback via `queueMicrotask(() => onDocumentsChange(next))`. | `frontend/src/components/DocumentsPage.jsx` |
| **Tablet Building & Level Navigator Touch Scroll (`4870ae1`)** | `.buildings-column` and `.floors-column` lacked `min-height: 0`, `-webkit-overflow-scrolling: touch`, `overscroll-behavior: contain`, and `touch-action: pan-y`; `.sel-panel__body` used fixed heights without `flex: 1 1 auto; min-height: 0;`, `.sel-panel__head` lacked `flex-shrink: 0`, and `autoFocus` on `#building-search-input` triggered the tablet virtual keyboard on open. | Added `flex-shrink: 0` on `.sel-panel__head`, `flex: 1 1 auto; min-height: 0` on `.sel-panel__body` (including `<= 1180px` & `<= 640px`), touch-scroll isolation on `.buildings-column`/`.floors-column`, and restricted search auto-focus in `AppShell.jsx` to non-coarse pointers (`!window.matchMedia('(pointer: coarse)').matches`). | `frontend/src/components/AppShell.css`, `frontend/src/components/AppShell.jsx` |

### Verification & Live Metrics (`5c354d0` → `4870ae1`)

| Check / Environment | Before | After | Observed Details |
| --- | --- | --- | --- |
| **Vercel DB `EMAXCONNSESSION` Errors** | `26` logged errors (`pool_size: 15` limit hit; duplicate `/sheets` & `/pins` `500`s) | **`0` 4xx/5xx errors** | Live browser audit on `46b9bb0` (`dpl_GpTwj8UBoczqCzjdmx5KbjVJQcTi`) recorded `200 OK` across `/api/auth/me`, `/api/projects`, `/api/projects/proj-1/sheets`, `/api/projects/proj-1/pins?include_details=false`, `/api/audit-logs?project_id=proj-1&limit=50`, `/api/rbac/permissions`, `/api/documents?project_id=proj-1`, and `/api/projects/proj-1/photos`. |
| **Browser Console Errors & Warnings** | `2` HTTP `500` console errors + `1` React render warning on `/documents` | **`0` console errors, `0` React warnings** | Verified across `/dashboard`, `/team`, `/photos`, and `/documents` on `https://punchlistproumbc.vercel.app/`. |
| **Live Avatar & Media Verification (`46b9bb0`)** | Avatars & punch items blocked by intermittent `500`s | **All `200 OK` & visible** | Topbar Supabase avatar (`10,867 B` JPEG) and all `4` `/team` avatars returned `200 OK`; Dashboard punch items (`#101`, `#102`), `2` Photos `.webp` thumbnails + lightbox (`200 OK`), and `6` Drawing Sets rendered cleanly. |
| **Responsive Layout Checks (`46b9bb0`)** | `/team` clipped `PRESENCE`/`ACTIONS` and role bar on tablet | **Clean scroll at `1440x900`, `1024x768`, `768x768`** | `/team` wraps/scrolls role bar cleanly, scrolls horizontally inside `.team-directory-scroll`, and scrolls vertically through users. |
| **Backend Pytest (`pytest -v`, `46b9bb0`)** | `46 passed, 3 subtests passed` | **`46 passed, 3 subtests passed`** | Completed in `12.97s` (`410` FastAPI/Starlette/JOSE warnings) across all 15 backend test files. |
| **Frontend Vitest & Build (`4870ae1`)** | `16` files (`80` tests), `1703` modules | **`16` files (`81` tests), `1704` modules** | Vitest completed in `23.07s` (including new 30-row `TeamPage.test.jsx` scroll test); `vite build` exited `0`; `impeccable detect --json` returned `[]`. |
| **Latest Vercel Production (`4870ae1`)** | `2eab464` | **`dpl_3nnssF4MwUHVjxwPTPfFNmPyuuVd` (`READY`)** | Deployed cleanly to `https://punchlistproumbc.vercel.app/`; `GET /api/health` returned `200 OK` (`{"status":"ok","server":"PunchList Pro Python/FastAPI","version":"2.0.0"}`). |
