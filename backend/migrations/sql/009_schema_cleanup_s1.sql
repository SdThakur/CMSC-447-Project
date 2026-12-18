-- 009_schema_cleanup_s1.sql
-- DATABASE_PLAN.md, phase S1: clean-up with no change to tables or data.
--
-- 1. Remove functions left over from another app. handle_new_user() ran on every
--    Supabase Auth sign-up and inserted into public.profiles, which doesn't exist,
--    so a sign-up would fail. CASCADE also removes its trigger on auth.users.
--    The likes functions update tables that don't exist. All three were
--    SECURITY DEFINER and callable through the public API.
-- 2. Replace single-column indexes with ones that match how the app queries
--    (filter by project, then sort), and index the remaining self-links.
--
-- Safe to run more than once, and on a plain Postgres without Supabase's auth schema.
-- The runner splits this file on semicolons, so statements must not contain one.

DROP FUNCTION IF EXISTS public.handle_new_user() CASCADE;
DROP FUNCTION IF EXISTS public.increment_likes_count() CASCADE;
DROP FUNCTION IF EXISTS public.decrement_likes_count() CASCADE;

-- Identical to idx_project_members_user_id, which init_db() also creates
DROP INDEX IF EXISTS idx_project_members_user;

-- "pins in this project, by item number"
CREATE INDEX IF NOT EXISTS idx_pins_project_item ON pins(project_id, item_number);
DROP INDEX IF EXISTS idx_pins_project_id;

-- "sheets in this project, by sheet number"
CREATE INDEX IF NOT EXISTS idx_sheets_project_number ON sheets(project_id, sheet_number);
DROP INDEX IF EXISTS idx_sheets_project_id;

-- "history for this project, newest first"
CREATE INDEX IF NOT EXISTS idx_audit_logs_project_created ON audit_logs(project_id, created_at DESC);
DROP INDEX IF EXISTS idx_audit_logs_project_id;

-- Links without an index
CREATE INDEX IF NOT EXISTS idx_companies_parent ON companies(parent_contractor_id);
CREATE INDEX IF NOT EXISTS idx_users_company ON users(company_id);
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);
