# PunchList Pro: Database Plan

How the Supabase tables should connect to each other, what is wrong with them today, and the order in which to fix it.

Checked on 18 Dec 2026 against the live Supabase project, read-only. No data or schema was changed.

---

## 1. Summary

The data itself is in good shape. Every link checked (pins to sheets, pins to users, members to projects, audit entries to pins and users, and so on) points at a row that exists, and there are no duplicate emails or item numbers.

The structure around the data is what needs work:

1. **Most links aren't enforced.** About 25 relationships exist in the code, but the database only enforces 4. Nothing stops a pin pointing at a deleted sheet or user.
2. **ID types don't match.** `users.id` is a `uuid`, but most columns that point at a user are `text`, and `markups.project_id` is a `uuid` while `projects.id` is `text`. The code works around this with `CAST(... AS TEXT)`, which stops Postgres from using indexes.
3. **About 85 columns are never used.** They're left over from an earlier design (Autodesk/BIM 360 links, OCR, organisations, MFA). Several facts are also stored twice, such as two password columns and two comment-text columns.
4. **Two tables duplicate others.** `subcontractors` duplicates `companies`, and `_schema_migrations` duplicates `schema_migrations`.
5. **Values aren't checked.** Status and priority accept any text (production stores `Open` and `High`, older code writes `open`). Dates are stored as text, and JSON lists are stored as text.
6. **The app changes the schema on every cold start.** `init_db()` runs `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN` each time a Vercel function starts, instead of using versioned migrations.
7. **Leftovers from another app are in the database.** A trigger on Supabase Auth inserts into a `profiles` table that doesn't exist, so the first Supabase sign-up (for example through OAuth) would fail. Two "likes" functions update `news_articles` and `paparazzi_reels`, which also don't exist. All three can be called by anyone through the public Supabase API.

---

## 2. Current tables

| Table | Rows | What it holds | Main problems |
|---|---|---|---|
| `companies` | 5 | General contractors, subcontractors, owners | Self-link has no index; duplicated by `subcontractors` |
| `users` | 4 | Accounts, roles, invitation and approval state | 15 unused columns; two password columns; `name`/`full_name`; `company` text beside `company_id` |
| `projects` | 1 | Projects | 15 unused columns (ACC/BIM 360, org, lat/long) |
| `project_members` | 2 | Who is on which project | Duplicate index on `user_id`; `accepted_at` is text |
| `sheets` | 5 | Uploaded plan pages | 27 unused columns (OCR, version sets, publishing); version fields overlap `sheet_versions` |
| `sheet_versions` | 0 | Earlier versions of a sheet | `is_current` is an integer, not a boolean |
| `pins` | 4 | Punch items | Dates as text; lists as JSON text; 6 unused columns; no check on status or priority |
| `pin_photos` | 2 | Photos on a punch item | Two names for the uploader |
| `comments` | 1 | Comments on a punch item | Text in `body` *and* `text`; author in `author_id` *and* `user_id` |
| `markups` | 0 | Drawings on a sheet | 20 unused columns; `project_id` is the wrong type |
| `documents` | 0 | Project files | No links enforced |
| `audit_logs` | 39 | History of changes | Action names in two styles (`BLUEPRINT_UPLOADED` and `Blueprint Uploaded`) |
| `role_permissions` | 0 | Per-role permission overrides | JSON stored as text |
| `subcontractors` | 0 | Legacy subcontractor list | Duplicates `companies`; only an endpoint the frontend never calls uses it |
| `schema_migrations` | 1 | Migration runner's log | Overlaps `_schema_migrations` |
| `_schema_migrations` | 5 | `init_db()`'s log | Overlaps `schema_migrations` |

Every table has row-level security switched on with no policies. That blocks the public Supabase API entirely, which is correct here: the frontend never reads tables directly; all access goes through the FastAPI backend, which connects as the database owner. Keep it that way and record it as a decision (section 6).

---

## 3. Target model

Twelve tables, each with one job. IDs keep their current types (`users.id` is `uuid`, every other ID is `text`) so no existing ID has to change; what changes is that every column pointing at a row has the same type as that row's ID and a real foreign key.

```mermaid
erDiagram
    companies ||--o{ companies : "parent contractor of"
    companies ||--o{ users : employs
    companies ||--o{ projects : "is GC on"
    companies ||--o{ pins : "assigned (contractor / sub)"
    users ||--o{ project_members : "belongs to"
    projects ||--o{ project_members : has
    projects ||--o{ sheets : has
    projects ||--o{ pins : has
    projects ||--o{ documents : has
    projects ||--o{ audit_logs : "history of"
    sheets ||--o{ sheet_versions : "earlier versions"
    sheets ||--o{ pins : "placed on"
    sheets ||--o{ markups : "drawn on"
    pins ||--o{ pin_photos : has
    pins ||--o{ comments : has
    comments ||--o{ comments : "reply to"
    users ||--o{ pins : "assigned / created"
    users ||--o{ comments : writes
    users ||--o{ pin_photos : uploads
    users ||--o{ documents : uploads
```

`role_permissions` stands alone, keyed by role name.

### Relationships and delete rules

Rule of thumb: things a record *owns* go with it (`CASCADE`); people and companies being removed never deletes work (`SET NULL`, the stored display name stays); project content can't be deleted out from under a project (`RESTRICT`, projects are archived, not deleted).

| Column | Points to | On delete | Index | Today |
|---|---|---|---|---|
| `companies.parent_contractor_id` | `companies.id` | SET NULL | new | FK exists, no index |
| `users.company_id` | `companies.id` | SET NULL | new | not enforced |
| `users.invited_by`, `approved_by`, `rejected_by` | `users.id` | SET NULL | — | text, not enforced |
| `projects.contractor_company_id` | `companies.id` | SET NULL | new | not enforced |
| `projects.gc_user_id` | `users.id` | SET NULL | new | text, not enforced |
| `project_members.project_id` | `projects.id` | CASCADE | exists (unique with `user_id`) | not enforced |
| `project_members.user_id` | `users.id` | CASCADE | exists (drop the duplicate) | **enforced** |
| `project_members.invited_by` | `users.id` | SET NULL | — | not enforced |
| `sheets.project_id` | `projects.id` | RESTRICT | `(project_id, sheet_number)` | not enforced |
| `sheets.uploaded_by` | `users.id` | SET NULL | — | not enforced |
| `sheet_versions.sheet_id` | `sheets.id` | CASCADE | exists | not enforced |
| `pins.project_id` | `projects.id` | RESTRICT | unique `(project_id, item_number)` | not enforced |
| `pins.sheet_id` | `sheets.id` | RESTRICT | exists | not enforced |
| `pins.assigned_to_user_id`, `created_by_user_id` | `users.id` | SET NULL | exists / new | text, not enforced |
| `pins.assigned_contractor_id`, `assigned_subcontractor_id` | `companies.id` | SET NULL | new | not enforced |
| `pin_photos.pin_id` | `pins.id` | CASCADE | exists | **enforced** |
| `pin_photos.uploaded_by_id` | `users.id` | SET NULL | — | text, not enforced |
| `comments.pin_id` | `pins.id` | CASCADE | exists | **enforced** |
| `comments.author_id` | `users.id` | SET NULL | exists | text, not enforced |
| `comments.parent_id` | `comments.id` | CASCADE | new | not enforced |
| `markups.sheet_id` | `sheets.id` | CASCADE | exists | not enforced |
| `markups.author_id` | `users.id` | SET NULL | — | text, not enforced |
| `documents.project_id` | `projects.id` | RESTRICT | exists | not enforced |
| `documents.uploaded_by_id` | `users.id` | SET NULL | — | text, not enforced |
| `audit_logs.project_id` | `projects.id` | SET NULL | `(project_id, created_at DESC)` | not enforced |

**Deliberately not linked:** `audit_logs.pin_id` and `audit_logs.user_id`. The history has to outlive what it describes: an entry saying "pin #12 deleted by Alex" must survive after the pin and even the user are gone. These stay plain values, with `user_name`, `user_role` and `user_company` kept as a snapshot of who did it.

### Columns that change

**Removed (never read or written by the code):**
- `projects`: `org_id`, `project_number`, `project_type`, `acc_project_id`, `acc_hub_id`, `bim360_project_id`, `latitude`, `longitude`, `projected_end_date`, `actual_end_date`, `sync_sequence`, `offline_cache_ttl`, `created_by`, `updated_by`, `deleted_at`.
- `users`: `org_id`, `email_verified`, `full_name`, `job_title`, `hashed_password`, `auth_provider`, `autodesk_uid`, `mfa_enabled`, `mfa_secret`, `last_login_at`, `last_active_ip`, `is_org_admin`, `is_active`, `expires_at`, `deleted_at`.
- `sheets`: `version_set_id`, `org_id`, `version_label`, `version_number`, `is_current_version`, `supersedes_id`, `original_file_id`, `pdf_asset_id`, `png_thumb_id`, `vector_tile_base_url`, `page_width_in`, `page_height_in`, `page_dpi`, all `*_ocr` columns, `ocr_job_id`, `ocr_completed_at`, `hotspot_regions`, `publish_status`, `publish_error`, `published_at`, `client_uuid`, `sync_sequence`, `deleted_at`.
- `markups`: everything except `id`, `sheet_id`, `author_id`, `type`, `data`, `created_at`, `updated_at`.
- `pins`: `subcontractor_stamp`, `root_cause_detail`, `description_detail`, `photo_count`, `comment_count`, `is_critical` (priority `critical` already says this).
- `pin_photos`: `thumbnail_path`. `project_members`: `accepted_at`. `sheet_versions`: `change_summary`.

Before each drop, re-run the usage search (section 5, step S5): the list above is from a word search of `backend/app`, `api` and `frontend/src`.

**Merged (one fact, one column):**

| Table | Keep | Drop | Note |
|---|---|---|---|
| `users` | `password_hash` | `hashed_password` | All 4 users use `password_hash` |
| `users` | `name` | `full_name` | All 4 use `name` |
| `users` | `company_id` | `company` (later) | 3 of 4 users have only the text name. Create those companies, set `company_id`, then show the name through a join |
| `comments` | `body`, `author_id`, `author_name` | `text`, `user_id`, `user_name` | The one comment uses the first set |
| `pin_photos` | `uploaded_by_id`, `uploaded_by_name` | `uploaded_by` | |
| `documents` | `uploaded_by_id` + name snapshot | — | Rename `uploaded_by` to `uploaded_by_name` for clarity |

The name columns on `pins` (`assigned_to_name`, `assigned_to_company`, `assigned_contractor_name`, `assigned_subcontractor_name`, `created_by_name`) stay as display snapshots for reports and history, but the `*_id` columns become the source of truth and the code fills the names from them when writing.

**Retyped:**

| Column | From | To |
|---|---|---|
| User-pointing columns listed in the relationships table | `text` | `uuid` |
| `markups.project_id` | `uuid` | dropped (reach the project through the sheet) |
| `pins.due_date`, `start_date`, `end_date`, `projects.target_completion` | `text` | `date` |
| `pins.assignees`, `pins.watchers`, `markups.data` | `text` (JSON) | `jsonb` |
| `role_permissions.permissions_json` | `text` | `jsonb` |
| `sheet_versions.is_current` | `integer` | `boolean` |

**Checked values:**

| Column | Allowed |
|---|---|
| `pins.status` | `open`, `assigned`, `in_progress`, `in_review`, `submitted_for_contractor_review`, `submitted_for_admin_review`, `resolved`, `closed`, `rejected` |
| `pins.priority` | `low`, `medium`, `high`, `critical` |
| `users.role` | the roles in `backend/app/permissions.py` |
| `users.status` | the onboarding states in migration 005 |
| `companies.type` | `owner`, `contractor`, `subcontractor` |
| `pins.x_pct`, `pins.y_pct` | 0 to 100 |

Stored values become lower-case with underscores; the screens already turn them into labels (`ui/Chip.jsx`). `validation.py` already accepts every spelling, so it only needs to save the canonical one.

**Removed tables:** `subcontractors` (empty; fold its `initials` and `color` into `companies` if the trade stamp needs them, and remove the `/api/subcontractors` endpoints in `routers/tasks.py`) and `_schema_migrations` (keep `schema_migrations`, which stores checksums).

---

## 4. Implementation phases

Each phase is one migration file in `backend/migrations/sql/` plus the code it needs, shipped as its own PR. Order: expand, then move data, then contract, so the live site keeps working between deploys.

**Before any phase:** take a backup (`pg_dump` of the `public` schema, or confirm a recent Supabase backup), and run the migration against the CI Postgres service and a copy of production first.

### S1. Clean-up with no table or data changes. **Done 18 Dec 2026**
Migration `backend/migrations/sql/009_schema_cleanup_s1.sql`, applied to production and recorded as `009` in `schema_migrations`.
- Dropped `handle_new_user` (and with it the `on_auth_user_created` trigger on `auth.users`), `increment_likes_count` and `decrement_likes_count`.
- Dropped the duplicate index `idx_project_members_user`.
- Replaced `pins(project_id)`, `sheets(project_id)` and `audit_logs(project_id)` with `pins(project_id, item_number)`, `sheets(project_id, sheet_number)` and `audit_logs(project_id, created_at DESC)`, which match how the app filters and sorts.
- Added `companies(parent_contractor_id)`, `users(company_id)` and `comments(parent_id)`.
- `database.py` creates the same indexes for new databases (tests, local setups). Production skips that startup code.
- Fixed the migration runner, which had never got past `001`: that file starts with a byte-order mark the runner couldn't read. All nine files now apply on a clean Postgres, and a second run applies nothing.
- Still flagged by the advisor: `rls_auto_enable()`, Supabase's own trigger that switches on row-level security for new tables. It can't do anything when called directly, but revoking `EXECUTE` from `anon` and `authenticated` would clear the warning.
- Moved to S3: making `(project_id, item_number)` unique. Item numbers are assigned as "highest + 1", so two pins created at the same moment can collide; the save needs a retry before the database can refuse duplicates.
- Rollback: recreate the four old indexes and drop the six new ones. The removed functions belong to another app and aren't needed.

### S2 to S6. Built and tested, waiting for production
Code and migrations `010` to `014` are on branch `feat/db-s2-s6`. Each was applied, in order, to a restored copy of production (backup taken 18 Dec 2026, before S2), and a second copy went through the exact production sequence below. Result: the same schema as a new database built from the baseline (only Supabase's own `rls_auto_enable` differs), all 4 pins, 5 sheets, 4 users and 39 audit entries kept, and every API route in the smoke test answering correctly.

**Production order.** Each step needs the one before it:
1. Apply `010` (S2). Safe with the code that's live now.
2. Merge and deploy the branch. The new code drops the text casts, so it needs step 1 first.
3. Apply `011` to `014` in order. Each needs the new code: older code saves "Open" and links to people who don't exist, which these refuse.

Apply them directly (Supabase SQL or `apply_migration`), each with its `schema_migrations` row. Don't run `python -m migrations.runner` against production before `014` is in: until then 001-008 aren't recorded there, and the runner would replay them. After `014` the runner is safe and finds nothing to do.

**Rollback.** `pg_restore` of the pre-S2 backup (`PunchList_backups/prod_before_s2_2026-12-18.dump`, kept outside the repository) and a redeploy of `main`.

### S2. Align ID types (`010_text_ids_s2.sql`)
- **Changed from the plan:** IDs became `text` everywhere instead of `uuid`. Every other table already used text IDs (`proj-1`, `pin-825c8cb0`). With `uuid` columns, any non-UUID value in a query (`/api/team/not-a-user`) is a database error (500) rather than "not found" (404).
- `users.id`, `project_members.user_id` and `invited_by`, and `sheets.uploaded_by` changed from `uuid` to `text`; the existing link from memberships to users was dropped and re-added around the change.
- Removed all 46 `CAST(... AS TEXT)` workarounds, so the indexes on those columns are used.

### S3. Links (`011_foreign_keys_s3.sql`)
- 25 links from section 3, each added `NOT VALID` then validated. Optional links that pointed at nothing are cleared first (production had none).
- `pins(project_id, item_number)` is unique. Creating a pin (web app and offline sync) retries with the next number when two saves collide (`insert_numbered_pin`).
- Code: assignee and company IDs that don't exist are stored as empty instead of failing the save. New projects no longer default their contractor to a hard-coded `usr-1`. Audit entries that name a deleted project are kept without the link. Deleting a user no longer removes their memberships by hand.

### S4. Values, dates and JSON (`012_values_types_s4.sql`)
- Statuses and priorities are stored lower case with underscores; the API accepts any known spelling and saves that one. The screens get display labels from `normalizePin` (`frontend/src/utils/pinNormalize.js`).
- The status rules in `permissions.py` compared against `in_progress` while the database held `In Progress`, so subcontractors could never move an item. They work now, and "In review" counts as contractor review.
- Audit actions are `UPPER_SNAKE`, from any spelling (`audit_action`).
- Types: `pins.due_date` and `projects.target_completion` are `date`; `role_permissions.permissions_json` and `markups.data` are `jsonb`; `sheet_versions.is_current` is `boolean`.
- Checks on pin status, priority and position, user role and status, and company type. Company edits answer 422 for an unknown type or parent instead of failing in the database.
- **Production bugs found and fixed here:** adding a member or a project's creator failed because `project_members.permissions` was required with no default (now `["*"]`, like the existing rows); creating a project failed because `projects.address` is JSON and the code saved an empty string; the Excel export failed on the JSON address. The API now returns the address as one line of text.
- `pins.assignees`, `watchers`, `start_date` and `end_date` were removed in S5 instead of retyped: only the removed `/api/tasks` routes used them.

### S5. Removed (`013_remove_unused_s5.sql`)
- 100 columns that no code reads or writes (a word search of the code, plus a check in context for common words), and the empty `subcontractors` table. Production goes from 294 columns to 182.
- **Changed from the plan:** the whole `/api/tasks` router (`routers/tasks.py`, `services/task_validator.py`) was removed along with `/api/subcontractors`. Nothing calls it, and it wrote values the S4 checks refuse (`Pending`, `P-2`).
- **Still to do:** rename `documents.uploaded_by` to `uploaded_by_name`; merge `pin_photos.uploaded_by` into `uploaded_by_name`; remove `users.company` once every user has a `company_id`. Each changes what the API returns, so each is its own change.

### S6. Migrations own the schema (`014_migrations_own_schema_s6.sql`, `000_baseline_schema.sql`)
- `app/migrate.py` applies each file once, in its own transaction, and records it with a checksum. `python -m migrations.runner` calls it.
- `000_baseline_schema.sql` is the whole schema, generated with `pg_dump` from the migrated copy. An empty database gets it and records everything up to its `baseline-through` version; a database with tables never runs it.
- `init_db()` no longer creates or alters Postgres tables: it sets up an empty database from the migrations, and otherwise only warns about pending ones. The ~150 lines of startup DDL are gone.
- The SQLite schema used by tests is built from the same baseline file at startup, so tests run against production's tables, links and checks. A test fails if the baseline falls behind the newest migration.
- `014` records 001-008 in `schema_migrations` (production got them from the old startup code) and drops `_schema_migrations`. 002-004 create tables no code uses (`rate_limit_log`, `refresh_tokens`, `tags`, `pin_tags`, `notifications`); production never had them and still won't.
- CI runs the migrations on an empty Postgres and fails if a second run applies anything.
- **After adding a migration:** apply it to a local copy and regenerate the baseline with `pg_dump --schema-only` (keep only `CREATE`/`ALTER` statements, one per `;`), updating `baseline-through`.

---

## 5. Verifying each phase

Run these after each migration. Every count should be 0.

```sql
-- Rows pointing at something that doesn't exist (should be impossible after S3)
select count(*) from pins p left join sheets s on s.id = p.sheet_id where p.sheet_id is not null and s.id is null;
-- (before S2, compare u.id::text = p.assigned_to_user_id)
select count(*) from pins p left join users u on u.id = p.assigned_to_user_id where p.assigned_to_user_id is not null and u.id is null;

-- Values outside the allowed lists (should be impossible after S4)
select count(*) from pins where status not in ('open','assigned','in_progress','in_review','submitted_for_contractor_review','submitted_for_admin_review','resolved','closed','rejected');

-- Supabase advisors: no duplicate indexes, no unindexed foreign keys, no SECURITY DEFINER functions callable by anon
```

Baseline on 18 Dec 2026: both link checks return 0; the status check returns 4 (stored as `Open`) and 0 after the S4 backfill; every user reference is a valid UUID and every due date is a valid date, so S2 and S4 need no data clean-up.

Also: the full backend test suite on SQLite and on CI Postgres, a PDF export, and a sign-in on the live site after each deploy.

---

## 6. Decisions

| Question | Recommendation |
|---|---|
| What happens when a sheet with pins is deleted? | Refuse (`RESTRICT`). The alternative is to keep the pins without a sheet (`SET NULL`); the PDF report can already list "Items without a sheet". |
| Stored spelling of status and priority? | Lower-case with underscores; labels are a display concern. |
| ID column type? | `text` everywhere (S2). The plan said `uuid`; text matches every other table and turns a bad ID into "not found" instead of a database error. |
| Should the browser read Supabase tables directly? | No. Keep row-level security on with no policies, so only the backend can read data. Revisit only if realtime subscriptions from the browser are needed. |
| Keep `users.company` text? | Only until every user has a `company_id`, then remove it. |
