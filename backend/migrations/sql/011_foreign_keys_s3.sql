-- 011_foreign_keys_s3.sql
-- DATABASE_PLAN.md, phase S3: the database enforces every link between tables.
--
-- Delete rules: rows a record owns go with it (CASCADE). Removing a person or a
-- company never deletes work: the link is cleared and the stored name stays
-- (SET NULL). Project content can't be deleted out from under its project
-- (RESTRICT). audit_logs.pin_id and audit_logs.user_id stay unlinked on purpose,
-- so history outlives what it describes.
--
-- Run after the code that retries item numbers and clears unknown assignee IDs
-- is deployed. Each key is added NOT VALID (instant), then validated.

-- 1. Optional links that point at nothing become NULL, so validation can't fail on them.
UPDATE users SET company_id = NULL WHERE company_id = '' OR (company_id IS NOT NULL AND company_id NOT IN (SELECT id FROM companies));
UPDATE users SET invited_by = NULL WHERE invited_by = '' OR (invited_by IS NOT NULL AND invited_by NOT IN (SELECT id FROM users));
UPDATE users SET approved_by = NULL WHERE approved_by = '' OR (approved_by IS NOT NULL AND approved_by NOT IN (SELECT id FROM users));
UPDATE users SET rejected_by = NULL WHERE rejected_by = '' OR (rejected_by IS NOT NULL AND rejected_by NOT IN (SELECT id FROM users));
UPDATE projects SET contractor_company_id = NULL WHERE contractor_company_id = '' OR (contractor_company_id IS NOT NULL AND contractor_company_id NOT IN (SELECT id FROM companies));
UPDATE projects SET gc_user_id = NULL WHERE gc_user_id = '' OR (gc_user_id IS NOT NULL AND gc_user_id NOT IN (SELECT id FROM users));
UPDATE project_members SET invited_by = NULL WHERE invited_by = '' OR (invited_by IS NOT NULL AND invited_by NOT IN (SELECT id FROM users));
UPDATE sheets SET uploaded_by = NULL WHERE uploaded_by = '' OR (uploaded_by IS NOT NULL AND uploaded_by NOT IN (SELECT id FROM users));
UPDATE pins SET assigned_to_user_id = NULL WHERE assigned_to_user_id = '' OR (assigned_to_user_id IS NOT NULL AND assigned_to_user_id NOT IN (SELECT id FROM users));
UPDATE pins SET created_by_user_id = NULL WHERE created_by_user_id = '' OR (created_by_user_id IS NOT NULL AND created_by_user_id NOT IN (SELECT id FROM users));
UPDATE pins SET assigned_contractor_id = NULL WHERE assigned_contractor_id = '' OR (assigned_contractor_id IS NOT NULL AND assigned_contractor_id NOT IN (SELECT id FROM companies));
UPDATE pins SET assigned_subcontractor_id = NULL WHERE assigned_subcontractor_id = '' OR (assigned_subcontractor_id IS NOT NULL AND assigned_subcontractor_id NOT IN (SELECT id FROM companies));
UPDATE pin_photos SET uploaded_by_id = NULL WHERE uploaded_by_id = '' OR (uploaded_by_id IS NOT NULL AND uploaded_by_id NOT IN (SELECT id FROM users));
UPDATE comments SET author_id = NULL WHERE author_id = '' OR (author_id IS NOT NULL AND author_id NOT IN (SELECT id FROM users));
UPDATE comments SET parent_id = NULL WHERE parent_id = '' OR (parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM comments));
UPDATE markups SET author_id = NULL WHERE author_id = '' OR (author_id IS NOT NULL AND author_id NOT IN (SELECT id FROM users));
UPDATE documents SET uploaded_by_id = NULL WHERE uploaded_by_id = '' OR (uploaded_by_id IS NOT NULL AND uploaded_by_id NOT IN (SELECT id FROM users));
UPDATE audit_logs SET project_id = NULL WHERE project_id = '' OR (project_id IS NOT NULL AND project_id NOT IN (SELECT id FROM projects));

-- 2. One item number per project. The code retries with the next number on a clash.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pins_project_item ON pins(project_id, item_number);
DROP INDEX IF EXISTS idx_pins_project_item;

-- 3. Indexes for links that had none.
CREATE INDEX IF NOT EXISTS idx_projects_contractor_company ON projects(contractor_company_id);
CREATE INDEX IF NOT EXISTS idx_projects_gc_user ON projects(gc_user_id);
CREATE INDEX IF NOT EXISTS idx_pins_created_by ON pins(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_pins_assigned_contractor ON pins(assigned_contractor_id);
CREATE INDEX IF NOT EXISTS idx_pins_assigned_subcontractor ON pins(assigned_subcontractor_id);

-- 4. The keys. Names follow fk_<table>_<column>.
ALTER TABLE users ADD CONSTRAINT fk_users_company_id FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE users ADD CONSTRAINT fk_users_invited_by FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE users ADD CONSTRAINT fk_users_approved_by FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE users ADD CONSTRAINT fk_users_rejected_by FOREIGN KEY (rejected_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE projects ADD CONSTRAINT fk_projects_contractor_company_id FOREIGN KEY (contractor_company_id) REFERENCES companies(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE projects ADD CONSTRAINT fk_projects_gc_user_id FOREIGN KEY (gc_user_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE project_members ADD CONSTRAINT fk_project_members_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE project_members ADD CONSTRAINT fk_project_members_invited_by FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE sheets ADD CONSTRAINT fk_sheets_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE sheets ADD CONSTRAINT fk_sheets_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE sheet_versions ADD CONSTRAINT fk_sheet_versions_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_assigned_to_user_id FOREIGN KEY (assigned_to_user_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_created_by_user_id FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_assigned_contractor_id FOREIGN KEY (assigned_contractor_id) REFERENCES companies(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE pins ADD CONSTRAINT fk_pins_assigned_subcontractor_id FOREIGN KEY (assigned_subcontractor_id) REFERENCES companies(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE pin_photos ADD CONSTRAINT fk_pin_photos_uploaded_by_id FOREIGN KEY (uploaded_by_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE comments ADD CONSTRAINT fk_comments_author_id FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE comments ADD CONSTRAINT fk_comments_parent_id FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE markups ADD CONSTRAINT fk_markups_sheet_id FOREIGN KEY (sheet_id) REFERENCES sheets(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE markups ADD CONSTRAINT fk_markups_author_id FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE documents ADD CONSTRAINT fk_documents_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE documents ADD CONSTRAINT fk_documents_uploaded_by_id FOREIGN KEY (uploaded_by_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE audit_logs ADD CONSTRAINT fk_audit_logs_project_id FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL NOT VALID;

-- 5. Check the rows already there.
ALTER TABLE users VALIDATE CONSTRAINT fk_users_company_id;
ALTER TABLE users VALIDATE CONSTRAINT fk_users_invited_by;
ALTER TABLE users VALIDATE CONSTRAINT fk_users_approved_by;
ALTER TABLE users VALIDATE CONSTRAINT fk_users_rejected_by;
ALTER TABLE projects VALIDATE CONSTRAINT fk_projects_contractor_company_id;
ALTER TABLE projects VALIDATE CONSTRAINT fk_projects_gc_user_id;
ALTER TABLE project_members VALIDATE CONSTRAINT fk_project_members_project_id;
ALTER TABLE project_members VALIDATE CONSTRAINT fk_project_members_invited_by;
ALTER TABLE sheets VALIDATE CONSTRAINT fk_sheets_project_id;
ALTER TABLE sheets VALIDATE CONSTRAINT fk_sheets_uploaded_by;
ALTER TABLE sheet_versions VALIDATE CONSTRAINT fk_sheet_versions_sheet_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_project_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_sheet_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_assigned_to_user_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_created_by_user_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_assigned_contractor_id;
ALTER TABLE pins VALIDATE CONSTRAINT fk_pins_assigned_subcontractor_id;
ALTER TABLE pin_photos VALIDATE CONSTRAINT fk_pin_photos_uploaded_by_id;
ALTER TABLE comments VALIDATE CONSTRAINT fk_comments_author_id;
ALTER TABLE comments VALIDATE CONSTRAINT fk_comments_parent_id;
ALTER TABLE markups VALIDATE CONSTRAINT fk_markups_sheet_id;
ALTER TABLE markups VALIDATE CONSTRAINT fk_markups_author_id;
ALTER TABLE documents VALIDATE CONSTRAINT fk_documents_project_id;
ALTER TABLE documents VALIDATE CONSTRAINT fk_documents_uploaded_by_id;
ALTER TABLE audit_logs VALIDATE CONSTRAINT fk_audit_logs_project_id;
