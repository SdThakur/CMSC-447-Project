# PunchList Pro

A punch-list app for construction teams. Inspectors drop pins on a floor plan, attach photos, and assign each item to a trade. Subcontractors fix the work and move the item along. The general contractor and the facility administrator review it and close it out, and every change lands in an audit log.

It works on tablets in the field and on laptops in the site office. Built for CMSC 447 at UMBC.

Live site: [punchlistproumbc.vercel.app](https://punchlistproumbc.vercel.app)

| Dashboard | Drawing viewer |
| :---: | :---: |
| ![Dashboard with the punch list, status counts, sign-off queue and recent activity](assets/screenshots/dashboard.png) | ![Floor plan with numbered pins, each tagged with its trade](assets/screenshots/blueprints.png) |

| New punch item | Item details |
| :---: | :---: |
| ![New punch form: the drawing on the left with the pin placed, details on the right](assets/screenshots/new-punch.png) | ![Details panel for item 101 with its photo, history and actions](assets/screenshots/pin-details.png) |

| Photos | Documents |
| :---: | :---: |
| ![Photos page grouped by issue, progress and completion](assets/screenshots/photos.png) | ![Documents page with specs, RFIs, submittals and drawing sets](assets/screenshots/documents.png) |

| Team | Dark mode |
| :---: | :---: |
| ![Team page with roles, statuses and a pending approval](assets/screenshots/team.png) | ![Drawing viewer in dark mode; the drawing stays on white paper](assets/screenshots/dark-mode.png) |

| Landing page | Phone |
| :---: | :---: |
| ![Public landing page with a sample drawing](assets/screenshots/landing.png) | <img src="assets/screenshots/phone.png" alt="Dashboard on a phone with the bottom tabs and the New punch button" width="260"> |

The screenshots use made-up sample data (people, companies and photos), not a real project.

## Contents

- [What it does](#what-it-does)
- [How it is built](#how-it-is-built)
- [Roles and permissions](#roles-and-permissions)
- [Punch item status](#punch-item-status)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Database and migrations](#database-and-migrations)
- [Tests and quality checks](#tests-and-quality-checks)
- [Deploying to Vercel](#deploying-to-vercel)
- [Security notes](#security-notes)
- [Project layout](#project-layout)
- [More documentation](#more-documentation)

## What it does

- **Pins on real drawings.** Upload PDF or image floor plans per building and floor. Pins are stored as percentages of the sheet (0–100), so they stay on the same spot at any zoom or screen size, and they keep a constant on-screen size so they stay easy to tap. Zoom follows the trackpad or mouse wheel smoothly, stops at a limit, and each sheet remembers where you left it. A *Darker lines* option helps with faint engineering PDFs.
- **One way to create an item.** Every *New punch* button (the dashboard, the sidebar, the round button on phones, or *New punch here* in the viewer) opens the same form. On a laptop the drawing and the details sit side by side; on a phone it is two steps, location then details. The pin can also be placed and moved with the keyboard.
- **Trade stamps.** Each pin carries a two-letter trade code (MP, AC, EL, FP, ST, GL, DW, FL), a priority, an assignee and a due date. Nearby pins group into a numbered cluster.
- **Photos.** Attach issue, progress and completion photos to an item, or take one with the camera on a phone or tablet. Photos are compressed in the browser before upload and show up on the Photos page with their building, floor and grid location, with before and after side by side.
- **Dashboard.** Status counts, the full punch list with sorting and filters, *Assigned to me*, items waiting for your sign-off and recent activity. Select several items to change their status, assign them or export just those. *Mark resolved* can be undone for a few seconds.
- **Documents.** Specs, RFIs, submittals, closeout files and drawing sets per project.
- **Team.** Admins invite people by link, approve or reject requests, suspend accounts and assign projects.
- **Exports.** PDF punch reports with a summary page, each floor plan with its pins, and a card per item with its photos and history; Excel workbooks too, for one floor, all floors or selected items.
- **Light and dark.** The app follows the device's setting, or you can pick light or dark in Settings. Drawings always stay on white paper.
- **Live updates and offline use.** Changes reach other open sessions over Socket.IO when the backend runs as a long-lived server (not on Vercel). Pins created offline are queued in IndexedDB, per user, and sent when the connection returns; the sync badge shows what is waiting.
- **Built for the field.** Every page is checked for keyboard use and screen readers (focus stays inside dialogs, notifications are announced), touch targets are at least 44 px, and text meets WCAG AA contrast in both themes. If one page fails, the rest of the app keeps working.
- **Demo mode.** The landing page can open a read-only demo workspace without an account.

## How it is built

| Part | Technology |
|---|---|
| Frontend | React 18, Vite, PDF.js, Dexie (IndexedDB), Socket.IO client |
| Backend | FastAPI (Python), python-socketio, SQLAlchemy over pg8000, PyJWT, bcrypt |
| Database | PostgreSQL on Supabase in production; SQLite for local development and tests |
| Files | Supabase Storage (or S3/R2) in production; the local `backend/uploads` folder in development |
| Exports | ReportLab, pypdfium2 and openpyxl |
| Hosting | Vercel: the Vite build is served as static files and `api/index.py` runs the FastAPI app as a Python function |

```mermaid
flowchart LR
    Browser["React app<br/>(tablet or laptop)"] -- "REST /api/*" --> API["FastAPI<br/>(api/index.py on Vercel)"]
    Browser -. "Socket.IO<br/>(local server only)" .-> API
    Browser --> IDB["IndexedDB<br/>offline queue and cache"]
    API --> PG[("PostgreSQL<br/>Supabase")]
    API --> Storage["Supabase Storage<br/>plans, photos, documents"]
    API -. "local development" .-> SQLite[("SQLite")]
```

Every API request is checked in this order: a valid session token, an active account, the role's permission for the action, and access to the project the record belongs to. Files are served through short-lived signed links, never public URLs.

## Roles and permissions

There are six roles. Admins can change the matrix below on the Settings page; these are the defaults (`frontend/src/data/rbac.js`, enforced by `backend/app/permissions.py`).

| Capability | Admin | General contractor | Architect | Field inspector | Subcontractor | Owner rep |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| View blueprints | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Drop pins and markups | ✓ | ✓ | ✓ | ✓ | | |
| Upload photos | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Update work status | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Comment | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Assign items | ✓ | ✓ | | | | |
| Approve sign-offs | ✓ | ✓ | | | | |
| Close and delete items | ✓ | | | | | |
| Edit documents | ✓ | ✓ | ✓ | | | |
| Manage blueprints | ✓ | ✓ | | | | |
| Export reports | ✓ | ✓ | ✓ | | | ✓ |
| Manage team | ✓ | ✓ | | | | |
| Admin settings | ✓ | | | | | |

Email addresses and phone numbers in team lists are only sent to admins and general contractors.

## Punch item status

The web app shows four states: **Open**, **In progress**, **In review** and **Resolved**. The API also accepts the review steps used by the approval flow, and checks each move against the caller's role:

```mermaid
stateDiagram-v2
    [*] --> open: pin dropped
    open --> in_progress: work starts
    in_progress --> submitted_for_contractor_review: subcontractor submits
    submitted_for_contractor_review --> in_progress: GC sends it back
    submitted_for_contractor_review --> submitted_for_admin_review: GC approves
    submitted_for_admin_review --> closed: admin signs off
    closed --> open: admin reopens
```

- Subcontractors can only start work and submit it for review.
- Only roles with approve authority can forward an item to admin review or send it back.
- Only roles with close authority can close or reopen an item.
- Status, priority and position are validated: an unknown status such as `banana` is rejected with `422`, never saved.

## Run it locally

You need Node.js 20 or newer, Python 3.11 or newer, and Git.

```powershell
git clone https://github.com/SdThakur/CMSC-447-Project.git
cd CMSC-447-Project
```

Install everything (the Python step creates `backend/venv`):

```powershell
npm run install:all
```

```powershell
npm run setup:python
```

Copy the example settings files and fill them in (see [Configuration](#configuration)):

```powershell
Copy-Item backend/.env.example backend/.env
```

```powershell
Copy-Item frontend/.env.example frontend/.env
```

Start the backend and frontend together:

```powershell
npm run dev
```

| What | Address |
|---|---|
| App | http://localhost:3000 |
| API | http://localhost:4000 |
| Interactive API docs | http://localhost:4000/docs |

The Vite dev server forwards `/api` and `/socket.io` to the backend on port 4000. The `dev:backend` script uses the Windows venv path (`venv\Scripts\python`); on macOS or Linux, run `uvicorn app.main:socket_app --port 4000 --reload` from `backend/` with the venv active.

Without `DATABASE_URL` the backend uses SQLite at `backend/data/punchlist.db`. To create a first admin account, set `RUN_STARTUP_SEED=true` and the `SEED_ADMIN_*` values for one run.

Docker Compose can also start Postgres, Redis, the backend and the frontend together: `docker-compose up --build`.

## Configuration

Backend settings live in `backend/.env` (template: `backend/.env.example`). The ones that matter most:

| Variable | What it is for |
|---|---|
| `JWT_SECRET` | Signs session tokens. **Required in production**: at least 32 random characters. The backend refuses to start on Vercel with a missing, short or publicly known value. Generate one with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Locally, a weak value is replaced by a random one on each start, which signs you out on every restart. |
| `DATABASE_URL` | Postgres connection string (Supabase pooler). Leave empty for local SQLite. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase Storage for uploads, and Supabase sign-in. Keep the service role key server-side only. |
| `CLIENT_URL`, `CORS_ORIGIN` | Allowed browser origins. |
| `STORAGE_PROVIDER`, `UPLOAD_DIR`, `MAX_FILE_SIZE_MB` | Where uploads go and how large they can be. |
| `FILE_URL_TTL_SECONDS` | How long signed file links stay valid. |
| `DEMO_MODE_ENABLED`, `DEMO_PROJECT_ID` | The read-only demo workspace. |
| `REDIS_URL` | Optional. Shares rate-limit counters across server instances (for example Upstash). |
| `AUTH_RATE_LIMIT_REQUESTS`, `LOGIN_FAILURE_LIMIT`, `LOGIN_FAILURE_WINDOW_SECONDS` | Sign-in limits. Defaults: 10 sign-in requests per minute per IP, and a 15-minute lockout after 5 failed passwords for one email. |
| `TRUST_PROXY` | Set to `true` only behind a proxy you run that overwrites `X-Forwarded-For`. Not needed on Vercel. |

Frontend settings live in `frontend/.env`: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the public anon key only). Optional: `VITE_SOCKET_URL` for a separate Socket.IO server, and `VITE_DISABLE_SOCKET=true` to turn live updates off.

## Database and migrations

Production runs on PostgreSQL (Supabase). The schema is owned by the numbered SQL files in `backend/migrations/sql/`: `000_baseline_schema.sql` builds a new database in one step, and each later file changes it. Applied files are recorded in the `schema_migrations` table, so each runs once.

Apply pending migrations to the database in `DATABASE_URL`:

```powershell
cd backend; .\venv\Scripts\python.exe -m migrations.runner
```

- On startup, an empty Postgres database is built from the migrations automatically. An existing one is never changed on startup: the backend logs a warning naming any migrations that are not applied yet.
- Local SQLite (no `DATABASE_URL`) builds its schema on startup and does not use the runner.
- To change the schema, add the next numbered file and update the baseline. `DATABASE_PLAN.md` describes how the tables link to each other and the rules every change follows.

## Tests and quality checks

Backend (pytest, uses a throwaway SQLite database):

```powershell
cd backend; .\venv\Scripts\python.exe -m pytest -q
```

The PDF-export tests need `pypdfium2`, which is in `requirements.txt`.

Frontend unit tests (Vitest and React Testing Library; every page also gets an axe accessibility check):

```powershell
cd frontend; npm test
```

Browser checks (Playwright, using your installed Chrome). They build the app, load each main page with fake API data at phone, tablet and desktop widths, compare screenshots with the saved ones in `frontend/e2e/screenshots/`, and run axe including color contrast. The same pages and the New punch form are also checked in dark mode, and other checks cover scrolling, the New punch flow, zoom and the theme switch:

```powershell
cd frontend; npm run test:e2e
```

After an intended visual change, save new screenshots with `npm run test:e2e:update`. The saved screenshots were taken on Windows, so on another system regenerate them first.

CSS lint and production build:

```powershell
cd frontend; npm run lint:css; npm run build
```

## Deploying to Vercel

`vercel.json` builds the frontend into `frontend/dist` and sends `/api/*`, `/docs` and `/health` to the Python function in `api/index.py`. Pushing to `main` deploys to production.

Set the backend variables above in the Vercel project (Settings → Environment Variables), then redeploy: changed variables only take effect in a new deployment. Notes for Vercel:

- Socket.IO live updates are turned off on `*.vercel.app` hosts, because Vercel functions don't hold connections open. Other people see a change when their page reloads its data. Point `VITE_SOCKET_URL` at a long-running backend to turn them back on.
- If the database is unreachable, the function fails with the real error in its logs instead of quietly switching to an empty SQLite file.
- Without `REDIS_URL`, rate limits are counted per function instance.

## Security notes

- Passwords are hashed with bcrypt. Sessions are signed JWTs; only users that exist and are active in the database are accepted.
- Invitation links carry a single-use token that expires. Tokens are only returned to the admin who creates or resends the invite, never in team lists.
- Uploaded files are private and served through signed links that expire.
- Security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`) are set on every response.
- `Report.md` has the load test and secret-scan results.

## Project layout

```text
api/index.py              Vercel entry point for the FastAPI app
backend/app/
  main.py                 App setup, middleware, startup
  auth.py, config.py      Sessions, password hashing, settings
  permissions.py          Roles, capabilities, status transition rules
  validation.py           Checks for pin request bodies
  middleware/             Rate limiting
  routers/                auth, pins, sheets, documents, team, users, projects, reports, sync, ...
  services/               Export (PDF/Excel), storage, signed file links, image processing
backend/tests/            pytest suites
backend/migrations/       SQL migrations (sql/) and the runner that applies them
frontend/src/
  App.jsx                 Page layout, project and sheet state, address sync
  app/                    Session, permissions, punch actions, live updates, offline sync, routes
  components/             Pages and dialogs (Dashboard, BlueprintViewer, NewPunchModal, TeamPage, ...)
  components/viewer/      Pin layer, sheet picker and viewer toolbars
  ui/                     Shared components (Button, Dialog, Chip, Field, Toast, ...)
  hooks/, utils/          Pan and zoom, focus trapping, pin clustering, theme, formatting
  styles/theme.css        Design tokens for the light and dark themes
  services/api.js         REST client, offline queue
  data/rbac.js            Role and capability definitions
  __tests__/              Vitest suites
frontend/e2e/             Playwright browser checks and saved screenshots
docs/                     Developer notes: architecture, API, auth, database, testing
documents/                Course deliverables: SRS, design document, sprint reports
```

## More documentation

- `docs/`: architecture, API, authentication, database, setup and testing notes.
- `DATABASE_PLAN.md`: how the tables connect, and the phased schema clean-up.
- `PUNCH_CREATE_PLAN.md`: the plan behind the New punch form, zoom and scrolling fixes.
- `Report.md`: load test and secret-scan results.
- `SRS_PunchListPro.md`: software requirements specification.
- `PRODUCT.md`: product brief.
- `diagrams.md`: system diagrams.
- `documents/`: course deliverables (SRS versions, system design document, sprint reports, team working agreement).

Built by Group 6 for CMSC 447 at the University of Maryland, Baltimore County. The repository has no license file yet.
