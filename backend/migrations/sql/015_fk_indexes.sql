-- 015_fk_indexes.sql
-- Indexes for the links S3 added without one (Supabase advisor "unindexed foreign
-- keys"). Each link is SET NULL on delete, so without an index, deleting a user or
-- a sheet scans the whole referencing table to clear it. Partial indexes skip the
-- rows that point at nothing, which is most of them.

CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by) WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_approved_by ON users(approved_by) WHERE approved_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_rejected_by ON users(rejected_by) WHERE rejected_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_project_members_invited_by ON project_members(invited_by) WHERE invited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sheets_uploaded_by ON sheets(uploaded_by) WHERE uploaded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pin_photos_uploaded_by_id ON pin_photos(uploaded_by_id) WHERE uploaded_by_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_documents_uploaded_by_id ON documents(uploaded_by_id) WHERE uploaded_by_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_markups_author_id ON markups(author_id) WHERE author_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_markups_sheet_id ON markups(sheet_id);
