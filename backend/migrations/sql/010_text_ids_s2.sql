-- 010_text_ids_s2.sql
-- DATABASE_PLAN.md, phase S2: every ID and every column that points at one is text.
--
-- users.id was uuid while the columns pointing at users were mostly text, so the
-- code compared them with CAST(... AS TEXT). Projects, companies, sheets and pins
-- already use text IDs. The values don't change: a uuid becomes the same string.
-- Code written for the old types keeps working on the new ones.
--
-- Columns that phase S5 removes are left alone.

ALTER TABLE project_members DROP CONSTRAINT IF EXISTS fk_project_members_user_id_users;

ALTER TABLE users ALTER COLUMN id TYPE text USING id::text;
ALTER TABLE project_members ALTER COLUMN user_id TYPE text USING user_id::text;
ALTER TABLE project_members ALTER COLUMN invited_by TYPE text USING invited_by::text;
ALTER TABLE sheets ALTER COLUMN uploaded_by TYPE text USING uploaded_by::text;

ALTER TABLE project_members ADD CONSTRAINT fk_project_members_user_id_users
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
