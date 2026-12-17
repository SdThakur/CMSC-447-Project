# PunchList Pro — Bug Audit & Implementation Plan

Audit date: 2026-12-17. Tested in two passes:

1. A **local** copy (SQLite, a generated test admin) for API probing and for anything that writes data.
2. A **read-only** pass on your **real account and data** (local backend connected to your Supabase database): all 5 uploaded sheets at desktop, tablet and phone sizes, pin details, Photos, Documents and Dashboard. Nothing was created or changed in production. The only cleanup was removing two leftover local-test records from this browser's own offline cache.

How it was tested:
- **Automated:** backend `pytest` (46 passed), frontend `vitest` (63 passed) and `vite build` (succeeds), `npm audit`, `pip-audit`, pyflakes.
- **Live, in the browser:** landing, login, Dashboard, Documents, Photos, Team, Settings, blueprint upload and view, pin create and resolve, quick search, export dialog, all four export endpoints. Checked at desktop (1440×900), tablet and phone (375×812) sizes.
- **API probes:** missing, garbage and no tokens; malformed bodies; invalid enum values; path traversal; login rate limiting.
- **Code review:** auth, routing, upload and file serving, sync, the frontend auth and storage paths.

Severity scale: **P0** = exploitable now / data at risk · **P1** = real bug users will hit · **P2** = quality, UX, maintainability · **P3** = nice to have.

---

## Part A: Bugs found

### P0: Critical security

| # | Bug | Evidence | Where |
|---|-----|----------|-------|
| A1 | **No token means you are the admin.** Any request with no `Authorization` header is logged in as `uw61778@umbc.edu`, or as any admin if that account doesn't exist. | `curl /api/team` with no token returns `200` and the full directory. | `backend/app/auth.py:255-273` |
| A2 | **An invalid token also means you are the admin.** A garbage or expired token that fails JWT and Supabase verification falls through to a "demo dev mode" branch that returns the admin user. | `Authorization: Bearer abc.def.ghi` returns `200` on `/api/projects`. | `backend/app/auth.py:351-361` |
| A3 | **Forged JWTs are trusted.** If a valid-signature token names a user who isn't in the DB, the token's own claims (including `role`) become the user. The default secret is hard-coded (`punchlist-pro-secret-key-2026`), so anyone could mint `role: admin` tokens on any deploy that never set `JWT_SECRET`. | Code path `auth.py:303-305`, default at `config.py:32`. | `auth.py`, `config.py` |
| A4 | **The plain-text password is saved in localStorage** when "Save password" is ticked. Any XSS, browser extension or shared computer can read it. | `localStorage.punchlist_saved_creds = {email, password}`. | `frontend/src/components/LoginPage.jsx:45-57` |
| A5 | **Avatar path traversal.** `uid` goes straight into a file path, so any `.png/.jpg/.jpeg/.webp` on the server disk can be read, with no auth needed. | `/api/auth/avatar?uid=../../../frontend/public/apple-touch-icon` returns `200 image/png`. | `backend/app/routers/auth.py:226-250` |
| A6 | **All uploads are public.** `/uploads/*` is a static mount with no auth. Sheet PDFs, documents and photos can be fetched by anyone who knows or guesses the filename. | `GET /uploads/<sheet>.pdf` with no token returns `200`. | `backend/app/main.py:75` |
| A8 | **Blueprint files are in a public Supabase bucket.** Your real sheets' `pdf_url` / `image_url` point to `…/storage/v1/object/public/…`. Anyone with the link can download the drawings, no matter what the app's auth or RBAC says. | Found on your live data: all 5 sheets use `object/public` URLs. | `services/storage.py`, Supabase bucket settings |
| A7 | **The offline sync endpoint has no permission check.** Any logged-in user, even a subcontractor, can create pins in any project through `/api/sync/batch`. On SQLite it uses `INSERT OR REPLACE`, so it can overwrite an existing pin by id. It also returns raw SQL error text to the client. | Probe returned `IntegrityError … [SQL: INSERT OR REPLACE …]`. | `backend/app/routers/sync.py` |

> ⚠️ **Production impact.** A1 and A2 ship in the deployed code, so the live site most likely lets anonymous users read and change everything as admin. After fixing, rotate `JWT_SECRET` and the Supabase service key, and check `audit_logs` for changes you don't recognize.

**Why A1 and A2 can't simply be deleted:** the frontend depends on them today.
- The blueprint viewer loads `/api/sheets/:id/pdf` through pdf.js with **no auth header** (`BlueprintViewer.jsx:95`, `NewPunchModal.jsx:136`, `pdfRenderer.js`).
- "Launch Demo" (`DEMO_USER` in `App.jsx`) has no token at all. It works only because the backend treats it as admin, so demo visitors effectively hold admin API rights.
- Photo `<img>` tags and document download links may rely on it too.

The fix must land on both ends at once (see Phase 1).

### P1: Functional bugs

| # | Bug | Evidence | Where |
|---|-----|----------|-------|
| B1 | **Pin status accepts any string.** `{"status":"banana"}` is saved, which breaks filters, counts and exports. | `PATCH /api/pins/:id/status` returns `200`. | `routers/pins.py:528`, `permissions.validate_status_transition` |
| B2 | **A missing `status` field crashes the endpoint (500)** because of an unguarded `body["status"]`. | `PATCH …/status` with `{}` returns `500`. | `routers/pins.py:536` |
| B3 | **Pin priority accepts any string** (`"zzz"` is saved). Most routes take `body: dict`, so nothing validates input. | `PUT /api/pins/:id` returns `200`. | `routers/pins.py`, `tasks.py`, `sync.py` |
| B4 | **Users without a photo get the "Demo Visitor" avatar** (a grey "DV" badge) instead of their own initials. | The header and Settings show "DV" for "Facility Administrator". | `frontend/src/App.jsx:183` |
| B5 | **The login rate limit doesn't hold.** It is 100 requests per minute, the client IP comes from a spoofable `X-Forwarded-For`, and on Vercel the in-process fallback is per-instance. | 12 rapid bad logins: all `401`, never `429`. | `middleware/rate_limiter.py` |
| B6 | **`/api/users` returns every user's email and phone** to any logged-in role, including subcontractors. | `GET /api/users` as any role. | `routers/users.py:21` |
| B7 | **Sync behaves differently per database:** Postgres uses `ON CONFLICT DO NOTHING`, SQLite uses `INSERT OR REPLACE`. Offline replays can silently drop changes or overwrite pins. | Code. | `routers/sync.py:37,50` |
| B8 | **Mobile blueprint view:** the sheet doesn't fit the screen width (it opens at 21% in a corner), the coordinate HUD wraps onto two lines, and the floating toolbar covers the sheet. | Screenshot at 375×812. | `BlueprintViewer.jsx` / `.css` |
| B9 | **Pins shrink with the zoom level, so they're hard to see and hit on tablets and phones.** The pin layer sits inside the `transform: scale(zoom)` layer. At the tablet default (49%) a pin is **18×26 px** with ~5 px trade text; on a phone (21%) it's about 8 px. My first tap on a real pin at tablet size missed. Nearby pins pile up (two Architectural pins on the Engineering Ground Floor sheet overlap), and pins have no accessible label. | Measured the DOM on your Engineering Ground Floor sheet. | `BlueprintViewer.jsx` (`.cad-pin-wrapper`) |
| B10 | **The offline cache shows stale and foreign data.** IndexedDB (`PunchListOfflineDB`) is merged into live results but never reconciled with the server or scoped to the signed-in user or API server. A sheet from another environment showed up in your real Documents list until I removed it by hand. A sheet deleted on the server would also linger. | Documents listed "A-101 Administration Building", which the API didn't return; it came from IndexedDB. | `services/api.js` (sheets/pins/photos cache) |
| B11 | **An empty description is saved as stock text.** If the description is left blank, the pin gets "Visual defect flagged during field punch walk.", which looks like a real field note. | Your pin #103 "testt" carries this text. | `NewPunchModal.jsx:336` |
| B12 | **Overlays cover parts of the drawing.** The sheet-ID badge in the bottom-left corner sits under the "Trades on Sheet" card on every sheet (on ILSB it also covers the UMBC logo). The top-left breadcrumb card covers the drawing's own title block. | Your Engineering, ILSB and ITE sheets at 1440×900. | `BlueprintViewer.jsx` / `.css` |
| B13 | **The same data is fetched several times per page load:** `/api/documents` about 3×, `/api/rbac/permissions` 2×, `/api/audit-logs` 2× on every navigation. That wastes Supabase pooler connections, the same limit behind the earlier `EMAXCONNSESSION` 500s. | Backend access log while browsing your account. | `App.jsx` data loading, `DocumentsPage.jsx` |

### P2: Misleading or leftover UI

| # | Issue | Where |
|---|-------|-------|
| C1 | **"SOC 2 Type II Certified" badge.** This is an unverifiable compliance claim on a student or internal project, and a legal and trust risk. Remove it or reword it. | `SettingsPage.jsx:400` |
| C2 | **The sync badge in the header is a demo toggle** ("Click to cycle offline sync state (demo)"). Clicking it fakes offline and online states. It should reflect the real `navigator.onLine` value and the size of the IndexedDB `syncQueue`. | `AppShell.jsx:133-150` |
| C3 | **Hard-coded personal email** `uw61778@umbc.edu` appears in the backend auth fallback, as Settings placeholders, and in `mockData.CURRENT_USER`. | `auth.py`, `SettingsPage.jsx:574,768`, `mockData.js:66` |
| C4 | Dead exports in `mockData.js`: `CURRENT_USER`, `PRODUCT_STATS`, `TEAM_MEMBERS`. | `data/mockData.js` |
| C5 | Three native `alert()`/`confirm()` calls, which look inconsistent with the app's own dialogs and block the UI. | various components |
| C6 | Small polish items seen on your data: <ul><li>The Documents "Size" column shows "Blueprint Sheet" instead of a file size.</li><li>Sheet names come from raw filenames (`ENGINEERING-BUILDING-AED-GROUND-…-2-1`).</li><li>Trade names show lowercase in the legend ("electrical systems").</li><li>The Dashboard "Critical / Overdue = 0" card shows a full orange bar.</li><li>"Recent Activity · Field Updates" mixes in account-admin events (suspend/reactivate).</li></ul> | `DocumentsPage.jsx`, `sheets.py` naming, `BlueprintViewer.jsx`, `Dashboard.jsx` |

### What works well on your real data
- All 5 real sheets render crisply: the three Engineering PDFs (ground, 1st and 2nd floor) through pdf.js, and the ILSB and ITE image sheets. The "blank sheet" look in small screenshots turned out to be thin CAD lines at reduced scale; at full resolution the floor plans are clear.
- Pin details, photo thumbnails, the Photos page, Dashboard, Documents and Team all load with no console errors and no server errors. The Socket.IO errors in the console date only from the server restarts.

### Dependency vulnerabilities

| Package | Current | Advisories | Target |
|---|---|---|---|
| `pypdf` | 4.3.1 | 103 (malicious-PDF DoS, parsing) | ≥ 6.21.4. Uploaded blueprints are untrusted PDFs, so this matters. |
| `starlette` (via FastAPI 0.115) | 0.38.6 | 14 | Upgrade FastAPI to a release using starlette ≥ 1.3.1 |
| `python-multipart` | 0.0.9 | 14 (upload DoS) | latest |
| `python-jose` | 3.3.0 | 6, plus the unmaintained `ecdsa` | Replace with `PyJWT` |
| `python-socketio` | 5.11.4 | 4 | latest 5.x |
| `python-dotenv`, `pg8000` | — | 2 each | latest |
| `ws` (via `socket.io-client`) | 8.x | high, DoS | `npm audit fix` (socket.io-client 4.8.4) |

---

## Part B: Implementation plan

### Phase 1: Security hotfix (P0). Ship first, as one change.

1. **Fix authentication** (`backend/app/auth.py`):
   - Delete both default-admin fallbacks (the no-token branch and the "demo dev mode" branch). No token gives `401`, an invalid token gives `401`.
   - JWT path: if the user in the token isn't in the DB, return `401`. Never build a user from token claims.
   - `config.py`: refuse to start when `PYTHON_ENV=production` (or `VERCEL` is set) and `JWT_SECRET` is missing or a known default.
   - Swap `python-jose` for `PyJWT` in the same change.
2. **Make authenticated file loading work on the frontend:**
   - pdf.js: `getDocument({ url, httpHeaders: { Authorization: 'Bearer …' } })` in `pdfRenderer.js`. Pass the URL from `BlueprintViewer` and `NewPunchModal` unchanged.
   - Photos, documents, exports: use `authFetch` and a blob URL, or short-lived signed URLs from the backend (`?sig=…&exp=…`, HMAC with the JWT secret, 5-minute TTL). Signed URLs are better for `<img>`. Add `GET /api/files/sign`.
   - Avatars stay public on purpose, but only by validated id (see 4).
3. **Rebuild demo mode safely:**
   - Option A (recommended): a backend `POST /api/auth/demo` that issues a short-lived token for a real `demo` user with the `owner` (read-only) role, scoped to a seeded demo project.
   - Option B: a fully client-side demo with static fixtures.
   - Either way, the demo must never reach write endpoints.
4. **Avatar endpoint:** check that `uid` is a UUID or `^[A-Za-z0-9_-]{1,64}$`, resolve the path, and confirm it stays inside `avatars/`. Apply the same containment check to `/uploads/` paths stored in `avatar_url`.
5a. **Make the Supabase bucket private (A8):**
   - Switch the storage bucket to private.
   - Store object paths, not public URLs.
   - Have the backend issue short-lived signed URLs (`createSignedUrl`, ~10 min) after checking project access.
   - Run a one-time migration that rewrites the existing `pdf_url` / `image_url` / `thumbnail_url` values, using a dry-run first and a backup of those columns.
5. **Remove the public `/uploads` static mount.** Serve files through authenticated routes that check project access. Keep public `Cache-Control` only for avatars.
6. **Sync endpoint:**
   - Require `pin.create` and project access for each mutation.
   - Use one upsert rule for both databases: insert if new; if it exists, apply only when the caller may update it, with last-write-wins by `updated_at`.
   - Assign `item_number` on the server.
   - Return generic error codes, not raw SQL.
7. **Login password storage:** keep "Remember me" but store only the email. Drop the password field from `localStorage`, and add a migration that deletes any existing `punchlist_saved_creds` on load.
8. **Tests to add:**
   - `test_auth_hardening.py`: no token → 401; garbage token → 401; valid signature but unknown user → 401; production config refuses the default secret.
   - Avatar traversal → 400.
   - Unauthenticated `/uploads` → 401/404.
   - Sync permission matrix.
   - Frontend: `pdfRenderer` sends the auth header; `LoginPage` never stores the password.
9. **Production follow-up (yours to do):** deploy, rotate `JWT_SECRET` and the Supabase service-role key in Vercel env, review `audit_logs` for unexpected writes, and invalidate existing sessions (the secret rotation does this).

### Phase 2: Input validation & API correctness (P1)

1. Replace `body: dict` with Pydantic models built on `Literal`/`Enum` types: `PinStatus`, `Priority`, `Discipline`. Do this for pins (create, update, status), tasks, sync and team updates. This fixes B1, B2 and B3, and returns `422` with field errors instead of `500`.
2. One shared `STATUS_TRANSITIONS` table used by both `validate_status_transition` and the frontend (export it from `/api/rbac/permissions`, so the frontend stops duplicating it).
3. Rate limiting:
   - Trust `X-Forwarded-For` only behind the known proxy (Vercel sets `x-real-ip` / `x-vercel-forwarded-for`).
   - Auth limit: 10 per minute per IP plus 5 failures per 15 minutes per email (lockout with backoff).
   - Require Redis (Upstash from the Vercel Marketplace) in production. The in-process fallback is for dev only.
4. `/api/users` and `/api/team`: return email and phone only to admins or GCs. Other roles get name, company, role and avatar.
5. Replace the deprecated `@app.on_event("startup")` with a lifespan handler. Use timezone-aware datetimes (removes the 410 test warnings).
6. Data clean-up script: normalize any existing rows whose `status` or `priority` is outside the allowed sets (production may already have them).

### Phase 3: Dependency upgrades

1. Backend: `pypdf ≥ 6.21.4` (check the `PdfReader`/`PdfWriter` API changes in `export.py` and `sheets.py`), FastAPI and Starlette, `python-multipart`, `python-socketio`, `python-dotenv`, `pg8000`. Run `pip-audit` in CI.
2. Frontend:
   - Now: `npm audit fix` (ws), patch bumps (supabase-js, dexie, socket.io-client, vitest).
   - Later, as a separate PR: React 19, Vite 8, pdfjs-dist 6, lucide-react 1.x.
3. CI: add `pip-audit` and `npm audit --audit-level=high` as non-blocking warnings first, then blocking.
4. Keep root `requirements.txt` and `backend/requirements.txt` identical (add a CI diff check). Today they differ on `pypdfium2`.

### Phase 4: Frontend fixes & cleanup (P1/P2)

1. **B4, avatar fallback:** when there's no avatar, show the initials badge (`Avatar` already supports this). Remove the `DEMO_USER.avatar_url` fallback at `App.jsx:183`.
2. **C2, real sync status:** drive the badge from `navigator.onLine`, the `online`/`offline` events and `localDb.syncQueue.count()`. States: Synced / Syncing n / Offline (n queued). Remove the click-to-cycle demo behavior.
3. **C1:** remove "SOC 2 Type II Certified". If a trust line is wanted: "Data encrypted in transit · Role-based access".
4. **C3/C4:** remove the hard-coded personal email and the dead `mockData` exports. Rename `mockData.js` to `constants.js`, since it now holds only real constants (`TRADES`, `INITIAL_SETTINGS`).
5. **C5:** replace `alert`/`confirm` with the existing modal and toast pattern.
6. **B8, mobile blueprint:**
   - Fit-to-width on load and on rotation.
   - Center the sheet.
   - Shorten the HUD under 480px wide (`X 27% · Y 26% · D-3`, no wrapping).
   - Collapse the floating toolbar into a bottom sheet or FAB on phones.
   - Pin hit targets of at least 44px.

7. **B9, pins at constant screen size:**
   - Move the pin layer out of the zoomed layer into a screen-space overlay that places pins at `sheetToScreen(x_pct, y_pct)`, or counter-scale each pin with `scale(1/zoom)`.
   - Pin body 28–32 px with a ≥ 44 px invisible hit area, and readable trade text at any zoom.
   - Cluster pins that sit under 24 px apart ("3" bubble that expands on tap).
   - `aria-label="Pin #103 Architectural, High, Open"` and keyboard focus.
   - Add a test: a pin's rendered size is the same at 25% and 200% zoom.
8. **Tablet-first viewer defaults (B8 + B9):**
   - Fit-to-width on open; in portrait, fit-to-height when that fills the screen better.
   - Remember each sheet's last zoom and pan.
   - Pinch-zoom and double-tap-to-zoom on touch.
   - An optional "darken lines" toggle that thickens the very thin CAD lines in your Engineering PDFs at low zoom (pdf.js render with higher `scale` + CSS `image-rendering`, or contrast boost on the canvas).
9. **B10, offline cache correctness:**
   - Namespace the Dexie DB per `user.id` + API origin (`PunchListOfflineDB:<uid>@<host>`).
   - After a successful fetch, replace the cached set for that project (`clear` + `bulkPut` in one transaction) instead of merging.
   - Show cached data only while offline or before the first response arrives.
   - Clear the cache on logout.
10. **B11:** save an empty description as empty. Show "No description" as placeholder text in the UI only.
11. **B12, overlay layout:**
    - Move "Trades on Sheet" to the right side (or make it collapsible) so the sheet-ID badge is never covered.
    - Reserve space for the top breadcrumb card when fitting the sheet, so the drawing's title block stays visible.
12. **B13, fetch de-duplication:** use one data-loading layer (TanStack Query, or a small in-flight promise cache like the existing `_meInFlightPromise`) for documents, rbac and audit-logs, with a 30–60 s stale time. Target: each endpoint at most once per page load.
13. **C6 polish:**
    - Real file size in Documents.
    - Friendly sheet names: "A-101 · Engineering · Ground Floor", from the building, floor and sheet number rather than the filename.
    - Title-case trade labels.
    - Neutral bar when Critical = 0.
    - Split field events from admin events in Recent Activity.

### Phase 5: Frontend enhancements (UX & design)

Ordered by value for field use (tablet-first construction teams):

1. **Split `App.jsx` (1,798 lines):** move routing to `react-router` (paths already exist: `/dashboard`, `/blueprints?…`). Move auth, project and RBAC state into context providers. This makes the pages testable and cuts re-renders.
2. **Error and empty states:** a per-route error boundary with retry; consistent empty states with a primary action. For example, the empty blueprint screen should offer "Upload blueprint" for that building and floor directly.
3. **Pin workflow polish:**
   - Show a status timeline on the pin panel.
   - Undo toast after "Mark Resolved".
   - Bulk select on the dashboard table (assign, change status, export selected).
   - Filter chips that persist in the URL.
4. **Photo capture on tablets:** `capture="environment"` on the photo input, a compression progress indicator, and visible retry for uploads queued offline. Also check that `Permissions-Policy: camera=()` still allows file-input capture.
5. **Dashboard:**
   - Make the KPI cards clickable as filters.
   - Fix the misleading full orange bar on "Critical / Overdue = 0".
   - Add an overdue trend sparkline and a "my items" quick filter per role.
6. **Accessibility:**
   - Real `alt` text on avatars and photos.
   - Visible focus rings on canvas tools.
   - Keyboard pin placement (arrow-key nudge, Enter to drop).
   - Respect `prefers-reduced-motion`.
   - Run axe in Vitest for the main pages.
7. **Performance:**
   - Load `vendor-pdfjs` (358 KB) and `vendor-supabase` (220 KB) only on routes that need them; Supabase is only needed when Supabase auth is configured.
   - Use `react-window` for the team and pin tables once there are hundreds of rows.
8. **Visual consistency:** one design-token pass in `theme.css` (spacing, radius, elevation), one button and badge set, dark mode through the existing CSS variables.

### Phase 6: Verification & rollout

1. All new tests green, and the full backend and frontend suites green.
2. Browser regression run at 1440×900, 1024×768 and 375×812: login, demo, blueprint upload, view and pin, photo upload, export, team provisioning, settings.
3. A Vercel **preview** deployment, checked before promoting to production. Rotate secrets after the production deploy.
4. Commit plan:
   - `security: remove admin auth fallback, authenticated file access, demo tokens` (Phase 1)
   - then one commit or PR per later phase.

---

## Suggested order & effort

| Phase | Scope | Rough size |
|---|---|---|
| 1 Security hotfix | Backend auth, file access, demo, sync, login storage, tests | Large: the most important, do now |
| 2 Validation | Pydantic models, rate limit, PII scoping | Medium |
| 3 Dependencies | Patch and minor upgrades plus CI audit | Small–Medium |
| 4 Frontend fixes | Avatar, sync badge, claims, pin sizing and clustering, tablet viewer, offline cache, overlays, fetch de-dup | Medium–Large (B9 and B10 matter most for field use) |
| 5 Enhancements | Router split, UX, a11y, performance | Large, incremental |
| 6 Rollout | Preview deploy, secret rotation | Small |
