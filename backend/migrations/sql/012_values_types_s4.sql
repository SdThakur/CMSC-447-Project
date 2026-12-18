-- 012_values_types_s4.sql
-- DATABASE_PLAN.md, phase S4: one spelling per value, and real types for dates and JSON.
--
-- Run after the code that saves canonical values is deployed: older code saves
-- "Open" and "High", which the checks below refuse.

-- 1. One spelling. Statuses and priorities are lower case with underscores.
UPDATE pins SET status = lower(regexp_replace(trim(status), '[ -]+', '_', 'g'));
UPDATE pins SET status = 'open' WHERE status IS NULL OR status NOT IN ('open', 'assigned', 'in_progress', 'in_review', 'submitted_for_contractor_review', 'submitted_for_admin_review', 'resolved', 'closed', 'rejected');
UPDATE pins SET priority = lower(trim(priority));
UPDATE pins SET priority = 'medium' WHERE priority IS NULL OR priority NOT IN ('low', 'medium', 'high', 'critical');
ALTER TABLE pins ALTER COLUMN status SET DEFAULT 'open';
ALTER TABLE pins ALTER COLUMN priority SET DEFAULT 'medium';

-- Audit actions are UPPER_SNAKE: "Punch Assigned" becomes PUNCH_ASSIGNED.
UPDATE audit_logs SET action = upper(regexp_replace(regexp_replace(trim(action), '[^A-Za-z0-9]+', '_', 'g'), '^_+|_+$', '', 'g'));

-- 2. Real types. Blank text becomes NULL, timestamps keep their date.
ALTER TABLE pins ALTER COLUMN due_date TYPE date USING NULLIF(left(trim(due_date), 10), '')::date;
ALTER TABLE projects ALTER COLUMN target_completion TYPE date USING NULLIF(left(trim(target_completion), 10), '')::date;
ALTER TABLE role_permissions ALTER COLUMN permissions_json TYPE jsonb USING permissions_json::jsonb;
ALTER TABLE markups ALTER COLUMN data TYPE jsonb USING NULLIF(trim(data), '')::jsonb;
ALTER TABLE sheet_versions ALTER COLUMN is_current DROP DEFAULT;
ALTER TABLE sheet_versions ALTER COLUMN is_current TYPE boolean USING is_current <> 0;
ALTER TABLE sheet_versions ALTER COLUMN is_current SET DEFAULT true;

-- project_members.permissions is required but had no default, so adding a project's
-- creator or a member without it failed on Postgres. Existing rows all hold ["*"].
ALTER TABLE project_members ALTER COLUMN permissions SET DEFAULT '["*"]'::jsonb;

-- 3. Checks. Added NOT VALID (instant), then validated against existing rows.
ALTER TABLE pins ADD CONSTRAINT ck_pins_status CHECK (status IN ('open', 'assigned', 'in_progress', 'in_review', 'submitted_for_contractor_review', 'submitted_for_admin_review', 'resolved', 'closed', 'rejected')) NOT VALID;
ALTER TABLE pins ADD CONSTRAINT ck_pins_priority CHECK (priority IN ('low', 'medium', 'high', 'critical')) NOT VALID;
ALTER TABLE pins ADD CONSTRAINT ck_pins_x_pct CHECK (x_pct BETWEEN 0 AND 100) NOT VALID;
ALTER TABLE pins ADD CONSTRAINT ck_pins_y_pct CHECK (y_pct BETWEEN 0 AND 100) NOT VALID;
ALTER TABLE users ADD CONSTRAINT ck_users_role CHECK (role IN ('admin', 'general_contractor', 'sub_contractor', 'owner', 'architect', 'field_inspector')) NOT VALID;
ALTER TABLE users ADD CONSTRAINT ck_users_status CHECK (status IN ('active', 'pending_approval', 'pending_invitation', 'suspended', 'rejected')) NOT VALID;
ALTER TABLE companies ADD CONSTRAINT ck_companies_type CHECK (type IN ('owner', 'contractor', 'subcontractor')) NOT VALID;

ALTER TABLE pins VALIDATE CONSTRAINT ck_pins_status;
ALTER TABLE pins VALIDATE CONSTRAINT ck_pins_priority;
ALTER TABLE pins VALIDATE CONSTRAINT ck_pins_x_pct;
ALTER TABLE pins VALIDATE CONSTRAINT ck_pins_y_pct;
ALTER TABLE users VALIDATE CONSTRAINT ck_users_role;
ALTER TABLE users VALIDATE CONSTRAINT ck_users_status;
ALTER TABLE companies VALIDATE CONSTRAINT ck_companies_type;
